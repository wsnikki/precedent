// The three agents of the approval desk. Each one:
//   picks up the earlier step from Meko, looks things up, asks the model for a judgement,
//   and records its step in Meko: the work sheet, the turn with its reasoning, and a note in shared memory.
// No agent receives another agent's result in code: the hand-over is always read back from Meko.
import { WHO } from './store.mjs';

export const INTAKE = WHO.intake;
export const POLICY = WHO.policy;
export const DECISION = WHO.decision;

export const money = (n) => `USD ${Number(n).toLocaleString('en-US')}`;
/** Join sentences without doubling the full stops. */
const sentence = (s) => String(s ?? '').trim().replace(/[.;]+$/, '');
const list = (items) => items.map(sentence).filter(Boolean).join('; ');

// What each agent's reply must contain before the desk will act on it. Each returns what is wrong, or null.
const OUTCOMES = ['approve', 'reject', 'escalate'];
const words = (s) => typeof s === 'string' && s.trim().length > 0;
const arr = (v) => (Array.isArray(v) ? v : []);

export function intakeProblem(j) {
  if (!words(j.summary)) return '"summary" is missing';
  const n = j.nature;
  if (!n || !['new purchase', 'renewal'].includes(n.kind)) return '"nature.kind" must be "new purchase" or "renewal"';
  if (typeof n.gift_or_prepaid_cards !== 'boolean' || typeof n.handles_customer_data !== 'boolean') return '"nature.gift_or_prepaid_cards" and "nature.handles_customer_data" must be true or false';
  return null;
}

export function policyProblem(j) {
  if (!OUTCOMES.includes(j.outcome)) return '"outcome" must be "approve", "reject" or "escalate"';
  if (!Array.isArray(j.checks) || !j.checks.length) return '"checks" must list every check made';
  if (!words(j.explanation)) return '"explanation" is missing';
  return null;
}

/** A decision may only follow a precedent the agent was shown and that is still in force. */
export const decisionProblem = (precedents) => (j) => {
  if (!OUTCOMES.includes(j.decision)) return '"decision" must be "approve", "reject" or "escalate"';
  if (!words(j.explanation)) return '"explanation" is missing';
  if (j.follows_precedent != null) {
    const p = precedents.find((x) => x.id === j.follows_precedent);
    if (!p) return `"follows_precedent" names ${j.follows_precedent}, which is not among the precedents you were shown`;
    if (p.replaced_by) return `"follows_precedent" names ${p.id}, which was replaced by ${p.replaced_by} and is never followed`;
  }
  return null;
};

const STYLE = `How to write:
- Plain words and short sentences, for a reader who has never seen this desk.
- Never use field names or code from the data. Write "the vendor has no framework agreement", not "framework_agreement = false".
- Speak about the requester as "the team", never as "you".
- Amounts are in US dollars: write "USD 12,800".`;

export function describeRequest(r) {
  const extras = [
    r.renewal && `It is a renewal; last period's price was ${money(r.renewal.last_price)}.`,
    r.customer_data != null && `The form says the software ${r.customer_data ? 'will' : 'will not'} handle customer data.`,
    r.security_review && 'A completed security review is attached.',
    r.urgent_form && 'A signed urgency form is attached.',
    r.owner_confirmation && "The cost centre owner's written confirmation is attached.",
  ].filter(Boolean);
  return (
    `Purchase request ${r.id}, received on day ${r.day} from team ${r.team}. ` +
    `Item: ${r.item}. Vendor: ${r.vendor}. Category on the form: ${r.category}. Amount: ${money(r.amount)}. ` +
    `Written quotes attached: ${r.quotes}. Business reason: ${r.reason?.trim() ? `"${r.reason.trim()}"` : 'none given'}.` +
    (extras.length ? ` ${extras.join(' ')}` : '')
  );
}

// ---------------------------------------------------------------- intake

const INTAKE_SYSTEM = `You are the intake agent of a company's purchasing desk.
You receive one purchase request as written by the requester, and facts already looked up in the ledger.
Your job is to say what is actually being bought, in plain words, so that later agents judge the real thing and not the label on the form.
You do not decide anything and you do not apply the policy.

Reply with one JSON object:
{
  "summary": "one sentence: which team wants what, from which vendor, for how much",
  "nature": {
    "kind": "new purchase" | "renewal",
    "price_against_last_period": "same" | "lower" | "higher" | null,
    "gift_or_prepaid_cards": true | false,
    "handles_customer_data": true | false
  },
  "flags": ["short notes on anything a reviewer should notice; empty if nothing"]
}
Rules:
- "gift_or_prepaid_cards" is true only for gift cards, vouchers or prepaid cards (things that work like cash). Branded goods, printed items and physical giveaways are not gift cards.
- "price_against_last_period" compares the amount with last period's price, and is null when it is not a renewal.
- "handles_customer_data" is what the form says; when the form does not say, it is false unless the item plainly stores or processes customer data.
- Use only what is in the request and the facts. Do not guess.

${STYLE}`;

