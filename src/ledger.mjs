// The ledger: the structured side of the desk. Budgets, approved requests and the precedent register.
// This in-memory version is used on a laptop; the Postgres version (Meko's database) has the same methods.

const WINDOW_DAYS = 6; // policy clause 6.1: the day of the request and the six days before it

export class MemoryLedger {
  constructor(company) {
    this.company = company;
    this.left = Object.fromEntries(Object.entries(company.cost_centres).map(([k, v]) => [k, v.budget]));
    this.decisions = []; // {id, day, team, vendor, amount, decision}
    this.precedents = new Map(); // id -> {id, title, rule, reason, by, request, day, replaces, replaced_by, memory_id}
  }

  vendor(name) {
    const v = this.company.vendors[name];
    return { name, on_approved_list: Boolean(v?.approved), framework_agreement: Boolean(v?.framework) };
  }

  budgetLeft(team) {
    return this.left[team];
  }

  /** Earlier approved requests from the same team to the same vendor inside the 7-day window. */
  approvedInWindow({ team, vendor, day }) {
    return this.decisions.filter(
      (d) => d.decision === 'approve' && d.team === team && d.vendor === vendor && day - d.day >= 0 && day - d.day <= WINDOW_DAYS,
    );
  }

  /** The outcome on record for a request, or undefined when it is not decided yet. */
  decisionOn(requestId) {
    return this.decisions.find((d) => d.id === requestId)?.decision;
  }

  /** Record the outcome that stands for a request; an approval uses budget. Recording again replaces the earlier outcome. */
  record(request, decision) {
    const at = this.decisions.findIndex((d) => d.id === request.id);
    if (at >= 0) {
      const [was] = this.decisions.splice(at, 1);
      if (was.decision === 'approve') this.left[was.team] += was.amount;
    }
    this.decisions.push({ id: request.id, day: request.day, team: request.team, vendor: request.vendor, amount: request.amount, decision });
    if (decision === 'approve') this.left[request.team] -= request.amount;
  }

  addPrecedent(p) {
    if (p.replaces) this.precedents.get(p.replaces).replaced_by = p.id;
    this.precedents.set(p.id, { ...p, replaced_by: null });
  }

  /** Ids of the precedents that have not been replaced. */
  precedentsInForce() {
    return [...this.precedents.values()].filter((p) => !p.replaced_by).map((p) => p.id);
  }

  precedent(id) {
    return this.precedents.get(id);
  }

  /** The id the next precedent gets: one after the highest on record. */
  nextPrecedentId() {
    const highest = Math.max(0, ...[...this.precedents.keys()].map((id) => Number(id.slice(2))));
    return `P-${String(highest + 1).padStart(3, '0')}`;
  }
}
