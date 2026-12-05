#!/usr/bin/env node
// Ask Meko itself whether the desk's searches got better as people set precedents.
//
// Meko Cloud logs every wide search with how good the match was (high, mid or low).
// This script reads that log for one datapack, takes every question whose first asking came back weak (low),
// and has Meko replay it now (its self-learning "verify"). Meko reports the band before and after.
// Every weak question is replayed and reported, also the ones that did not improve.
//
//   MEKO_TARGET=cloud node bin/replay.mjs --datapack <id> --out out/replay.json
//
// Meko Cloud only. Each replay counts as one search; Meko allows 10 replays a minute.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { Meko } from '../src/meko.mjs';
import { DESK } from '../src/store.mjs';
import { addUsage } from '../src/tally.mjs';

const { values: opt } = parseArgs({ options: { datapack: { type: 'string' }, out: { type: 'string' }, last: { type: 'string', default: '14d' } } });
if (!opt.datapack) {
  console.error('Usage: MEKO_TARGET=cloud node bin/replay.mjs --datapack <id> [--out <file.json>]');
  process.exit(2);
}
const meko = Meko.connect();
if (meko.target !== 'cloud') {
  console.error('The search log and its replay exist only on Meko Cloud. Set MEKO_TARGET=cloud.');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = await meko.call('conversation_create', { agent_id: DESK, session_id: 'admin', datapack_id: opt.datapack, title: 'Desk admin' });
const here = { datapack_id: opt.datapack, conversation_id: admin.id };

const status = await meko.call('selflearning_status', { ...here, last: opt.last });

const rows = [];
for (let page = 1; ; page++) {
  const log = await meko.call('selflearning_query_log', { ...here, band: 'all', last: opt.last, page });
  rows.push(...(log.rows ?? []));
  if (!log.has_more) break;
}
rows.sort((a, b) => a.searched_at.localeCompare(b.searched_at));

// The first time each question was asked, and how often it was asked in all.
const first = new Map();
for (const r of rows) {
  if (!first.has(r.query)) first.set(r.query, { ...r, asked: 0 });
  first.get(r.query).asked++;
}
const weak = [...first.values()].filter((r) => r.band === 'low');

const replays = [];
for (const [i, r] of weak.entries()) {
  if (i && i % 9 === 0) await sleep(61000); // Meko allows 10 replays a minute
  const v = await meko.call('selflearning_verify', { ...here, log_id: r.id });
  addUsage({ searches: 1 });
  replays.push({
    question: r.query,
    first_asked_at: r.searched_at,
    times_asked: r.asked,
    reason_then: r.reason,
    before: { band: v.before?.band ?? r.band, best_score: v.before?.best_score ?? r.best_score },
    after: { band: v.after?.band ?? null, best_score: v.after?.best_score ?? null },
    outcome: v.outcome,
    best_result_now: v.top_results?.[0]?.title ?? null,
  });
}

const tally = (list, f) => list.reduce((t, x) => ((t[f(x)] = (t[f(x)] ?? 0) + 1), t), {});
const report = {
  datapack_id: opt.datapack,
  read_at: new Date().toISOString(),
  searches_logged: rows.length,
  distinct_questions: first.size,
  bands_of_all_searches: tally(rows, (r) => r.band),
  meko_quality: status.quality,
  weak_on_first_asking: weak.length,
  replay_outcomes: tally(replays, (r) => r.outcome),
  replays,
};

console.log(`${rows.length} wide searches logged by Meko (${Object.entries(report.bands_of_all_searches).map(([b, n]) => `${n} ${b}`).join(', ')}); ${first.size} distinct questions.`);
console.log(`${weak.length} questions came back weak the first time they were asked. Replayed now by Meko:`);
for (const r of replays) {
  console.log(`  ${r.outcome.padEnd(9)} ${r.before.band} ${r.before.best_score} -> ${r.after.band} ${r.after.best_score}  ${r.question.slice(0, 110)}`);
}
console.log(`Outcomes: ${JSON.stringify(report.replay_outcomes)}`);
if (opt.out) {
  mkdirSync(dirname(opt.out), { recursive: true });
  writeFileSync(opt.out, JSON.stringify(report, null, 2));
  console.log(`Saved to ${opt.out}`);
}
