#!/usr/bin/env node
// Run the approval desk over the invented requests and score it against the answer key.
//
//   node bin/run.mjs --scripted                      no model, no cost (plain rules, NOT AI)
//   node bin/run.mjs --model anthropic/claude-haiku-5.5
//   node bin/run.mjs --model <m> --only REQ-003,REQ-006,REQ-007
//   node bin/run.mjs --model <m> --days 3            requests of days 1 to 3
//   node bin/run.mjs --model <m> --datapack <id>     continue a run in an existing datapack
//   node bin/run.mjs --model <m> --ledger postgres   keep the ledger in the Meko Cloud database
//   node bin/run.mjs --model <m> --no-search         comparison run: no Meko search, everything is sent to the model
//   node bin/run.mjs --model <m> --no-reviews        leave out the scripted reviews; a person rules with bin/review.mjs
//   node bin/run.mjs --model <m> --holdout           add the held-out requests of data/requests-holdout.json after the 40
//
// MEKO_TARGET=local (default) or cloud. A cloud run is counted against the monthly allowance first (src/tally.mjs).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Meko } from '../src/meko.mjs';
import { Store, DESK } from '../src/store.mjs';
import { MemoryLedger } from '../src/ledger.mjs';
import { PostgresLedger, cloudConnection } from '../src/ledger-postgres.mjs';
import { Desk } from '../src/desk.mjs';
import { openRouter } from '../src/llm.mjs';
import { scriptedDesk, decideFromFacts } from '../src/scripted.mjs';
import { decideAll } from '../src/oracle.mjs';
import { checkRoom, addUsage } from '../src/tally.mjs';

const { values: opt } = parseArgs({
  options: {
    scripted: { type: 'boolean' },
    model: { type: 'string' },
    only: { type: 'string' },
    days: { type: 'string' },
    datapack: { type: 'string' },
    ledger: { type: 'string', default: 'memory' },
    'no-search': { type: 'boolean' },
    'no-reviews': { type: 'boolean' },
    holdout: { type: 'boolean' },
    out: { type: 'string' },
  },
});
if (!opt.scripted && !opt.model) {
  console.error('Say --scripted (no model, no cost) or --model <OpenRouter model id>.');
  process.exit(2);
}
if (!['memory', 'postgres'].includes(opt.ledger)) {
  console.error('--ledger is "memory" (default) or "postgres".');
  process.exit(2);
}

const data = (name) => new URL(`../data/${name}`, import.meta.url);
const company = JSON.parse(readFileSync(data('company.json'), 'utf8'));
const load = (name) => JSON.parse(readFileSync(data(name), 'utf8')).requests;
const heldOut = opt.holdout ? load('requests-holdout.json') : [];
const heldOutIds = new Set(heldOut.map((r) => r.id));
const all = [...load('requests.json'), ...heldOut];
const { overrules } = JSON.parse(readFileSync(data('overrules.json'), 'utf8'));
const policyText = readFileSync(data('policy.md'));

const only = opt.only?.split(',');
const requests = all.filter((r) => (!only || only.includes(r.id)) && (!opt.days || r.day <= Number(opt.days)));
const key = decideAll(company, all, overrules);

const meko = Meko.connect();
// The finance lead's reviews come from the demonstration script, unless a person is going to rule by hand.
const reviews = opt['no-reviews'] ? [] : overrules;
// Four turns a request (three agents and the outcome), one more for each review by the person.
const planned = requests.length * 4 + reviews.filter((o) => requests.some((r) => r.id === o.request)).length;
if (meko.target === 'cloud') {
  const room = checkRoom(planned);
  console.log(`Meko Cloud messages this month: ${room.used} counted, about ${room.planned} more in this run, ${room.after} after it (this project stops at ${room.cap}).`);
}

let ledger = new MemoryLedger(company);
if (opt.ledger === 'postgres') {
  ledger = new PostgresLedger(cloudConnection(JSON.parse(readFileSync(new URL('../config/cloud.local.json', import.meta.url), 'utf8'))));
  ledger.reset(company); // a continued run rebuilds the ledger from the outcomes stored in Meko
}

