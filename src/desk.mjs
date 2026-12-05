// The approval desk: takes one request through intake, policy check and decision,
// lets a person overrule, and records the outcome. Every step is stored in Meko,
// and a step that is already there is not done again, so a stopped run can be resumed.
import { DESK, WHO } from './store.mjs';
import { intake, policy, decision, describeRequest } from './agents.mjs';

export const FINANCE_LEAD = WHO.review; // a person, not an agent

export function precedentText(p, ruling, requestId, day) {
  return (
    `Precedent ${p.id}, in force from day ${day}. Set by the ${ruling.by} when reviewing ${requestId}. ` +
    `${p.title}. Rule: ${p.rule} Reason given: ${ruling.reason}` +
    (p.replaces ? ` This precedent replaces ${p.replaces}, which is no longer followed.` : '')
  );
}

const AGENT_STEPS = [
  ['intake', intake],
  ['policy', policy],
  ['decision', decision],
];

export class Desk {
  /**
   * @param {object} o
   * @param {import('./store.mjs').Store} o.store  where everything is kept (Meko)
   * @param {object} o.ledger          budgets, approved requests, precedent register
   * @param {Function} o.ask           the language model (see llm.mjs)
   * @param {object[]} [o.overrules]   what the person decides on review, by request
   * @param {Function} [o.log]
   * @param {string} [o.wholePolicy]   only for the comparison run: the agents do not search Meko and are sent
   *                                   the whole policy, every precedent and every earlier outcome instead
   */
  constructor({ store, ledger, ask, overrules = [], log = () => {}, wholePolicy = null }) {
    this.store = store;
    this.ledger = ledger;
    this.ask = ask;
    this.overrules = new Map(overrules.map((o) => [o.request, o]));
    this.log = log;
    this.whole = wholePolicy == null ? null : { policy: wholePolicy, precedents: [], notes: [] };
  }

  /** Put the policy into the knowledge base. */
  async loadPolicy(filename, bytes) {
    const thread = await this.store.thread(DESK, 'setup', 'Desk setup');
    await this.store.uploadKnowledge(thread, filename, bytes);
  }

  /**
   * Rebuild the ledger from the outcomes already stored in Meko, without deciding anything.
   * @returns {Promise<Map<string, object>>} the stored outcome of each request that has one
   */
  async catchUp(requests) {
    const outcomes = new Map();
    for (const r of requests) {
      const closed = await this.store.pickUp(DESK, { requestId: r.id, step: 'outcome' });
      if (!closed) continue;
      this.#bringLedgerUpToDate(r, closed.sheet);
      outcomes.set(r.id, closed.sheet);
    }
    return outcomes;
  }

