// Read one request's whole trail back from Meko: every agent's turn with its reasoning,
// every work sheet, the person's review and the outcome.
// Nothing here comes from the run's own memory; it is what an auditor could fetch months later.
import { DESK } from './store.mjs';

const STEPS = [
  { step: 'intake', who: 'Intake agent', kind: 'agent' },
  { step: 'policy', who: 'Policy agent', kind: 'agent' },
  { step: 'decision', who: 'Decision agent', kind: 'agent' },
  { step: 'review', who: 'Finance lead', kind: 'person' },
  { step: 'outcome', who: 'Approval desk', kind: 'desk' },
];

/**
 * @returns {Promise<null | {request_id, request, case_id, datapack_id, steps: object[], outcome: object}>}
 *   null when the request has no outcome in Meko yet
 */
export async function readCase(store, request) {
  const closed = await store.pickUp(DESK, { requestId: request.id, step: 'outcome' });
  if (!closed) return null;
  const outcome = closed.sheet;
  const steps = [];
  for (const s of STEPS) {
    const got = s.step === 'outcome' ? closed : await store.pickUp(DESK, { requestId: request.id, step: s.step });
    if (!got) continue;
    const t = got.turn;
    steps.push({
      step: s.step,
      who: s.who,
      kind: s.kind,
      agent_id: got.from,
      thread_id: got.thread,
      turn: { message_id: t.message_id, at: t.created_at ?? null, input: t.input, output: t.output, reasoning: t.reasoning ?? null, plan: t.plan ?? [] },
      sheet: got.sheet,
      sheet_hash: got.sheet_hash,
      handover_memory_id: outcome.steps?.[s.step]?.memory_id ?? null,
    });
  }
  return { request_id: request.id, request, case_id: closed.thread, datapack_id: store.datapack_id, steps, outcome };
}