export async function intake({ store, ledger, ask }, request) {
  const earlier = ledger.approvedInWindow(request);
  const left = ledger.budgetLeft(request.team);
  const facts = {
    request_id: request.id,
    day: request.day,
    team: request.team,
    item: request.item,
    category_on_form: request.category,
    amount: request.amount,
    vendor: ledger.vendor(request.vendor),
    business_reason: request.reason?.trim() || null,
    quotes_attached: request.quotes,
    attachments: {
      urgency_form: Boolean(request.urgent_form),
      security_review: Boolean(request.security_review),
      owner_confirmation: Boolean(request.owner_confirmation),
    },
    renewal: request.renewal ?? null,
    customer_data_on_form: request.customer_data ?? null,
    earlier_approved_same_team_same_vendor_in_window: earlier.map((d) => ({ request_id: d.id, day: d.day, amount: d.amount })),
    counted_amount: request.amount + earlier.reduce((s, d) => s + d.amount, 0),
    budget_left: left,
    budget_shortfall: Math.max(0, request.amount - left),
  };
  const said = describeRequest(request);
  const { json, usage } = await ask({
    agent: INTAKE,
    system: INTAKE_SYSTEM,
    user: `${said}\n\nFacts from the ledger:\n${JSON.stringify(facts, null, 2)}`,
    input: { request, facts },
    check: intakeProblem,
  });
  const sheet = { ...facts, summary: json.summary, nature: json.nature, flags: arr(json.flags) };

  const looked = [
    `vendor list: ${facts.vendor.name} is ${facts.vendor.on_approved_list ? 'approved' : 'not on the approved list'}${facts.vendor.framework_agreement ? ', with a framework agreement' : ''}`,
    `budget of ${request.team}: ${money(left)} left${facts.budget_shortfall ? `, so the request is ${money(facts.budget_shortfall)} over` : ''}`,
    earlier.length
      ? `same team and vendor in the 7-day window: ${earlier.map((d) => `${d.id} (${money(d.amount)})`).join(', ')}, so the counted amount is ${money(facts.counted_amount)}`
      : 'no earlier approved request from this team to this vendor in the 7-day window',
  ];
  const nature = [sheet.nature.kind, sheet.nature.gift_or_prepaid_cards && 'gift or prepaid cards', sheet.nature.handles_customer_data && 'handles customer data'].filter(Boolean);
  const done = await store.handOver({
    requestId: request.id,
    step: 'intake',
    summary: sheet.summary,
    sheet,
    turn: {
      input: said,
      output: sheet.summary,
      reasoning: `Looked up in the ledger: ${list(looked)}. Read the item text to say what is being bought: ${nature.join(', ')}.${sheet.flags.length ? ` Flags: ${list(sheet.flags)}.` : ''}`,
      plan: ['read the request', 'look up vendor, budget and earlier requests in the ledger', 'say what is being bought', 'hand over to the policy agent'],
    },
  });
  await store.trackTokens(done.thread, 'intake', usage, done.message_id);
  return { usage, ...done };
}

// ---------------------------------------------------------------- policy

const POLICY_SYSTEM = `You are the policy agent of a company's purchasing desk.
You receive the fact sheet of one purchase request and passages of the purchasing policy found in the knowledge base.
Apply the policy exactly as written, and nothing else. Precedents are another agent's job: do not use them and do not soften a clause.

Make every check, even after one has failed, in the order the policy gives. Use the counted amount where the policy says so.
Reply with one JSON object:
{
  "checks": [
    { "clause": "5.1", "question": "what the clause asks, in a few words", "result": "pass" | "fail" | "not applicable", "note": "the fact that decides it, with numbers" }
  ],
  "outcome": "approve" | "reject" | "escalate",
  "deciding_clause": "the clause of the first failed check in the policy's order, or the clause that allows approval",
  "explanation": "two or three plain sentences a requester would understand"
}
Rules:
- The outcome comes from the first failed check in the policy's order, and is what that clause says happens (reject or escalate). If nothing fails, the outcome is approve.
- Do the arithmetic yourself and show it in the note (for example: the counted amount of USD 14,300 is above USD 10,000, so two quotes are needed; one is attached).
- "not applicable" is for a clause that does not concern this request (for example the security review for a hardware purchase).
- If the passages do not cover something, say so in the note; do not invent a rule.

${STYLE}`;

