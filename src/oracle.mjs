// Reference decisions for the invented data set: the answer key the agents are scored against.
// It applies data/policy.md in its stated order, and the precedents in force, in plain code.
// The agents never see this file; they read the policy and the precedents from Meko.

const WINDOW_DAYS = 6; // clause 6.1: the day of the request and the six days before it

const quotesNeeded = (counted) => (counted <= 1000 ? 0 : counted <= 10000 ? 1 : 2);

/**
 * Decide every request in the order it arrives.
 * For each request it returns:
 *  - policy: the outcome by the policy alone, given what was really approved before it
 *  - agents: the outcome with the precedents in force that day
 *  - final:  the outcome that stands (the person's decision when the request is overruled)
 * @param {object} company     data/company.json
 * @param {object[]} requests  data/requests.json `requests`
 * @param {object[]} overrules data/overrules.json `overrules`
 * @returns {Map<string, {policy, agents, final, counted, overruled}>}
 */
export function decideAll(company, requests, overrules) {
  const left = Object.fromEntries(Object.entries(company.cost_centres).map(([k, v]) => [k, v.budget]));
  const approved = []; // {day, team, vendor, amount}
  const inForce = new Map(); // precedent id -> precedent
  const none = new Map();
  const byRequest = new Map(overrules.map((o) => [o.request, o]));
  const out = new Map();

  for (const r of requests) {
    const counted =
      r.amount +
      approved
        .filter((a) => a.team === r.team && a.vendor === r.vendor && r.day - a.day >= 0 && r.day - a.day <= WINDOW_DAYS)
        .reduce((s, a) => s + a.amount, 0);
    const state = { company, left: left[r.team], counted };
    const policy = decideOne(r, { ...state, inForce: none });
    const agents = decideOne(r, { ...state, inForce });
    let final = agents;
    const o = byRequest.get(r.id);
    if (o) {
      final = { decision: o.decision, clause: null, precedent: o.precedent.id, note: `Overruled by the ${o.by}: ${o.reason}` };
      if (o.precedent.replaces) inForce.delete(o.precedent.replaces);
      inForce.set(o.precedent.id, o.precedent);
    }
    if (final.decision === 'approve') {
      left[r.team] -= r.amount;
      approved.push({ day: r.day, team: r.team, vendor: r.vendor, amount: r.amount });
    }
    out.set(r.id, { policy, agents, final, counted, overruled: Boolean(o) });
  }
  return out;
}

export function decideOne(r, { company, left, counted, inForce }) {
  const vendor = company.vendors[r.vendor];
  const has = (id) => inForce.has(id); // a Map or a Set of precedent ids
  const is = (decision, clause, note, precedent = null) => ({ decision, clause, precedent, note });

  if (!r.reason?.trim()) return is('reject', '5.1', 'No business reason given.');
  if (!vendor?.approved) return is('escalate', '3.2', 'The vendor is not on the approved list.');
  if (has('P-005') && r.category === 'gift cards') return is('reject', null, 'Gift cards are never bought through purchasing.', 'P-005');
  if (counted > 50000) return is('escalate', '2.4', `Counted amount ${counted} is above 50,000.`);
  if (r.category === 'software' && r.customer_data && !r.security_review) return is('reject', '8.1', 'Customer data software without a security review.');

  let budgetPrecedent = null;
  if (r.amount > left) {
    const shortfall = r.amount - left;
    if (has('P-003') && r.owner_confirmation && shortfall <= 0.05 * r.amount) budgetPrecedent = 'P-003';
    else return is('reject', '4.1', `Over the remaining budget by ${shortfall}.`);
  }

  const needed = Math.max(0, quotesNeeded(counted) - (r.urgent_form ? 1 : 0));
  if (r.quotes < needed) {
    if (has('P-002') && r.renewal && r.amount <= r.renewal.last_price) return is('approve', null, 'Renewal at the same or a lower price.', 'P-002');
    if (needed === 2 && r.quotes >= 1 && vendor.framework) {
      if (has('P-004') && counted <= 25000) return is('approve', null, 'Framework vendor, counted amount within 25,000.', 'P-004');
      if (has('P-001')) return is('approve', null, 'Framework vendor.', 'P-001');
    }
    return is('reject', counted <= 10000 ? '2.2' : '2.3', `${needed} quote(s) needed for a counted amount of ${counted}; ${r.quotes} attached.`);
  }
  const clause = budgetPrecedent ? null : counted <= 1000 ? '2.1' : counted <= 10000 ? '2.2' : '2.3';
  return is('approve', clause, 'All checks passed.', budgetPrecedent);
}
