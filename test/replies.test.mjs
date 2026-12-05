// What the desk accepts from a model: each agent's reply is checked before it is acted on,
// and a reply that does not pass goes back to the model once with the complaint. No network, no cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { intakeProblem, policyProblem, decisionProblem } from '../src/agents.mjs';
import { openRouter } from '../src/llm.mjs';

const shown = [
  { id: 'P-001', replaced_by: 'P-004' },
  { id: 'P-004', replaced_by: null },
];
const decided = (extra) => ({ decision: 'approve', explanation: 'Because.', follows_precedent: null, ...extra });

test('a decision may follow only a precedent the agent was shown and that is still in force', () => {
  const problem = decisionProblem(shown);
  assert.equal(problem(decided()), null);
  assert.equal(problem(decided({ follows_precedent: 'P-004' })), null);
  assert.match(problem(decided({ follows_precedent: 'P-009' })), /not among the precedents you were shown/);
  assert.match(problem(decided({ follows_precedent: 'P-001' })), /replaced by P-004/);
  assert.match(problem(decided({ decision: 'maybe' })), /"decision" must be/);
  assert.match(problem(decided({ explanation: ' ' })), /"explanation" is missing/);
});

test('an intake or policy reply with parts missing is not accepted', () => {
  const nature = { kind: 'renewal', gift_or_prepaid_cards: false, handles_customer_data: false };
  assert.equal(intakeProblem({ summary: 'A team wants a thing.', nature }), null);
  assert.match(intakeProblem({ summary: 'A team wants a thing.' }), /nature\.kind/);
  assert.match(intakeProblem({ summary: 'x', nature: { ...nature, handles_customer_data: 'no' } }), /true or false/);
  assert.equal(policyProblem({ outcome: 'reject', checks: [{ clause: '2.3' }], explanation: 'Two quotes are needed.' }), null);
  assert.match(policyProblem({ outcome: 'hold', checks: [{}], explanation: 'x' }), /"outcome" must be/);
  assert.match(policyProblem({ outcome: 'reject', checks: [], explanation: 'x' }), /"checks"/);
});

/** Stand in for OpenRouter: answers with the given texts in turn and keeps what it was sent. */
function fakeOpenRouter(t, replies) {
  const sent = [];
  process.env.OPENROUTER_API_KEY = 'test-key-not-real';
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: replies[sent.length - 1] } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }));
  });
  return sent;
}
const check = (j) => (j.decision ? null : '"decision" is missing');

test('a reply that does not pass the check goes back to the model once, with the complaint', async (t) => {
  const sent = fakeOpenRouter(t, ['{"note": "no decision here"}', '```json\n{"decision": "reject"}\n```']);
  const { json, usage } = await openRouter('some/model')({ system: 's', user: 'u', check });
  assert.deepEqual(json, { decision: 'reject' });
  assert.equal(sent.length, 2);
  assert.match(sent[1].messages.at(-1).content, /cannot be used: "decision" is missing/);
  assert.deepEqual({ tries: usage.tries, input: usage.input_tokens, cost: usage.cost_usd }, { tries: 2, input: 20, cost: 0.002 });
});

test('two unusable replies in a row are an error, not a guess', async (t) => {
  fakeOpenRouter(t, ['not json at all', '{"still": "wrong"}']);
  await assert.rejects(openRouter('some/model')({ system: 's', user: 'u', check }), /unusable reply twice: "decision" is missing/);
});