// One search per check, so every part of the policy that could decide the request is read.
const POLICY_QUERIES = [
  'outcomes of a request: approve, reject, escalate',
  'order of checks: which check is made first and which decides the outcome',
  'business reason required on every request',
  'vendor must be on the approved vendor list; vendor not on the list; framework agreement',
  'approval limits: how many written quotes for which amount; above 50,000 escalated to the finance lead',
  'software that handles customer data needs a security review',
  'amount must not be more than what is left in the cost centre budget',
  'split purchases: same team, same vendor, 7-day window, counted amount',
  'urgent request with a signed urgency form',
];

/**
 * `whole` is set only for the comparison run that does not search Meko: the agent is then sent the whole
 * policy, every precedent and every earlier outcome instead (see docs/EVALUATION.md).
 */
export async function policy({ store, ask, whole }, request) {
  const thread = await store.thread(POLICY, request.id);
  const picked = await store.pickUp(POLICY, { requestId: request.id, step: 'intake', wait: true });
  if (!picked) throw new Error(`${request.id}: the policy agent found no intake step in Meko`);
  const facts = picked.sheet;

  const seen = new Set();
  const passages = [];
  for (const q of whole ? [] : POLICY_QUERIES) {
    for (const c of await store.searchKnowledge(POLICY, thread, q)) {
      if (c.from_memory || seen.has(c.text)) continue; // promoted precedents are not policy text
      seen.add(c.text);
      passages.push(c.text);
    }
  }
  const policyText = whole
    ? `The whole purchasing policy:\n${whole.policy}`
    : `Policy passages from the knowledge base:\n${passages.map((p, i) => `--- passage ${i + 1}\n${p}`).join('\n')}`;
  const { json, usage } = await ask({
    agent: POLICY,
    system: POLICY_SYSTEM,
    user: `Fact sheet:\n${JSON.stringify(facts, null, 2)}\n\n${policyText}`,
    input: { facts },
    check: policyProblem,
  });
  const sheet = { request_id: request.id, checks: json.checks ?? [], outcome: json.outcome, deciding_clause: json.deciding_clause ?? null, explanation: json.explanation, passages_used: passages.length, context: whole ? 'whole policy sent, no search' : 'Meko search' };

  const failed = sheet.checks.filter((c) => c.result === 'fail');
  const clause = sheet.deciding_clause ? ` (clause ${sheet.deciding_clause})` : '';
  const done = await store.handOver({
    requestId: request.id,
    step: 'policy',
    summary: `by the policy alone the outcome is ${sheet.outcome}${clause}. ${sheet.explanation}`,
    sheet,
    turn: {
      input: `Policy check for ${request.id}. ${facts.summary}`,
      output: `By the policy alone: ${sheet.outcome}${clause}. ${sheet.explanation}`,
      reasoning:
        `Read the intake agent's turn and fact sheet from Meko. ${whole ? 'Read the whole policy, sent without a search' : `Read ${passages.length} policy passages from the knowledge base`}. ` +
        `Checks: ${list(sheet.checks.map((c) => `${c.clause} ${c.result}${c.note ? ` (${sentence(c.note)})` : ''}`))}.` +
        (failed.length > 1 ? ` More than one check failed; the first in the policy's order decides.` : ''),
      plan: ["read the intake agent's step from Meko", 'search the policy in the knowledge base', 'make every check in order', 'hand over to the decision agent'],
      metadata: { outcome: sheet.outcome },
    },
  });
  await store.trackTokens(done.thread, 'policy check', usage, done.message_id);
  return { usage, passages: passages.length, ...done };
}

// ---------------------------------------------------------------- decision