  async process(request) {
    const { store, ledger } = this;
    const ctx = { store, ledger, ask: this.ask, whole: this.whole };
    const stored = (step, wait = false) => store.pickUp(DESK, { requestId: request.id, step, wait });

    const closed = await stored('outcome');
    if (closed) {
      this.#bringLedgerUpToDate(request, closed.sheet);
      this.log(`${request.id} already decided in Meko: ${closed.sheet.final}`);
      return { ...closed.sheet, resumed: true };
    }

    // Each step is skipped when it is already in Meko (a run that stopped halfway).
    const usage = {};
    const steps = {};
    const sheets = {};
    for (const [step, run] of AGENT_STEPS) {
      let have = await stored(step);
      const resumed = Boolean(have);
      if (!have) {
        const done = await run(ctx, request);
        usage[step] = done.usage;
        steps[step] = { agent: WHO[step], thread: done.thread, sheet: done.hash, message_id: done.message_id, memory_id: done.memory_id };
        have = await stored(step, true);
      } else {
        steps[step] = { agent: WHO[step], thread: have.thread, sheet: have.sheet_hash, message_id: have.turn.message_id, resumed };
      }
      sheets[step] = have.sheet;
    }

    const ruling = this.overrules.get(request.id);
    const review = (await stored('review'))?.sheet ?? (ruling ? await this.#recordReview(request, sheets.decision, ruling) : null);
    const outcome = await this.#close(request, { sheets, steps, usage, review });
    this.log(`${request.id} ${outcome.final}${outcome.follows_precedent ? ` (${outcome.follows_precedent})` : ''}${outcome.overruled ? ' [overruled]' : ''}`);
    return outcome;
  }

  /**
   * A person reviews a request the desk has already decided, and rules on it.
   * The ruling is recorded with its reason, promoted to shared knowledge as a precedent, and the request's
   * outcome and the ledger are corrected. The desk's own decision stays on record beside it.
   * @param {object} request
   * @param {{by?: string, decision: string, reason: string, entered_from?: string,
   *          precedent: {id?: string, title: string, rule: string, replaces?: string|null}}} ruling
   */
  async review(request, ruling) {
    const { store, ledger } = this;
    const stored = (step) => store.pickUp(DESK, { requestId: request.id, step });
    const closed = await stored('outcome');
    if (!closed) throw new Error(`${request.id} has not been decided by the desk yet`);
    if (closed.sheet.review) throw new Error(`${request.id} was already reviewed by the ${closed.sheet.review.by} (precedent ${closed.sheet.review.precedent.id})`);
    if (!['approve', 'reject', 'escalate'].includes(ruling.decision)) throw new Error('The decision must be approve, reject or escalate');
    for (const [name, value] of [['reason', ruling.reason], ['title', ruling.precedent?.title], ['rule', ruling.precedent?.rule]]) {
      if (!String(value ?? '').trim()) throw new Error(`A review needs a ${name}`);
    }
    const replaces = ruling.precedent.replaces ?? null;
    if (replaces && !ledger.precedent(replaces)) throw new Error(`${replaces} is not on record, so it cannot be replaced`);
    if (replaces && ledger.precedent(replaces).replaced_by) throw new Error(`${replaces} was already replaced by ${ledger.precedent(replaces).replaced_by}`);
    const id = ruling.precedent.id ?? ledger.nextPrecedentId();
    if (ledger.precedent(id)) throw new Error(`${id} is already on record`);

    const sheets = { intake: (await stored('intake')).sheet, policy: (await stored('policy')).sheet, decision: (await stored('decision')).sheet };
    const review = await this.#recordReview(request, sheets.decision, {
      by: 'finance lead',
      entered_from: 'the command line, by the person reviewing',
      ...ruling,
      precedent: { ...ruling.precedent, id, replaces },
    });
    const outcome = await this.#close(request, { sheets, steps: closed.sheet.steps, usage: closed.sheet.model_usage_by_step ?? {}, review });
    // Meko Cloud takes a few seconds to show a turn that was just saved: wait until the corrected outcome is what is read back.
    for (let i = 0; i < 30 && !(await stored('outcome'))?.sheet.review; i++) await new Promise((r) => setTimeout(r, 1000));
    this.log(`${request.id} reviewed by the ${review.by}: ${outcome.final} (${id})${outcome.overruled ? ' [overruled]' : ''}`);
    return outcome;
  }

  /** Record the outcome that stands for a request: in the ledger, and in Meko as the closing turn of the case. */
  async #close(request, { sheets, steps, usage, review }) {
    if (review) steps = { ...steps, review: { agent: FINANCE_LEAD, thread: review.thread, memory_id: review.precedent.memory_id } };
    const final = review?.decision ?? sheets.decision.decision;
    const outcome = {
      request_id: request.id,
      day: request.day,
      final,
      desk_decision: sheets.decision.decision,
      policy_outcome: sheets.policy.outcome,
      follows_precedent: review ? review.precedent.id : sheets.decision.follows_precedent,
      desk_follows_precedent: sheets.decision.follows_precedent,
      overruled: Boolean(review) && review.decision !== sheets.decision.decision,
      review: review ?? null,
      explanation: review
        ? `The ${review.by} reviewed the desk's decision (${sheets.decision.decision}) and decided: ${review.decision}. ${review.reason}`
        : sheets.decision.explanation,
      // The short note later requests find when they look for earlier decisions: how this one ended, and on what.
      note: review
        ? `${final}, decided by the ${review.by} on review, which set precedent ${review.precedent.id}. ${review.reason}`
        : `${final}${sheets.decision.follows_precedent ? `, following ${sheets.decision.follows_precedent}` : ', by the policy'}. ${sheets.decision.explanation}`,
      summary: sheets.intake.summary,
      steps,
      model_usage: Object.values(usage).reduce(
        (s, u) => ({ input_tokens: s.input_tokens + u.input_tokens, output_tokens: s.output_tokens + u.output_tokens, cost_usd: s.cost_usd + u.cost_usd, model: u.model }),
        { input_tokens: 0, output_tokens: 0, cost_usd: 0, model: null },
      ),
      model_usage_by_step: usage,
    };

    this.#bringLedgerUpToDate(request, outcome);
    const closing = await this.store.handOver({
      requestId: request.id,
      step: 'outcome',
      summary: outcome.note,
      sheet: outcome,
      turn: {
        input: describeRequest(request),
        output: `${final.toUpperCase()}. ${outcome.explanation}`,
        reasoning:
          `Intake agent: ${sheets.intake.summary} Policy agent: ${sheets.policy.outcome}${sheets.policy.deciding_clause ? ` (clause ${sheets.policy.deciding_clause})` : ''}. ` +
          `Decision agent: ${sheets.decision.decision}${sheets.decision.follows_precedent ? `, following ${sheets.decision.follows_precedent}` : ''}.` +
          (review ? ` Review by the ${review.by}: ${review.decision}; recorded as precedent ${review.precedent.id}.` : ''),
        plan: ['intake agent', 'policy agent', 'decision agent', ...(review ? [`review by the ${review.by}`] : []), 'record the outcome in the ledger'],
        metadata: { final, follows_precedent: outcome.follows_precedent },
      },
    });
    return { ...outcome, case_id: closing.thread };
  }

  /** A person's ruling on a request: recorded with its reason and promoted to shared knowledge as a precedent. */
  async #recordReview(request, decisionSheet, o) {
    const { store } = this;
    const thread = await store.thread(FINANCE_LEAD, request.id);
    const text = precedentText(o.precedent, o, request.id, request.day);
    const memoryId = await store.remember(FINANCE_LEAD, thread, text, {
      kind: 'precedent',
      precedent_id: o.precedent.id,
      request_id: request.id,
      replaces: o.precedent.replaces,
    });
    // Wait until an agent's own search returns the precedent: the next request must not be decided without it.
    const { waited_ms } = await store.promote(FINANCE_LEAD, thread, memoryId, `Precedent set by a person: ${o.precedent.title}`);
    const review = {
      request_id: request.id,
      by: o.by,
      decision: o.decision,
      reason: o.reason,
      entered_from: o.entered_from ?? 'the demonstration script (data/overrules.json)',
      thread,
      precedent: { ...o.precedent, text, memory_id: memoryId, day: request.day, searchable_after_ms: waited_ms },
    };
    await store.handOver({
      requestId: request.id,
      step: 'review',
      summary: `the ${o.by} decided ${o.decision} and set precedent ${o.precedent.id}. ${o.reason}`,
      sheet: review,
      turn: {
        input: `Review of ${request.id}. The desk decided: ${decisionSheet.decision}. ${decisionSheet.explanation}`,
        output: `${o.decision === decisionSheet.decision ? 'Confirmed' : 'Overruled'}: ${o.decision}. ${o.reason}`,
        reasoning: `${o.reason} Recorded as precedent ${o.precedent.id} ("${o.precedent.title}") and promoted to shared knowledge, so later requests follow it.${o.precedent.replaces ? ` It replaces ${o.precedent.replaces}; decisions already made under ${o.precedent.replaces} stay valid.` : ''}`,
        plan: ["read the desk's decision", 'decide', 'record the reason as a precedent', 'promote it to shared knowledge'],
        metadata: { decision: o.decision, precedent_id: o.precedent.id },
      },
    });
    return review;
  }

  /** Bring the ledger in line with the outcome that stands for a request. Safe to call twice. */
  #bringLedgerUpToDate(request, outcome) {
    const p = outcome.review?.precedent;
    if (p && !this.ledger.precedent(p.id)) {
      this.ledger.addPrecedent({ id: p.id, title: p.title, rule: p.rule, replaces: p.replaces, reason: outcome.review.reason, by: outcome.review.by, request: request.id, day: request.day, memory_id: p.memory_id });
      this.whole?.precedents.push({ id: p.id, text: p.text, memory_id: p.memory_id });
    }
    if (this.ledger.decisionOn(request.id) !== outcome.final) this.ledger.record(request, outcome.final); // a review replaces the desk's decision
    if (this.whole) {
      const note = `[${request.id}] outcome: ${outcome.note}`;
      const at = this.whole.notes.findIndex((n) => n.startsWith(`[${request.id}] `));
      if (at < 0) this.whole.notes.push(note);
      else this.whole.notes[at] = note;
    }
  }
}
