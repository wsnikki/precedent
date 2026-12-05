// The desk end to end through a real local Meko, with the scripted stand-in for the model (no cost).
// Skipped when no local Meko is running (`meko start`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Meko } from '../src/meko.mjs';
import { Store } from '../src/store.mjs';
import { MemoryLedger } from '../src/ledger.mjs';
import { Desk } from '../src/desk.mjs';
import { scriptedDesk } from '../src/scripted.mjs';
import { decideAll } from '../src/oracle.mjs';
import { DECISION } from '../src/agents.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const company = load('company');
const { requests } = load('requests');
const { overrules } = load('overrules');
const policyText = readFileSync(new URL('../data/policy.md', import.meta.url));
const key = decideAll(company, requests, overrules);
const firstTwoDays = requests.filter((r) => r.day <= 2);

let meko = null;
try {
  meko = Meko.connect('local');
  await meko.tools();
} catch {
  meko = null;
}
const skip = meko ? false : 'no local Meko running';

async function newDesk(store, ask = scriptedDesk) {
  const desk = new Desk({ store, ledger: new MemoryLedger(company), ask, overrules });
  await desk.loadPolicy('purchasing-policy.md', policyText);
  return desk;
}
const drop = (store) => meko.call('datapack_delete', { datapack_id: store.datapack_id, conversation_id: 'cleanup' }).catch(() => {});

test('a precedent set by a person on day 1 is found in shared knowledge and followed on day 2', { skip }, async () => {
  const store = await Store.create(meko, `test-desk-${Date.now()}`);
  try {
    const desk = await newDesk(store);
    const got = {};
    for (const r of firstTwoDays) got[r.id] = await desk.process(r);

    for (const r of firstTwoDays) assert.equal(got[r.id].final, key.get(r.id).final.decision, `${r.id} final`);
    assert.equal(got['REQ-003'].overruled, true);
    assert.equal(got['REQ-006'].follows_precedent, 'P-001', 'REQ-006 follows the precedent set on REQ-003');
    assert.equal(got['REQ-007'].follows_precedent, null, 'REQ-007 only looks similar');

    // A second desk with an empty ledger, on the same datapack, rebuilds its state from Meko alone.
    const again = await newDesk(store, () => assert.fail('a decided request must not reach the model again'));
    for (const r of firstTwoDays) {
      const o = await again.process(r);
      assert.equal(o.resumed, true);
      assert.equal(o.final, got[r.id].final);
    }
    assert.deepEqual(again.ledger.left, desk.ledger.left);
    assert.deepEqual([...again.ledger.precedents.keys()], ['P-001', 'P-002']);
  } finally {
    await drop(store);
  }
});

test('a run that stops before the decision resumes from the steps already in Meko', { skip }, async () => {
  const store = await Store.create(meko, `test-resume-${Date.now()}`);
  try {
    const failing = (q) => (q.agent === DECISION ? Promise.reject(new Error('model unavailable')) : scriptedDesk(q));
    const first = await newDesk(store, failing);
    await assert.rejects(first.process(requests[0]), /model unavailable/);

    const asked = [];
    const second = await newDesk(store, (q) => (asked.push(q.agent), scriptedDesk(q)));
    const o = await second.process(requests[0]);
    assert.deepEqual(asked, [DECISION], 'intake and policy are not repeated');
    assert.equal(o.final, 'approve');
    assert.equal(o.steps.intake.resumed, true);
  } finally {
    await drop(store);
  }
});

test("a person's review after the desk has decided sets a precedent, corrects the outcome and the ledger, and later requests follow it", { skip }, async () => {
  const store = await Store.create(meko, `test-review-${Date.now()}`);
  const byId = (id) => requests.find((r) => r.id === id);
  const ruling = (o) => ({ decision: o.decision, reason: o.reason, precedent: { title: o.precedent.title, rule: o.precedent.rule } });
  try {
    // No scripted reviews: the agents decide day 1 by the policy alone.
    const desk = new Desk({ store, ledger: new MemoryLedger(company), ask: scriptedDesk });
    await desk.loadPolicy('purchasing-policy.md', policyText);
    for (const r of requests.filter((x) => x.day === 1)) await desk.process(r);
    const three = byId('REQ-003');
    assert.equal(desk.ledger.decisionOn('REQ-003'), 'reject');
    const left = desk.ledger.left[three.team];

    await assert.rejects(desk.review(byId('REQ-006'), ruling(overrules[0])), /has not been decided/);
    await assert.rejects(desk.review(three, { decision: 'approve', reason: '', precedent: { title: 't', rule: 'r' } }), /needs a reason/);

    const out = await desk.review(three, ruling(overrules[0]));
    assert.equal(out.final, 'approve');
    assert.equal(out.desk_decision, 'reject', "the desk's own decision stays on record");
    assert.equal(out.overruled, true);
    assert.equal(out.review.precedent.id, 'P-001', 'the next free precedent id');
    assert.match(out.review.entered_from, /command line/);
    assert.equal(desk.ledger.decisionOn('REQ-003'), 'approve');
    assert.equal(desk.ledger.left[three.team], left - three.amount, 'the approval now uses budget');
    await assert.rejects(desk.review(three, ruling(overrules[0])), /already reviewed/);

    // A new desk with an empty ledger sees the corrected outcome and the precedent, and the next request follows it.
    const again = new Desk({ store, ledger: new MemoryLedger(company), ask: scriptedDesk });
    const outcomes = await again.catchUp(requests);
    assert.equal(outcomes.get('REQ-003').final, 'approve');
    assert.deepEqual(again.ledger.precedentsInForce(), ['P-001']);
    assert.equal(again.ledger.left[three.team], left - three.amount);
    const six = await again.process(byId('REQ-006'));
    assert.equal(six.final, 'approve');
    assert.equal(six.follows_precedent, 'P-001');
  } finally {
    await drop(store);
  }
});

test('an audit report stored in Meko is listed and comes back whole', { skip }, async () => {
  const store = await Store.create(meko, `test-report-${Date.now()}`);
  try {
    const text = '# Audit report\n\nTwo requests, one overruled.\n';
    const filed = await store.fileReport('audit-report.md', text, '2 requests, day 1 to day 1');
    assert.equal(await store.readReport(filed.hash), text);
    const [listed] = await store.reports();
    assert.equal(listed.hash, filed.hash);
    assert.match(listed.said, /2 requests, day 1 to day 1/);
  } finally {
    await drop(store);
  }
});
