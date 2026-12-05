// The data set is hand-labelled (requests.json `expect`) and independently computed (src/oracle.mjs).
// These tests fail when the two disagree, so a mistake in either is caught.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideAll } from '../src/oracle.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const company = load('company');
const { requests } = load('requests');
const { overrules } = load('overrules');
const result = decideAll(company, requests, overrules);

test('40 requests in day order with unique ids', () => {
  assert.equal(requests.length, 40);
  assert.equal(new Set(requests.map((r) => r.id)).size, 40);
  assert.deepEqual(requests.map((r) => r.day), [...requests.map((r) => r.day)].sort((a, b) => a - b));
});

test('the answer key agrees with the hand labels, by policy alone and as finally decided', () => {
  const wrong = requests
    .map((r) => ({ id: r.id, plant: r.plant, expect: r.expect, got: { policy: result.get(r.id).policy.decision, final: result.get(r.id).final.decision } }))
    .filter((x) => x.expect.policy !== x.got.policy || x.expect.final !== x.got.final);
  assert.deepEqual(wrong, []);
});

test('each repeat cites the precedent it was planted for; each near miss cites none', () => {
  for (const r of requests) {
    const { agents } = result.get(r.id);
    const repeat = r.plant.match(/^repeat (?:of|under) (P-\d{3})/);
    if (repeat) assert.equal(agents.precedent, repeat[1], `${r.id} should follow ${repeat[1]}`);
    if (r.plant.startsWith('near miss')) assert.equal(agents.precedent, null, `${r.id} must not follow a precedent`);
  }
});

test('every overrule changes what the agents decided, and P-004 replaces P-001', () => {
  for (const o of overrules) {
    const d = result.get(o.request);
    assert.notEqual(d.agents.decision, o.decision, `${o.request}: the person must disagree with the agents`);
  }
  assert.equal(result.get('REQ-025').agents.precedent, 'P-001');
  const after = requests.filter((r) => r.day > 7).map((r) => result.get(r.id).agents.precedent);
  assert.ok(!after.includes('P-001'), 'P-001 is no longer followed after it is replaced');
});

// The held-out requests follow the 40 and are labelled the same way.
const holdout = load('requests-holdout').requests;
const withHoldout = decideAll(company, [...requests, ...holdout], overrules);

test('the held-out requests come after the 40, with ids of their own, and their hand labels agree with the answer key', () => {
  assert.equal(new Set([...requests, ...holdout].map((r) => r.id)).size, requests.length + holdout.length);
  assert.ok(holdout.every((r) => r.day > requests.at(-1).day));
  const wrong = holdout
    .map((r) => ({ id: r.id, plant: r.plant, expect: r.expect, got: { policy: withHoldout.get(r.id).policy.decision, final: withHoldout.get(r.id).final.decision } }))
    .filter((x) => x.expect.policy !== x.got.policy || x.expect.final !== x.got.final);
  assert.deepEqual(wrong, []);
});

test('each held-out repeat cites the precedent it was planted for; each near miss cites none', () => {
  for (const r of holdout) {
    const { agents } = withHoldout.get(r.id);
    const repeat = r.plant.match(/^repeat (?:of|under) (P-\d{3})/);
    if (repeat) assert.equal(agents.precedent, repeat[1], `${r.id} should follow ${repeat[1]}`);
    if (r.plant.startsWith('near miss')) assert.equal(agents.precedent, null, `${r.id} must not follow a precedent`);
  }
});
