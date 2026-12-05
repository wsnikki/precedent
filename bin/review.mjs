#!/usr/bin/env node
// A person reviews one request the desk has decided, and rules on it.
// The ruling is stored in Meko with its reason, promoted to shared knowledge as a precedent,
// and from then on every agent has to follow it or say why it does not apply.
//
//   node bin/review.mjs --datapack <id> --request REQ-003
//       shows the desk's decision, then asks for the ruling: decision, reason, and the rule it sets
//   node bin/review.mjs --datapack <id> --request REQ-003 --decision approve \
//       --reason "..." --title "..." --rule "..." [--replaces P-001] [--by "finance lead"]
//       the same without questions
//
// --ledger postgres keeps the ledger in the Meko Cloud database. MEKO_TARGET=local (default) or cloud.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Meko } from '../src/meko.mjs';
import { Store } from '../src/store.mjs';
import { MemoryLedger } from '../src/ledger.mjs';
import { PostgresLedger, cloudConnection } from '../src/ledger-postgres.mjs';
import { Desk } from '../src/desk.mjs';
import { checkRoom, addUsage } from '../src/tally.mjs';

const { values: opt } = parseArgs({
  options: {
    datapack: { type: 'string' },
    request: { type: 'string' },
    decision: { type: 'string' },
    reason: { type: 'string' },
    title: { type: 'string' },
    rule: { type: 'string' },
    replaces: { type: 'string' },
    by: { type: 'string', default: 'finance lead' },
    ledger: { type: 'string', default: 'memory' },
  },
});
if (!opt.datapack || !opt.request) {
  console.error('Usage: node bin/review.mjs --datapack <id> --request <REQ-nnn> [--decision approve|reject|escalate --reason "..." --title "..." --rule "..." --replaces P-nnn]');
  process.exit(2);
}

const data = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const company = data('company');
const { requests } = data('requests');
const request = requests.find((r) => r.id === opt.request);
if (!request) {
  console.error(`There is no request ${opt.request} in data/requests.json.`);
  process.exit(2);
}

const meko = Meko.connect();
if (meko.target === 'cloud') checkRoom(2); // the review turn and the corrected outcome
const store = new Store(meko, opt.datapack);
let ledger = new MemoryLedger(company);
if (opt.ledger === 'postgres') {
  ledger = new PostgresLedger(cloudConnection(JSON.parse(readFileSync(new URL('../config/cloud.local.json', import.meta.url), 'utf8'))));
  ledger.reset(company);
}
const desk = new Desk({ store, ledger, ask: () => Promise.reject(new Error('a review does not call the model')), log: (m) => console.log(m) });

// The ledger is rebuilt from what Meko holds, so the review rests on the same record the agents used.
const outcomes = await desk.catchUp(requests);
const decided = outcomes.get(request.id);
if (!decided) {
  console.error(`${request.id} has not been decided by the desk in this datapack yet.`);
  process.exit(1);
}
console.log(`\n${request.id}: ${decided.summary}`);
console.log(`The desk decided: ${decided.desk_decision.toUpperCase()}${decided.desk_follows_precedent ? `, following ${decided.desk_follows_precedent}` : ''} (by the policy alone: ${decided.policy_outcome}).`);
console.log(`${decided.explanation}\n`);

const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
async function value(name, question) {
  if (opt[name]?.trim()) return opt[name].trim();
  if (!rl) throw new Error(`Give --${name}, or run this in a terminal to be asked.`);
  return (await rl.question(`${question}\n> `)).trim();
}
try {
  const ruling = {
    by: opt.by,
    decision: (await value('decision', 'Your decision (approve, reject or escalate)?')).toLowerCase(),
    reason: await value('reason', 'Your reason, in a sentence or two?'),
    precedent: {
      title: await value('title', 'A short title for the rule this sets?'),
      rule: await value('rule', 'The rule, in words an agent can test against the facts of a later request?'),
      replaces: opt.replaces?.trim() || null,
    },
  };
  const outcome = await desk.review(request, ruling);
  const p = outcome.review.precedent;
  console.log(`\nRecorded. ${request.id} now stands as: ${outcome.final.toUpperCase()}.`);
  console.log(`Precedent ${p.id} ("${p.title}") is in shared knowledge${p.replaces ? ` and replaces ${p.replaces}` : ''}; an agent's search found it after ${p.searchable_after_ms} ms.`);
} catch (e) {
  console.error(`Not recorded: ${e.message}`);
  process.exitCode = 1;
} finally {
  rl?.close();
  if (meko.target === 'cloud') addUsage(store.usage);
}
