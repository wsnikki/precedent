// A stand-in for the language model, written as plain rules. NOT AI.
// It lets the tests and a first run of the desk work with no model key and at no cost.
// It answers from the same answer key the agents are scored against, so it is always right:
// it proves the plumbing through Meko, not the agents' judgement.
import { scripted } from './llm.mjs';
import { decideOne } from './oracle.mjs';
import { INTAKE, POLICY, DECISION } from './agents.mjs';

function asRequest(facts) {
  return {
    reason: facts.business_reason,
    vendor: facts.vendor.name,
    category: facts.nature.gift_or_prepaid_cards ? 'gift cards' : facts.category_on_form,
    amount: facts.amount,
    quotes: facts.quotes_attached,
    customer_data: facts.nature.handles_customer_data,
    security_review: facts.attachments.security_review,
    urgent_form: facts.attachments.urgency_form,
    owner_confirmation: facts.attachments.owner_confirmation,
    renewal: facts.renewal,
  };
}

/** The answer-key rules applied to one fact sheet, with the given precedents in force. */
export function decideFromFacts(facts, precedentIds) {
  const company = { vendors: { [facts.vendor.name]: { approved: facts.vendor.on_approved_list, framework: facts.vendor.framework_agreement } } };
  return decideOne(asRequest(facts), { company, left: facts.budget_left, counted: facts.counted_amount, inForce: new Set(precedentIds) });
}

export const scriptedDesk = scripted({
  [INTAKE]: ({ request }) => ({
    summary: `Team ${request.team} asks for ${request.item.toLowerCase()} from ${request.vendor} for ${request.amount.toLocaleString('en-US')}.`,
    nature: {
      kind: request.renewal ? 'renewal' : 'new purchase',
      price_against_last_period: !request.renewal ? null : request.amount === request.renewal.last_price ? 'same' : request.amount < request.renewal.last_price ? 'lower' : 'higher',
      gift_or_prepaid_cards: request.category === 'gift cards',
      handles_customer_data: Boolean(request.customer_data),
    },
    flags: [],
  }),
  [POLICY]: ({ facts }) => {
    const d = decideFromFacts(facts, []);
    return {
      checks: [{ clause: d.clause, question: 'deciding check', result: d.decision === 'approve' ? 'pass' : 'fail', note: d.note }],
      outcome: d.decision,
      deciding_clause: d.clause,
      explanation: d.note,
    };
  },
  [DECISION]: ({ facts, precedents }) => {
    const inForce = precedents.filter((p) => p.status === 'in force').map((p) => p.id);
    const d = decideFromFacts(facts, inForce);
    return {
      decision: d.decision,
      follows_precedent: d.precedent,
      basis: [d.precedent ? { kind: 'precedent', id: d.precedent, why: d.note } : { kind: 'clause', id: d.clause, why: d.note }],
      considered_but_not_applied: precedents.filter((p) => p.id !== d.precedent).map((p) => ({ id: p.id, why_not: p.status === 'in force' ? 'its conditions are not met' : p.status })),
      explanation: d.note,
    };
  },
});