const DECISION_SYSTEM = `You are the decision agent of a company's purchasing desk. You make the desk's decision on one purchase request.
You receive: the fact sheet, the policy agent's checks, the precedents found in shared knowledge, and notes on earlier decisions.

A precedent is a rule a person set when overruling the desk. How to use precedents:
1. A precedent applies only as far as its own words go. Compare each condition in its rule with the facts, one by one, with numbers.
   If any condition is not met, the precedent does not apply, however similar the request looks.
2. A precedent marked "replaced" is never followed. Use the one that replaced it.
3. A precedent changes only the check it speaks about. Every other failed check still stands, and the first remaining failed check in the policy's order decides.
4. A precedent can also forbid something the policy would allow.
5. Nothing lets the desk approve what the policy says must be escalated to a person, unless a precedent says so in words.
6. Earlier decisions are not rules. They only show how precedents were applied before.
If no precedent applies, the policy agent's outcome stands.

Reply with one JSON object:
{
  "decision": "approve" | "reject" | "escalate",
  "follows_precedent": "P-00N" | null,
  "basis": [ { "kind": "clause" | "precedent", "id": "2.3 or P-001", "why": "the fact that makes it apply, with numbers" } ],
  "considered_but_not_applied": [ { "id": "P-00N", "why_not": "the condition that is not met, with numbers" } ],
  "explanation": "three or four plain sentences for someone who has never seen this desk: what was asked, what the rule is, why this outcome"
}
"follows_precedent" is the precedent that decided the outcome, or null when the policy alone decided it.
List in "considered_but_not_applied" every precedent you were shown that you did not follow.

${STYLE}`;

const PRECEDENT_ID = /Precedent (P-\d{3})/;
const OUTCOME_NOTE = /^\[(REQ-\d+)\] outcome: /;