const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
const store = opt.datapack ? new Store(meko, opt.datapack) : await Store.create(meko, `precedent-run-${stamp}`);
const desk = new Desk({
  store,
  ledger,
  ask: opt.scripted ? scriptedDesk : openRouter(opt.model),
  overrules: reviews,
  log: (m) => console.log(m),
  wholePolicy: opt['no-search'] ? policyText.toString('utf8') : null,
});

const modelName = opt.scripted ? 'scripted rules (not AI)' : opt.model;
console.log(`Meko: ${meko.target} · datapack ${store.datapack_id} · model: ${modelName} · ledger: ${opt.ledger} · ${opt['no-search'] ? 'no search, everything sent' : 'Meko search'} · ${requests.length} requests`);
const started = Date.now();

// Each request is scored twice:
//  - against the answer key (what should have happened if every earlier decision was right), and
//  - against the rules applied to the state the desk was really in ("given state"), so that one
//    wrong decision is not counted again on the requests that follow it.
const records = [];
const counted = { messages: 0, searches: 0 };
function countCloudUse() {
  if (meko.target !== 'cloud') return;
  addUsage({ messages: store.usage.messages - counted.messages, searches: store.usage.searches - counted.searches });
  Object.assign(counted, { messages: store.usage.messages, searches: store.usage.searches });
}
try {
  await desk.loadPolicy('purchasing-policy.md', policyText);
  for (const r of requests) {
    const inForce = ledger.precedentsInForce();
    const outcome = await desk.process(r);
    const want = key.get(r.id);
    const facts = (await store.pickUp(DESK, { requestId: r.id, step: 'intake', wait: true })).sheet;
    const decided = (await store.pickUp(DESK, { requestId: r.id, step: 'decision', wait: true })).sheet;
    const given = { policy: decideFromFacts(facts, []), desk: decideFromFacts(facts, inForce) };
    records.push({
      ...outcome,
      plant: r.plant,
      searches: decided.searches ?? [],
      earlier_decisions_shown: decided.earlier_decisions_shown ?? [],
      expected: { policy: want.policy.decision, desk: want.agents.decision, precedent: want.agents.precedent, final: want.final.decision },
      given_state: { policy: given.policy.decision, desk: given.desk.decision, precedent: given.desk.precedent },
      correct: {
        policy: outcome.policy_outcome === given.policy.decision,
        desk: outcome.desk_decision === given.desk.decision,
        precedent: (outcome.desk_follows_precedent ?? null) === given.desk.precedent,
        matches_key: outcome.desk_decision === want.agents.decision,
      },
    });
    countCloudUse();
  }
} finally {
  countCloudUse(); // a run that stops halfway has still used its messages
}