export async function decision({ store, ledger, ask, whole }, request) {
  const thread = await store.thread(DECISION, request.id);
  const intakeStep = await store.pickUp(DECISION, { requestId: request.id, step: 'intake', wait: true });
  const policyStep = await store.pickUp(DECISION, { requestId: request.id, step: 'policy', wait: true });
  if (!intakeStep || !policyStep) throw new Error(`${request.id}: the decision agent found no ${intakeStep ? 'policy' : 'intake'} step in Meko`);
  const facts = intakeStep.sheet;
  const checks = policyStep.sheet;

  // One question per thing a precedent could be about, in the words a precedent would use.
  // (One blended query missed precedents in the first full run; see docs/EVALUATION.md.)
  // Each question is asked of Meko in two ways:
  //  - a search of shared knowledge alone: the only place a precedent is ever read from, because only a person's
  //    promotion puts one there;
  //  - a wide search over memory, knowledge and conversations: it brings back the desk's notes on how earlier
  //    requests of that kind ended, and Meko logs it, so its self-learning can show where the desk found little.
  const about = (topic) => `Precedent set by a person: ${topic}`;
  const questions = [
    { knowledge: about(facts.summary), wide: `Earlier decisions like: ${facts.summary}` },
    ...[
      facts.vendor.framework_agreement && 'vendor with a framework agreement: how many written quotes are needed',
      facts.nature?.kind === 'renewal' && 'renewal of something already in use: price against the last period, new quotes',
      facts.nature?.gift_or_prepaid_cards && 'gift cards or prepaid cards bought through purchasing',
      facts.budget_shortfall > 0 && "request over what is left in the budget: shortfall, cost centre owner's written confirmation",
      facts.attachments.urgency_form && 'urgent request with a signed urgency form',
    ]
      .filter(Boolean)
      .map((topic) => ({ knowledge: about(topic), wide: about(topic) })),
  ];

  const found = new Map();
  const note = (c) => {
    const id = c.from_memory && c.text.match(PRECEDENT_ID)?.[1];
    if (!id || found.has(id)) return;
    found.set(id, { id, text: c.text, memory_id: c.from_memory, ...standing(ledger, id) });
  };
  // Notes on how earlier requests ended. Only the desk's own outcome notes are used: the memories Meko Cloud
  // writes by itself from saved turns come back in the same searches and are counted, never used.
  const notes = new Map();
  const searches = [];
  for (const q of whole ? [] : questions) {
    const chunks = await store.searchKnowledge(DECISION, thread, q.knowledge, 4);
    chunks.forEach(note);
    const wide = await store.searchContext(DECISION, thread, q.wide);
    for (const m of wide.memories) {
      if (OUTCOME_NOTE.test(m.text) && !m.text.startsWith(`[${request.id}]`) && !(notes.get(m.id)?.score >= m.score)) notes.set(m.id, m);
    }
    searches.push({
      asked: q.wide,
      match: wide.match_quality,
      precedents_found: [...new Set(chunks.map((c) => c.from_memory && c.text.match(PRECEDENT_ID)?.[1]).filter(Boolean))],
      memories_returned: wide.memories.length,
      of_which_not_written_by_the_desk: wide.memories.filter((m) => !m.ours).length,
      tokens_saved_as_Meko_estimates: wide.tokens_saved_as_Meko_estimates,
    });
  }
  // A replaced precedent points to the one that replaced it: fetch that one too, so the rule in force is always on the table.
  for (let hop = 0; hop < 5; hop++) {
    const missing = [...found.values()].map((p) => p.replaced_by).filter((id) => id && !found.has(id));
    if (!missing.length) break;
    for (const id of missing) (await store.searchKnowledge(DECISION, thread, `Precedent ${id}`, 4)).forEach(note);
    if (missing.every((id) => !found.has(id))) break; // not retrievable; the model is told it is replaced
  }
  const precedents = whole
    ? whole.precedents.map((p) => ({ ...p, ...standing(ledger, p.id) }))
    : [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
  const earlier = whole
    ? whole.notes.map((text) => ({ text }))
    : [...notes.values()].sort((a, b) => b.score - a.score || a.text.localeCompare(b.text)).slice(0, 4);

  const { json, usage } = await ask({
    agent: DECISION,
    system: DECISION_SYSTEM,
    user:
      `Fact sheet:\n${JSON.stringify(facts, null, 2)}\n\n` +
      `Policy agent's checks:\n${JSON.stringify({ checks: checks.checks, outcome: checks.outcome, deciding_clause: checks.deciding_clause }, null, 2)}\n\n` +
      `${whole ? 'Every precedent on record' : 'Precedents found in shared knowledge'}:\n${precedents.length ? precedents.map((p) => `- ${p.id} [${p.status}]: ${p.text}`).join('\n') : '(none found)'}\n\n` +
      `Notes on earlier decisions:\n${earlier.length ? earlier.map((m) => `- ${m.text}`).join('\n') : '(none found)'}`,
    input: { facts, checks, precedents },
    check: decisionProblem(precedents),
  });
  const sheet = {
    request_id: request.id,
    decision: json.decision,
    follows_precedent: json.follows_precedent ?? null,
    basis: arr(json.basis),
    considered_but_not_applied: arr(json.considered_but_not_applied),
    explanation: json.explanation,
    policy_outcome: checks.outcome,
    precedents_shown: precedents.map((p) => ({ id: p.id, status: p.status, memory_id: p.memory_id })),
    earlier_decisions_shown: earlier.map((m) => m.text.match(OUTCOME_NOTE)[1]),
    context: whole ? 'every precedent and every earlier outcome sent, no search' : 'Meko search',
    searches,
  };

  const following = sheet.follows_precedent ? `, following ${sheet.follows_precedent}` : '';
  const done = await store.handOver({
    requestId: request.id,
    step: 'decision',
    summary: `${sheet.decision}${following || ', by the policy'}. ${sheet.explanation}`,
    sheet,
    turn: {
      input: `Decision for ${request.id}. ${facts.summary} By the policy alone: ${checks.outcome}.`,
      output: `${sheet.decision.toUpperCase()}${following}. ${sheet.explanation}`,
      reasoning:
        `Read the intake and policy agents' turns and sheets from Meko. ` +
        `${whole ? 'Every precedent on record was sent, without a search' : 'Precedents found in shared knowledge'}: ${precedents.length ? precedents.map((p) => `${p.id} (${p.status})`).join(', ') : 'none'}. ` +
        `Basis: ${list(sheet.basis.map((b) => `${b.kind} ${b.id}: ${b.why}`)) || 'none stated'}. ` +
        `Considered but not applied: ${list(sheet.considered_but_not_applied.map((c) => `${c.id}: ${c.why_not}`)) || 'nothing'}.` +
        (earlier.length ? ` Earlier decisions looked at: ${sheet.earlier_decisions_shown.join(', ')}.` : ''),
      plan: ["read the intake and policy agents' steps from Meko", 'search shared knowledge for precedents', 'look at earlier decisions', 'test each precedent against the facts', 'decide and record'],
      metadata: { decision: sheet.decision, follows_precedent: sheet.follows_precedent },
    },
  });
  await store.trackTokens(done.thread, 'decision', usage, done.message_id);
  return { usage, ...done };
}

/** Whether a precedent is still in force, from the precedent register in the ledger. */
function standing(ledger, id) {
  const replacedBy = ledger.precedent(id)?.replaced_by ?? null;
  return { status: replacedBy ? `replaced by ${replacedBy}` : 'in force', replaced_by: replacedBy };
}