const count = (f) => records.filter(f).length;
const mean = (rows, f) => (rows.length ? Math.round(rows.reduce((s, r) => s + (f(r) ?? 0), 0) / rows.length) : null);
const fresh = records.filter((r) => !r.resumed); // decided in this run; the rest were found already decided in Meko
// Requests whose model use is on record for all three agents. After a run was stopped and continued,
// that includes the requests of the earlier part: their figures are read back from the stored outcomes.
const measured = records.filter((r) => ['intake', 'policy', 'decision'].every((step) => r.model_usage_by_step?.[step]?.input_tokens));
// What one agent was sent for one request. A call that had to be repeated is left out, so the figure is one prompt.
const sent = (step, rows = measured) => mean(rows.filter((r) => (r.model_usage_by_step?.[step]?.tries ?? 1) === 1), (r) => r.model_usage_by_step?.[step]?.input_tokens);
const quarter = Math.ceil(measured.length / 4);
const wide = records.flatMap((r) => r.searches);
/** How many of these requests the agents got right, and which they got wrong. */
function score(rows) {
  return {
    policy_agent_correct: rows.filter((r) => r.correct.policy).length,
    desk_decision_correct: rows.filter((r) => r.correct.desk).length,
    precedent_cited_correctly: rows.filter((r) => r.correct.precedent).length,
    wrong: rows.filter((r) => !r.correct.desk || !r.correct.policy || !r.correct.precedent).map((r) => ({
      id: r.request_id,
      plant: r.plant,
      policy: `${r.policy_outcome} (rules say ${r.given_state.policy})`,
      desk: `${r.desk_decision}${r.desk_follows_precedent ? ` ${r.desk_follows_precedent}` : ''} (rules say ${r.given_state.desk}${r.given_state.precedent ? ` ${r.given_state.precedent}` : ''})`,
    })),
  };
}
const summary = {
  meko: meko.target,
  datapack_id: store.datapack_id,
  model: opt.scripted ? 'scripted' : opt.model,
  ledger: opt.ledger,
  context: opt['no-search'] ? 'no search: whole policy, every precedent and every earlier outcome sent' : 'Meko search',
  requests: records.length,
  decided_in_this_run: fresh.length,
  found_already_decided_in_meko: records.length - fresh.length,
  ...score(records),
  desk_matches_answer_key: count((r) => r.correct.matches_key),
  // The effect of shared precedent: how often the outcome that stands is reached with and without it.
  final_reached_by_policy_agent_alone: count((r) => r.policy_outcome === r.final),
  final_reached_by_desk_with_precedent: count((r) => r.desk_decision === r.final),
  overruled_by_person: count((r) => r.overruled),
  // The requests the agents' instructions were never adjusted on, counted on their own.
  held_out: heldOutIds.size ? { requests: count((r) => heldOutIds.has(r.request_id)), ...score(records.filter((r) => heldOutIds.has(r.request_id))) } : undefined,
  // Tokens and cost of the model, from the usage stored with each outcome.
  model_tokens: measured.reduce((s, r) => s + r.model_usage.input_tokens + r.model_usage.output_tokens, 0),
  model_cost_usd: Number(measured.reduce((s, r) => s + r.model_usage.cost_usd, 0).toFixed(4)),
  model_cost_usd_this_run: Number(fresh.reduce((s, r) => s + (r.model_usage?.cost_usd ?? 0), 0).toFixed(4)),
  // Tokens for one decision: all three agents together, and what each agent was sent.
  tokens_per_decision: {
    requests_measured: measured.length,
    all_agents: mean(measured, (r) => r.model_usage.input_tokens + r.model_usage.output_tokens),
    sent_to_intake_agent: sent('intake'),
    sent_to_policy_agent: sent('policy'),
    sent_to_decision_agent: sent('decision'),
    // Does the cost of a decision grow as the desk's history grows? One figure per quarter of the run.
    sent_to_decision_agent_by_quarter: quarter ? [0, 1, 2, 3].map((q) => sent('decision', measured.slice(q * quarter, (q + 1) * quarter))) : [],
    replies_sent_back_to_the_model: measured.reduce((s, r) => s + Object.values(r.model_usage_by_step).reduce((n, u) => n + (u.tries ?? 1) - 1, 0), 0),
  },
  // What the decision agent's wide searches in Meko brought back over the run.
  wide_search: wide.length
    ? {
        searches: wide.length,
        memories_returned: wide.reduce((s, w) => s + w.memories_returned, 0),
        of_which_not_written_by_the_desk: wide.reduce((s, w) => s + w.of_which_not_written_by_the_desk, 0),
        match_quality: Object.fromEntries(['high', 'mid', 'low'].map((b) => [b, wide.filter((w) => w.match === b).length])),
        tokens_saved_as_Meko_estimates: wide.reduce((s, w) => s + (w.tokens_saved_as_Meko_estimates ?? 0), 0),
      }
    : null,
  precedents_searchable_after_ms: records.filter((r) => r.review?.precedent).map((r) => ({ id: r.review.precedent.id, ms: r.review.precedent.searchable_after_ms ?? null })),
  meko_calls: store.usage,
  seconds: Math.round((Date.now() - started) / 1000),
};

const label = opt.scripted ? 'scripted' : opt.model.replace(/[^a-z0-9.-]+/gi, '_');
const dir = opt.out ?? new URL(`../out/${stamp}-${meko.target}-${label}${opt['no-search'] ? '-no-search' : ''}${opt.holdout ? '-holdout' : ''}/`, import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/records.json`, JSON.stringify(records, null, 2));
writeFileSync(`${dir}/summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Saved to ${dir}`);
