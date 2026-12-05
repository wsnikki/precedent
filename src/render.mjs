// Reader pages and the audit report, built only from case files read back from Meko
// (the shape returned by readCase in casefile.mjs). Pure functions: case files in, text out.
// Every value from a case file goes through the `html` tag below, which escapes it.

// ---------------------------------------------------------------- safe HTML

class Safe {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}
const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ENTITY[ch]);
const put = (v) => (v instanceof Safe ? v.text : Array.isArray(v) ? v.map(put).join('') : v == null || v === false ? '' : esc(v));
/** Template tag: text between the placeholders is markup, every placeholder is escaped unless it is already markup. */
const html = (strings, ...values) => new Safe(strings.reduce((s, str, i) => s + put(values[i - 1]) + str));

// ---------------------------------------------------------------- words

const DONE = { approve: 'Approved', reject: 'Rejected', escalate: 'Sent to a person' };
const TO_DO = { approve: 'Approve', reject: 'Reject', escalate: 'Send to a person' };
const word = (d) => DONE[d] ?? (d == null ? 'Not recorded' : String(d));
const would = (d) => TO_DO[d] ?? (d == null ? 'Not recorded' : String(d));
const tone = (d) => (d in DONE ? d : '');
const money = (n) => (typeof n === 'number' ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : n == null ? '' : String(n));
const arr = (v) => (Array.isArray(v) ? v : []);
const human = (k) => String(k).replace(/_/g, ' ');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const andList = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const dayText = (d) => (d == null ? 'day not recorded' : `day ${d}`);
const stamp = (at) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(at ?? '') ? `${at.slice(0, 10)} ${at.slice(11, 19)} UTC` : at ?? '');
const firstSentences = (text, n) => String(text ?? '').trim().split(/(?<=[.!?])\s+(?=[A-Z"(])/).slice(0, n).join(' ');

const slug = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, '_');
/** File name (without folder) of a request's case page. */
export const caseFileName = (requestId) => `${slug(requestId)}.html`;

// ---------------------------------------------------------------- reading the case files

/** One case file, with the parts the pages need looked up once. Missing parts become null or empty. */
function view(c) {
  const steps = arr(c.steps).filter((s) => s && typeof s === 'object');
  const sheet = (name) => steps.find((s) => s.step === name)?.sheet ?? null;
  const o = c.outcome ?? sheet('outcome') ?? {};
  const d = sheet('decision') ?? {};
  const review = sheet('review') ?? o.review ?? null;
  const req = c.request ?? {};
  const agents = o.desk_decision ?? d.decision ?? null;
  // In an outcome, follows_precedent names the precedent the review set. What the agents followed is on the decision sheet,
  // so the outcome is only asked when no decision sheet was stored.
  const named = (sheet('decision') ? d.follows_precedent : o.follows_precedent) ?? null;
  return {
    id: String(c.request_id),
    file: c,
    req,
    steps,
    o,
    d,
    review,
    intake: sheet('intake') ?? {},
    policy: sheet('policy') ?? {},
    day: o.day ?? req.day ?? null,
    agents,
    final: o.final ?? review?.decision ?? agents,
    policyAlone: o.policy_outcome ?? sheet('policy')?.outcome ?? d.policy_outcome ?? null,
    overruled: o.overruled ?? Boolean(review && review.decision !== agents),
    sets: review?.precedent?.id ? review.precedent : null,
    followed: named && named !== review?.precedent?.id ? named : null,
    shown: arr(d.precedents_shown).filter((p) => p?.id),
    notApplied: arr(d.considered_but_not_applied).filter((p) => p?.id),
    order: 0,
  };
}

/** All case files together: the cases in the order given, and every precedent found in their review steps. */
function book(allCases) {
  const input = arr(allCases);
  const cases = input.filter((c) => c && typeof c === 'object' && c.request_id != null).map(view);
  cases.forEach((v, i) => (v.order = i));
  const precedents = new Map();
  for (const v of cases) {
    const p = v.sets;
    if (!p || precedents.has(p.id)) continue;
    precedents.set(p.id, {
      id: p.id,
      title: p.title ?? '',
      rule: p.rule ?? '',
      replaces: p.replaces ?? null,
      day: p.day ?? v.day,
      by: v.review.by ?? 'a person',
      reason: v.review.reason ?? '',
      request_id: v.id,
      order: v.order,
      memory_id: p.memory_id ?? null,
      replaced_by: null,
      followed_by: [],
      not_applied: [],
    });
  }
  for (const p of precedents.values()) {
    const old = p.replaces ? precedents.get(p.replaces) : null;
    if (old && !old.replaced_by) old.replaced_by = p;
  }
  for (const v of cases) {
    if (v.followed) precedents.get(v.followed)?.followed_by.push(v);
    for (const n of v.notApplied) precedents.get(n.id)?.not_applied.push({ v, why: n.why_not ?? '' });
  }
  return { cases, byId: new Map(cases.map((v) => [v.id, v])), precedents, skipped: input.length - cases.length };
}

function totals(b) {
  const count = (f) => b.cases.filter(f).length;
  return {
    requests: b.cases.length,
    approved: count((v) => v.final === 'approve'),
    rejected: count((v) => v.final === 'reject'),
    escalated: count((v) => v.final === 'escalate'),
    by_precedent: count((v) => v.followed && !v.overruled),
    overruled: count((v) => v.overruled),
  };
}

const TOTAL_LABELS = [
  ['requests', 'Requests'],
  ['approved', 'Approved'],
  ['rejected', 'Rejected'],
  ['escalated', 'Sent to a person'],
  ['by_precedent', 'Decided by precedent'],
  ['overruled', 'Overruled by a person'],
];

/** The request in one sentence, from the request as it was handed in. */
function asked(v) {
  const r = v.req;
  if (!r.item) return v.o.summary ?? v.intake.summary ?? `Request ${v.id}.`;
  return `${r.team ? `Team ${r.team}` : 'A team'} asked to buy "${r.item}"${r.vendor ? ` from ${r.vendor}` : ''}${r.amount != null ? ` for USD ${money(r.amount)}` : ''}.`;
}

/** What else was on the form, as short phrases. */
function onTheForm(v) {
  const r = v.req;
  return [
    r.reason?.trim() ? `Reason given: "${r.reason.trim()}"` : 'No business reason given',
    r.quotes != null && `Written quotes attached: ${r.quotes}`,
    r.renewal && `Renewal; last period's price was USD ${money(r.renewal.last_price)}`,
    r.customer_data != null && `Handles customer data: ${r.customer_data ? 'yes' : 'no'}`,
    r.security_review && 'Security review attached',
    r.urgent_form && 'Signed urgency form attached',
    r.owner_confirmation && "Cost centre owner's written confirmation attached",
  ].filter(Boolean);
}

const shortAsk = (v) => v.req.item ?? v.o.summary ?? v.intake.summary ?? '';
const personNote = (v) => (v.review ? `${v.overruled ? 'Overruled' : 'Confirmed'} by the ${v.review.by ?? 'person'}` : '');
/** What the agents decided and on what ground, as plain text. */
const agentsDecided = (v) =>
  `${word(v.agents)}${v.followed ? `, following precedent ${v.followed}` : v.policy.deciding_clause ? `, under policy clause ${v.policy.deciding_clause}` : ''}`;

/** Why the request ended as it did, in one or two short sentences built from the stored fields. */
function why(v, b) {
  if (v.review) {
    const by = v.review.by ?? 'person';
    return v.overruled ? `The ${by} decided this and overruled the agents.` : `The ${by} reviewed the agents' decision and confirmed it.`;
  }
  if (!v.policyAlone && !v.d.decision) return 'No reason is stored for this outcome.';
  const clause = v.policy.deciding_clause ? ` (clause ${v.policy.deciding_clause})` : '';
  if (v.followed) {
    const title = b.precedents.get(v.followed)?.title;
    const applies = `Precedent ${v.followed} applies${title ? ` ("${title}")` : ''}.`;
    return v.policyAlone && v.policyAlone !== v.final ? `${applies} By the policy alone the answer would have been: ${would(v.policyAlone)}${clause}.` : applies;
  }
  const ids = [...new Set(v.notApplied.map((n) => n.id))];
  const precedent = ids.length
    ? ` ${ids.length > 1 ? 'Precedents' : 'Precedent'} ${andList(ids)} ${ids.length > 1 ? 'were' : 'was'} considered and did not apply.`
    : v.shown.length
      ? ''
      : ' No precedent was found for it.';
  if (v.policyAlone && v.agents && v.policyAlone !== v.agents) {
    return `The decision agent decided this without naming a precedent. By the policy alone the answer would have been: ${would(v.policyAlone)}${clause}.${precedent}`;
  }
  const policy = { approve: 'The policy allows it', reject: 'The policy does not allow it', escalate: 'The policy says a person must decide' }[v.final] ?? 'The policy decided it';
  return `${policy}${clause}.${precedent}`;
}

/** Status of a precedent today, in words. */
function statusNow(p) {
  return p.replaced_by ? `Replaced by ${p.replaced_by.id} (${dayText(p.replaced_by.day)}, on ${p.replaced_by.request_id})` : 'In force';
}

/** Status of a precedent as seen from one case: what the agent was told, and what happened to it since. */
function statusFor(id, v, b) {
  const told = v.shown.find((s) => s.id === id)?.status ?? '';
  const toldReplaced = told.match(/^replaced by (\S+)/i);
  if (toldReplaced) return `Replaced by ${toldReplaced[1]} when this was decided`;
  const next = b.precedents.get(id)?.replaced_by;
  if (!next) return told ? cap(told) : b.precedents.has(id) ? 'In force' : 'Status not recorded';
  if (next.order < v.order) return `Replaced by ${next.id} (${dayText(next.day)}, on ${next.request_id})`;
  if (next.order === v.order) return `In force when the agents decided. Replaced by ${next.id} in the review of this request`;
  return `In force when this was decided. Replaced later by ${next.id} (${dayText(next.day)}, on ${next.request_id})`;
}

// ---------------------------------------------------------------- page shell

const CSS = `
:root { --ink:#1c1f23; --muted:#5b6370; --line:#d9dde3; --soft:#f5f6f8; --link:#1a4f9c; --ok:#1b6e3c; --no:#a3271f; --ask:#8a5300; --person:#1f4e8c; }
* { box-sizing:border-box; }
body { margin:0; font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--ink); background:#fff; }
a { color:var(--link); }
.top { display:flex; flex-wrap:wrap; gap:.3rem 1rem; align-items:baseline; padding:.7rem 1.5rem; border-bottom:1px solid var(--line); }
.brand { font-weight:700; color:var(--ink); text-decoration:none; }
.top nav { margin-left:auto; display:flex; gap:1.2rem; }
.top nav a[aria-current] { color:var(--ink); font-weight:600; text-decoration:none; }
main { max-width:60rem; margin:0 auto; padding:1.2rem 1.5rem 2rem; }
h1 { font-size:1.45rem; line-height:1.3; margin:.2rem 0 .4rem; }
h2 { font-size:1.15rem; margin:2.2rem 0 .7rem; padding-top:1rem; border-top:1px solid var(--line); }
h3 { font-size:1rem; margin:0 0 .3rem; }
h4 { font-size:.85rem; color:var(--muted); margin:1rem 0 .25rem; }
p { margin:.3rem 0 .6rem; }
ul, ol { margin:.3rem 0 .6rem; padding-left:1.3rem; }
.label { font-size:.8rem; color:var(--muted); margin:0; }
.muted { color:var(--muted); }
.small { font-size:.875rem; }
.outcome { display:block; font-size:2rem; font-weight:700; line-height:1.2; margin-top:.1rem; }
.approve { color:var(--ok); }
.reject { color:var(--no); }
.escalate { color:var(--ask); }
.lead { font-weight:600; }
.summary { margin-top:1rem; }
.box { border:1px solid var(--line); border-left:4px solid var(--ink); border-radius:4px; padding:.7rem 1rem; margin:.9rem 0; background:var(--soft); }
.box.person { border-left-color:var(--person); }
.box p:last-child { margin-bottom:0; }
.scroll { overflow-x:auto; }
table { border-collapse:collapse; width:100%; font-size:.92rem; }
th, td { text-align:left; vertical-align:top; padding:.4rem .6rem; border-bottom:1px solid var(--line); }
th { font-weight:600; color:var(--muted); font-size:.82rem; }
.num { text-align:right; white-space:nowrap; }
.nowrap { white-space:nowrap; }
.w30 { width:30%; }
.w20 { width:20%; }
td ul { margin:0; }
.facts th { width:14rem; }
.fail { color:var(--no); font-weight:600; }
.trail { list-style:none; margin:0 0 0 .8rem; padding:0; border-left:2px solid var(--line); }
.step { position:relative; padding:0 0 1.3rem 1.6rem; }
.step:last-child { padding-bottom:.2rem; }
.step .n { position:absolute; left:-.85rem; top:0; width:1.6rem; height:1.6rem; border-radius:50%; background:#fff; border:2px solid var(--ink); font-size:.8rem; font-weight:700; text-align:center; line-height:1.35rem; }
.tag { display:inline-block; font-size:.72rem; font-weight:600; border:1px solid var(--line); border-radius:3px; padding:0 .4rem; margin-left:.4rem; color:var(--muted); vertical-align:middle; }
.step.person .tag { background:var(--person); border-color:var(--person); color:#fff; }
.step.person .n { border-color:var(--person); color:var(--person); }
.when { font-weight:400; font-size:.8rem; color:var(--muted); margin-left:.5rem; }
details { margin-top:.4rem; }
summary { cursor:pointer; color:var(--link); font-size:.9rem; }
.inside { border:1px solid var(--line); border-radius:4px; padding:.1rem 1rem 1rem; margin-top:.4rem; }
.ids td, .mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:.8rem; word-break:break-all; }
.ids th { white-space:nowrap; }
.counts { display:grid; grid-template-columns:repeat(6,1fr); gap:.6rem; margin:1rem 0 1.4rem; padding:0; list-style:none; }
.counts li { border:1px solid var(--line); border-radius:4px; padding:.5rem .7rem; font-size:.85rem; color:var(--muted); }
.counts b { display:block; font-size:1.5rem; line-height:1.2; color:var(--ink); }
.precedent { border-top:1px solid var(--line); padding-top:1rem; margin-top:1.4rem; }
footer { max-width:60rem; margin:0 auto; padding:0 1.5rem 2rem; font-size:.8rem; color:var(--muted); }
footer p { margin:0; padding-top:1rem; border-top:1px solid var(--line); }
@media (max-width:700px) { .counts { grid-template-columns:repeat(2,1fr); } .facts th { width:auto; } }
@media print {
  .top nav, .pager { display:none; }
  a { color:inherit; text-decoration:none; }
  .box { background:none; }
  details::details-content { content-visibility:visible; display:block; }
  .step, tr, .box { break-inside:avoid; }
}
`;

const NAV = [
  ['index.html', 'Desk log'],
  ['precedents.html', 'Precedents'],
  ['audit.html', 'Audit report'],
];

function page({ title, root = '', current = '', body }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${new Safe(CSS)}</style>
</head>
<body>
<header class="top">
<a class="brand" href="${root}index.html">Precedent</a>
<span class="muted small">an approval desk for purchase requests</span>
<nav>${NAV.map(([href, text]) => (href === current ? html`<a href="${root}${href}" aria-current="page">${text}</a>` : html`<a href="${root}${href}">${text}</a>`))}</nav>
</header>
<main>
${body}
</main>
<footer><p>The company, the people, the vendors and every request shown here are invented for a demonstration. Each page is built only from the case files read back from Meko.</p></footer>
<script>addEventListener('beforeprint', () => document.querySelectorAll('details').forEach((d) => (d.open = true)));</script>
</body>
</html>
`.text;
}

const caseLink = (id, b, root) => (b.byId.has(String(id)) ? html`<a href="${root}case/${encodeURIComponent(caseFileName(id))}">${id}</a>` : html`${id}`);
const precedentLink = (id, b, root) => (b.precedents.has(id) ? html`<a href="${root}precedents.html#${slug(id)}">${id}</a>` : html`${id}`);
const outcomeWord = (d) => html`<b class="${tone(d)}">${word(d)}</b>`;
const skippedNote = (b) =>
  b.skipped > 0 &&
  html`<p class="muted small">${plural(b.skipped, 'entry', 'entries')} in the case files had no stored outcome and ${b.skipped === 1 ? 'is' : 'are'} not shown.</p>`;

// ---------------------------------------------------------------- work sheets as tables

/** Any stored value as readable text: yes/no, numbers with separators, lists, "name: value" pairs. Never raw JSON. */
function show(v) {
  if (v == null || v === '') return html`<span class="muted">not stated</span>`;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number') return money(v);
  if (Array.isArray(v)) return v.length ? html`<ul>${v.map((x) => html`<li>${show(x)}</li>`)}</ul>` : 'none';
  if (typeof v === 'object') return pairs(v);
  return String(v);
}
const flat = (v) => (v == null || v === '' ? 'not stated' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' ? money(v) : Array.isArray(v) ? v.map(flat).join(', ') || 'none' : typeof v === 'object' ? `(${pairs(v)})` : String(v));
const pairs = (o) => Object.entries(o).map(([k, v]) => `${human(k)}: ${flat(v)}`).join('; ');

const FIELD = {
  day: 'Day',
  team: 'Team',
  item: 'Item',
  category_on_form: 'Category on the form',
  amount: 'Amount (USD)',
  vendor: 'Vendor',
  business_reason: 'Business reason',
  quotes_attached: 'Written quotes attached',
  attachments: 'Attachments',
  renewal: 'Renewal',
  customer_data_on_form: 'Customer data, as the form says',
  earlier_approved_in_window: 'Earlier approved requests, same team and vendor, in the 7-day window',
  counted_amount: 'Counted amount',
  budget_left: 'Budget left',
  budget_shortfall: 'Budget shortfall',
  summary: 'Summary',
  nature: 'What is being bought',
  flags: 'Points for a reviewer',
  outcome: 'Outcome by the policy alone',
  deciding_clause: 'Deciding clause',
  explanation: 'Explanation',
  passages_used: 'Policy passages read',
  decision: 'Decision',
  follows_precedent: 'Precedent followed',
  policy_outcome: 'By the policy alone',
  precedents_shown: 'Precedents shown to the agent',
  earlier_decisions_shown: 'Earlier decisions looked at',
  context: 'Where the context came from',
  searches: 'Searches made in Meko',
  note: 'Note left in memory for later requests',
  model_usage_by_step: 'Model use by step',
  final: 'Final outcome',
  desk_decision: "The agents' decision",
  overruled: 'Overruled by a person',
  model_usage: 'Model use',
};
const AS_WORD = { decision: word, final: word, desk_decision: word, outcome: would, policy_outcome: would, follows_precedent: (v) => v ?? 'none' };

function factTable(sheet, { skip = [], hideEmpty = false, labels = {} } = {}) {
  const rows = Object.entries(sheet ?? {}).filter(([k, v]) => !skip.includes(k) && !(hideEmpty && v == null));
  if (!rows.length) return html`<p class="muted">No work sheet was stored for this step.</p>`;
  return html`<table class="facts">${rows.map(
    ([k, v]) => html`<tr><th scope="row">${labels[k] ?? FIELD[k] ?? cap(human(k))}</th><td>${AS_WORD[k] ? AS_WORD[k](v) : show(v)}</td></tr>`,
  )}</table>`;
}

function checksTable(checks) {
  if (!arr(checks).length) return html`<p class="muted">No checks were recorded.</p>`;
  return html`<div class="scroll"><table>
<tr><th>Clause</th><th>Question</th><th>Result</th><th>Note</th></tr>
${arr(checks).map((c) => html`<tr><td>${c?.clause}</td><td>${c?.question}</td><td class="nowrap ${c?.result === 'fail' ? 'fail' : c?.result === 'pass' ? '' : 'muted'}">${c?.result}</td><td>${c?.note}</td></tr>`)}
</table></div>`;
}

function sheetHtml(s, b, root) {
  const sheet = s.sheet ?? {};
  if (s.step === 'policy') {
    return html`<h4>Policy checks, in the policy's order</h4>${checksTable(sheet.checks)}<h4>Result</h4>${factTable(sheet, { skip: ['request_id', 'checks'] })}`;
  }
  if (s.step === 'decision') {
    const basis = arr(sheet.basis).filter(Boolean);
    const not = arr(sheet.considered_but_not_applied).filter(Boolean);
    return html`<h4>Basis of the decision</h4>
${basis.length ? html`<ul>${basis.map((x) => html`<li><b>${cap(x.kind ?? 'ground')} ${x.id}:</b> ${x.why}</li>`)}</ul>` : html`<p class="muted">None stated.</p>`}
<h4>Considered but not applied</h4>
${not.length ? html`<ul>${not.map((x) => html`<li><b>${x.id}:</b> ${x.why_not}</li>`)}</ul>` : html`<p class="muted">Nothing.</p>`}
<h4>Rest of the sheet</h4>
${factTable(sheet, { skip: ['request_id', 'basis', 'considered_but_not_applied'], hideEmpty: true })}`;
  }
  if (s.step === 'review') {
    const p = sheet.precedent ?? {};
    return html`<table class="facts">
<tr><th scope="row">Reviewed by</th><td>${sheet.by}</td></tr>
<tr><th scope="row">Decision</th><td>${word(sheet.decision)}</td></tr>
<tr><th scope="row">Reason given</th><td>${sheet.reason}</td></tr>
${p.id && html`<tr><th scope="row">Precedent set</th><td>${precedentLink(p.id, b, root)}: ${p.title}</td></tr>
<tr><th scope="row">Rule</th><td>${p.rule}</td></tr>
<tr><th scope="row">Replaces</th><td>${p.replaces ? precedentLink(p.replaces, b, root) : 'nothing'}</td></tr>
<tr><th scope="row">In force from</th><td>${dayText(p.day)}</td></tr>`}
</table>`;
  }
  if (s.step === 'outcome') {
    return factTable(sheet, { skip: ['request_id', 'review', 'steps', 'case_id', 'summary'], labels: { follows_precedent: 'Precedent followed or set' } });
  }
  return factTable(sheet, { skip: ['request_id'] });
}

// ---------------------------------------------------------------- case page

const KIND = { agent: 'Agent', person: 'Person', desk: 'Record' };

/** What a step concluded, in one or two sentences. */
function conclusion(s, v, b, root, explainedAbove) {
  const sheet = s.sheet ?? {};
  if (s.step === 'intake') return html`<p class="lead">Read the request and looked up the facts.</p><p>${sheet.summary}</p>`;
  if (s.step === 'policy') {
    return html`<p class="lead">By the policy alone: ${would(sheet.outcome)}${sheet.deciding_clause ? `, under clause ${sheet.deciding_clause}` : ''}.</p><p>${firstSentences(sheet.explanation, 2)}</p>`;
  }
  if (s.step === 'decision') {
    const grounds = arr(sheet.basis).filter((x) => x?.id).map((x) => `${x.kind ?? 'ground'} ${x.id}`);
    return html`<p class="lead">Decided: ${word(sheet.decision)}${sheet.follows_precedent ? html`, following precedent ${precedentLink(sheet.follows_precedent, b, root)}` : ', by the policy'}.</p>
${explainedAbove ? html`<p>${grounds.length ? `Grounds: ${grounds.join('; ')}. ` : ''}Its explanation is at the top of this page.</p>` : html`<p>${sheet.explanation}</p>`}`;
  }
  if (s.step === 'review') {
    const p = sheet.precedent;
    return html`<p class="lead">${v.overruled ? html`Overruled the agents: ${word(sheet.decision)}.` : html`Confirmed the agents' decision: ${word(sheet.decision)}.`}</p>
<p>Reason given: ${sheet.reason}</p>
${p?.id && html`<p>Recorded as precedent ${precedentLink(p.id, b, root)}: ${p.title}.${p.replaces ? html` It replaces ${precedentLink(p.replaces, b, root)}.` : ''}</p>`}
${sheet.entered_from && html`<p class="muted">The person's decision was entered from ${sheet.entered_from}.</p>`}`;
  }
  if (s.step === 'outcome') return html`<p class="lead">Recorded the final outcome: ${word(sheet.final)}.</p>`;
  return html`<p>${s.turn?.output}</p>`;
}

function stepHtml(s, n, v, b, root, explainedAbove) {
  const t = s.turn;
  return html`<li class="step ${s.kind in KIND ? s.kind : ''}">
<span class="n">${n}</span>
<h3>${s.who ?? cap(human(s.step ?? 'step'))}${KIND[s.kind] && html`<span class="tag">${KIND[s.kind]}</span>`}${t?.at && html`<span class="when">stored ${stamp(t.at)}</span>`}</h3>
${conclusion(s, v, b, root, explainedAbove)}
<details>
<summary>Details: what it was given, what it wrote, reasoning, plan and work sheet</summary>
<div class="inside">
${t
    ? html`<h4>Was given</h4><p>${t.input}</p>
<h4>Wrote</h4><p>${t.output}</p>
<h4>Reasoning</h4><p>${t.reasoning ?? 'None stored.'}</p>
<h4>Plan</h4>${arr(t.plan).length ? html`<ol>${arr(t.plan).map((x) => html`<li>${x}</li>`)}</ol>` : html`<p class="muted">None stored.</p>`}`
    : html`<p class="muted">No stored turn was found for this step.</p>`}
<h4>Work sheet handed over</h4>
${sheetHtml(s, b, root)}
</div>
</details>
</li>`;
}

function overruleBox(v, b, root) {
  const r = v.review;
  const by = r.by ?? 'person';
  const p = v.sets;
  const reg = p && b.precedents.get(p.id);
  const followers = reg?.request_id === v.id ? reg.followed_by : [];
  return html`<section class="box person">
<h3>${v.overruled ? 'A person overruled the agents' : "A person reviewed the agents' decision and confirmed it"}</h3>
<p>The agents decided: ${outcomeWord(v.agents)}${v.followed ? html`, following precedent ${precedentLink(v.followed, b, root)}` : v.policy.deciding_clause ? `, under policy clause ${v.policy.deciding_clause}` : ''}. The ${by} decided: ${outcomeWord(r.decision)}.</p>
<p>Reason given by the ${by}: ${r.reason}</p>
${p && html`<p>This reason became precedent ${precedentLink(p.id, b, root)}: ${p.title}.${p.replaces ? html` It replaces ${precedentLink(p.replaces, b, root)}.` : ''}${
    followers.length ? html` Followed since by ${followers.map((f, i) => html`${i ? ', ' : ''}${caseLink(f.id, b, root)}`)}.` : ''
  }${reg?.replaced_by ? html` Later replaced by ${precedentLink(reg.replaced_by.id, b, root)}.` : ''}</p>`}
</section>`;
}

function precedentBox(v, b, root) {
  const p = b.precedents.get(v.followed);
  if (!p) {
    return html`<section class="box"><h3>Decided by precedent ${v.followed}</h3><p>The case where this precedent was set is not among these case files.</p><p class="small muted">Status: ${statusFor(v.followed, v, b)}.</p></section>`;
  }
  return html`<section class="box">
<h3>Decided by precedent ${precedentLink(p.id, b, root)}: ${p.title}</h3>
<p><b>Rule:</b> ${p.rule}</p>
<p>Set by the ${p.by} on ${dayText(p.day)}, when reviewing ${caseLink(p.request_id, b, root)}.</p>
<p class="small muted">Status: ${statusFor(p.id, v, b)}.</p>
</section>`;
}

function consideredHtml(v, b, root) {
  const ids = [...new Set([...v.shown.map((s) => s.id), ...v.notApplied.map((n) => n.id), ...(v.followed ? [v.followed] : [])])];
  if (!ids.length) return html`<p>The decision agent found no precedent for this request.</p>`;
  return html`<div class="scroll"><table>
<tr><th class="w30">Precedent</th><th class="w20">Status</th><th>Result</th><th>Reason it was not applied</th></tr>
${ids.map((id) => {
    const p = b.precedents.get(id);
    const not = v.notApplied.find((n) => n.id === id);
    return html`<tr>
<td><b>${precedentLink(id, b, root)}</b>${p ? html`<br>${p.title}<br><span class="muted small">Set on ${caseLink(p.request_id, b, root)}, ${dayText(p.day)}</span>` : ''}</td>
<td>${statusFor(id, v, b)}</td>
<td class="nowrap">${id === v.followed ? html`<b>Followed</b>` : 'Not applied'}</td>
<td>${id === v.followed ? '' : not?.why_not ?? html`<span class="muted">No reason was recorded.</span>`}</td>
</tr>`;
  })}
</table></div>`;
}

function storedHtml(v) {
  const c = v.file;
  const hashes = v.o.steps ?? {};
  const rows = v.steps.flatMap((s) =>
    [
      ['conversation', s.thread_id],
      ['message', s.turn?.message_id],
      ['hand-over memory', s.handover_memory_id],
      ['sheet fingerprint', hashes[s.step]?.sheet],
      ['precedent memory', s.step === 'review' ? s.sheet?.precedent?.memory_id : null],
    ]
      .filter(([, id]) => id)
      .map(([what, id]) => html`<tr><th scope="row">${s.who ?? s.step}: ${what}</th><td>${id}</td></tr>`),
  );
  return html`<p class="small">This page is built from what is stored in Meko, and nothing else. These ids find each part there.</p>
<div class="scroll"><table class="ids">
<tr><th scope="row">Datapack</th><td>${c.datapack_id ?? 'not recorded'}</td></tr>
<tr><th scope="row">Case conversation</th><td>${c.case_id ?? v.o.case_id ?? 'not recorded'}</td></tr>
${rows}
</table></div>`;
}

export function renderCasePage(caseFile, allCases) {
  const b = book(allCases);
  const v = b.cases.find((x) => x.file === caseFile) ?? b.byId.get(String(caseFile?.request_id)) ?? Object.assign(view(caseFile ?? {}), { order: b.cases.length });
  const root = '../';
  const prev = b.cases[v.order - 1];
  const next = b.cases[v.order + 1];
  const explainedAbove = !v.review && Boolean(v.d.explanation);
  const body = html`<p class="label">Request ${v.id} · ${cap(dayText(v.day))}</p>
<h1>${asked(v)}</h1>
<p class="small muted">${onTheForm(v).join(' · ')}</p>
<div class="summary">
<p class="label">Outcome</p>
<span class="outcome ${tone(v.final)}">${word(v.final)}</span>
<p class="lead">${why(v, b)}</p>
${explainedAbove && html`<p><span class="muted">The decision agent's explanation:</span> ${v.d.explanation}</p>`}
</div>
${v.review && overruleBox(v, b, root)}
${v.followed && !v.review && precedentBox(v, b, root)}
<h2>How the decision was reached</h2>
<ol class="trail">
${v.steps.map((s, i) => stepHtml(s, i + 1, v, b, root, explainedAbove))}
</ol>
<h2>Precedents considered</h2>
${consideredHtml(v, b, root)}
<h2>Where this is stored</h2>
${storedHtml(v)}
<p class="pager small">${prev && html`Previous: ${caseLink(prev.id, b, root)}`}${prev && next && ' · '}${next && html`Next: ${caseLink(next.id, b, root)}`}</p>`;
  return page({ title: `${v.id}: ${word(v.final)}`, root, body });
}

// ---------------------------------------------------------------- index page

export function renderIndexPage(allCases) {
  const b = book(allCases);
  const t = totals(b);
  const body = html`<h1>Desk log</h1>
<p>One row for each purchase request, in the order the desk handled it. Open a request to read how it was decided.</p>
<ul class="counts">${TOTAL_LABELS.map(([k, label]) => html`<li><b>${t[k]}</b>${label}</li>`)}</ul>
<div class="scroll"><table>
<tr><th>Day</th><th>Request</th><th class="w30">What was asked</th><th class="num">Amount (USD)</th><th>Policy alone</th><th>Final outcome</th><th>Precedent followed</th><th>Person</th></tr>
${b.cases.map(
    (v) => html`<tr>
<td>${v.day}</td>
<td class="nowrap">${caseLink(v.id, b, '')}</td>
<td>${shortAsk(v)}${(v.req.team || v.req.vendor) && html`<br><span class="muted small">${[v.req.team, v.req.vendor].filter(Boolean).join(' · ')}</span>`}</td>
<td class="num">${money(v.req.amount)}</td>
<td>${would(v.policyAlone)}</td>
<td class="nowrap">${outcomeWord(v.final)}</td>
<td>${v.followed ? precedentLink(v.followed, b, '') : html`<span class="muted">none</span>`}</td>
<td>${v.review && html`<b>${v.overruled ? 'Overruled' : 'Confirmed'}</b><br><span class="small">by the ${v.review.by ?? 'person'}${v.sets && html`<br>set ${precedentLink(v.sets.id, b, '')}`}</span>`}</td>
</tr>`,
  )}
</table></div>
${skippedNote(b)}`;
  return page({ title: 'Desk log', current: 'index.html', body });
}

// ---------------------------------------------------------------- precedents page

export function renderPrecedentsPage(allCases) {
  const b = book(allCases);
  const list = [...b.precedents.values()];
  const body = html`<h1>Precedents</h1>
<p>A precedent is the reason a person gave when reviewing a decision of the agents. Later requests of the same kind must follow it. A replaced precedent stays on record.</p>
${!list.length && html`<p>No precedent has been set in these case files.</p>`}
${list.map(
    (p) => html`<section class="precedent" id="${slug(p.id)}">
<h3>${p.id}: ${p.title}</h3>
<p><b>Status:</b> ${p.replaced_by ? html`Replaced by <a href="#${slug(p.replaced_by.id)}">${p.replaced_by.id}</a> (${dayText(p.replaced_by.day)}, on ${caseLink(p.replaced_by.request_id, b, '')})` : 'In force'}${
      p.replaces ? html`. It replaces ${precedentLink(p.replaces, b, '')}` : ''
    }.</p>
<p><b>Rule:</b> ${p.rule}</p>
<p>Set by the ${p.by} on ${dayText(p.day)}, when reviewing ${caseLink(p.request_id, b, '')}. Reason given: ${p.reason}</p>
<p><b>Later requests that followed it:</b> ${p.followed_by.length ? '' : 'none yet.'}</p>
${p.followed_by.length > 0 && html`<ul>${p.followed_by.map((f) => html`<li>${caseLink(f.id, b, '')}, ${dayText(f.day)}: ${shortAsk(f)}. ${followerNote(f)}</li>`)}</ul>`}
${p.not_applied.length > 0 && html`<p><b>Considered but not applied in:</b> ${p.not_applied.map((n, i) => html`${i ? ', ' : ''}${caseLink(n.v.id, b, '')}`)}. Each case page gives the reason.</p>`}
${p.memory_id && html`<p class="small muted">Stored in Meko as memory <span class="mono">${p.memory_id}</span></p>`}
</section>`,
  )}
${skippedNote(b)}`;
  return page({ title: 'Precedents', current: 'precedents.html', body });
}

const followerNote = (f) => (f.overruled ? `The agents followed it and decided: ${word(f.agents)}. The ${f.review?.by ?? 'person'} then overruled: ${word(f.final)}.` : `${word(f.final)}.`);

// ---------------------------------------------------------------- audit report

/** The audit report as plain data. The page and the Markdown are both written from this, so they cannot differ. */
function auditData(allCases) {
  const b = book(allCases);
  const days = b.cases.map((v) => v.day).filter((d) => typeof d === 'number');
  const stored = b.cases.flatMap((v) => v.steps.map((s) => s.turn?.at).filter(Boolean)).sort();
  const list = [...b.precedents.values()];
  return {
    b,
    period: days.length ? `day ${Math.min(...days)} to day ${Math.max(...days)}` : 'no days recorded',
    stored: stored.length ? `${stamp(stored[0])} to ${stamp(stored.at(-1))}` : null,
    datapacks: [...new Set(b.cases.map((v) => v.file.datapack_id).filter(Boolean))],
    totals: [
      ...TOTAL_LABELS.map(([k, label]) => [label, totals(b)[k]]),
      ['Precedents set', list.length],
      ['Precedents replaced', list.filter((p) => p.replaced_by).length],
    ],
    decisions: b.cases.map((v) => ({
      id: v.id,
      day: v.day ?? '',
      asked: [shortAsk(v), v.req.vendor].filter(Boolean).join(', '),
      amount: money(v.req.amount),
      policy: would(v.policyAlone),
      agents: word(v.agents),
      final: word(v.final),
      precedent: v.followed ?? 'none',
      person: personNote(v) || 'none',
    })),
    reviews: b.cases.filter((v) => v.review).map((v) => ({
      id: v.id,
      day: v.day,
      overruled: v.overruled,
      by: v.review.by ?? 'person',
      agents: agentsDecided(v),
      decision: word(v.review.decision),
      reason: v.review.reason ?? '',
      precedent: v.sets ? `${v.sets.id}: ${v.sets.title ?? ''}${v.sets.replaces ? ` (replaces ${v.sets.replaces})` : ''}` : 'none',
    })),
    precedents: list.map((p) => ({
      id: p.id,
      title: p.title,
      status: statusNow(p),
      rule: p.rule,
      set: `Set by the ${p.by} on ${dayText(p.day)}, when reviewing ${p.request_id}.`,
      reason: p.reason,
      memory_id: p.memory_id,
      under: p.followed_by.map((f) => `${f.id}, ${dayText(f.day)}: ${followerNote(f)}`),
    })),
    notApplied: b.cases.flatMap((v) =>
      v.notApplied.map((n) => ({ id: v.id, day: v.day ?? '', precedent: n.id, agents: word(v.agents), final: word(v.final), why: n.why_not ?? 'No reason was recorded.' })),
    ),
    where: b.cases.map((v) => {
      const o = v.steps.find((s) => s.step === 'outcome');
      return { id: v.id, case_id: v.file.case_id ?? '', message: o?.turn?.message_id ?? '', memory: o?.handover_memory_id ?? '' };
    }),
  };
}

const HOW_TO_CHECK = [
  'Every line of this report comes from the case files, which are read back from Meko. Nothing is typed in by hand.',
  "To check a decision, find its request in the table below. In the Meko datapack, open the conversation with that id. Its last message is the desk's outcome, with the reasoning.",
  'The outcome memory states the outcome in words and carries the fingerprint of the full outcome sheet, which Meko keeps as an artifact. This report reads that sheet.',
  "Each agent and the person who reviews keep their own conversation for a request. Those ids, and the memory for each hand-over sheet, are listed under 'Where this is stored' on the request's case page.",
  'A precedent is a memory that a person promoted to shared knowledge. Its memory id is listed with the precedent above.',
];

const DECISION_COLUMNS = ['Request', 'Day', 'What was asked', 'Amount (USD)', 'Policy alone', 'Agents decided', 'Final outcome', 'Precedent followed', 'Person'];
const decisionCells = (d) => [d.id, d.day, d.asked, d.amount, d.policy, d.agents, d.final, d.precedent, d.person];
const NOT_APPLIED_COLUMNS = ['Request', 'Day', 'Precedent', 'Agents decided', 'Final outcome', 'Reason it was not applied'];

export function renderAuditPage(allCases) {
  const a = auditData(allCases);
  const { b } = a;
  const body = html`<h1>Audit report</h1>
<p><b>Period covered:</b> ${a.period}.${a.stored && html`<br><b>Traces stored in Meko:</b> ${a.stored}.`}${a.datapacks.length > 0 && html`<br><b>Datapack:</b> <span class="mono">${a.datapacks.join(', ')}</span>`}</p>
<p class="small muted">Generated from the case files only. The same report as Markdown: <a href="audit-report.md">audit-report.md</a>.</p>
${skippedNote(b)}
<h2>Totals</h2>
<table class="facts">${a.totals.map(([label, n]) => html`<tr><th scope="row">${label}</th><td>${n}</td></tr>`)}</table>
<h2>Every decision</h2>
<div class="scroll"><table>
<tr>${DECISION_COLUMNS.map((c) => html`<th${c === 'Amount (USD)' ? new Safe(' class="num"') : ''}>${c}</th>`)}</tr>
${a.decisions.map(
    (d) => html`<tr><td class="nowrap">${caseLink(d.id, b, '')}</td><td>${d.day}</td><td>${d.asked}</td><td class="num">${d.amount}</td><td>${d.policy}</td><td>${d.agents}</td><td><b>${d.final}</b></td><td>${d.precedent === 'none' ? 'none' : precedentLink(d.precedent, b, '')}</td><td>${d.person}</td></tr>`,
  )}
</table></div>
<h2>Overrules and reviews by a person</h2>
${!a.reviews.length && html`<p>No decision was reviewed by a person in this period.</p>`}
${a.reviews.map(
    (r) => html`<h3>${caseLink(r.id, b, '')}, ${dayText(r.day)}: ${r.overruled ? 'overruled' : 'confirmed'}</h3>
<ul><li>The agents decided: ${r.agents}</li><li>The ${r.by} decided: ${r.decision}</li><li>Reason given: ${r.reason}</li><li>Precedent set: ${r.precedent}</li></ul>`,
  )}
<h2>Precedents</h2>
${!a.precedents.length && html`<p>No precedent was set in this period.</p>`}
${a.precedents.map(
    (p) => html`<h3>${precedentLink(p.id, b, '')}: ${p.title}</h3>
<ul><li>Status: ${p.status}</li><li>Rule: ${p.rule}</li><li>${p.set}</li><li>Reason given: ${p.reason}</li>${p.memory_id && html`<li>Meko memory: <span class="mono">${p.memory_id}</span></li>`}
<li>Decisions made under it: ${p.under.length ? html`<ul>${p.under.map((u) => html`<li>${u}</li>`)}</ul>` : 'none yet'}</li></ul>`,
  )}
<h2>Precedents considered but not applied</h2>
${a.notApplied.length
    ? html`<div class="scroll"><table>
<tr>${NOT_APPLIED_COLUMNS.map((c) => html`<th>${c}</th>`)}</tr>
${a.notApplied.map((n) => html`<tr><td class="nowrap">${caseLink(n.id, b, '')}</td><td>${n.day}</td><td>${precedentLink(n.precedent, b, '')}</td><td class="nowrap">${n.agents}</td><td class="nowrap">${n.final}</td><td>${n.why}</td></tr>`)}
</table></div>`
    : html`<p>None in this period.</p>`}
<h2>How to check any line of this report</h2>
<ol>${HOW_TO_CHECK.map((line) => html`<li>${line}</li>`)}</ol>
<div class="scroll"><table class="ids">
<tr><th>Request</th><th>Case conversation</th><th>Outcome message</th><th>Outcome memory</th></tr>
${a.where.map((w) => html`<tr><td class="nowrap">${w.id}</td><td>${w.case_id}</td><td>${w.message}</td><td>${w.memory}</td></tr>`)}
</table></div>`;
  return page({ title: 'Audit report', current: 'audit.html', body });
}

/** Text from a case file, made safe to sit inside Markdown: one line, no table breaks, no markup. */
const md = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/[\\|*`[\]]/g, '\\$&').replace(/</g, '&lt;');
const mdTable = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...rows.map((r) => `| ${r.map(md).join(' | ')} |`)].join('\n');

export function auditReportMarkdown(allCases) {
  const a = auditData(allCases);
  const lines = [
    '# Audit report: approval desk',
    '',
    `Period covered: ${a.period}.${a.stored ? ` Traces stored in Meko: ${a.stored}.` : ''}${a.datapacks.length ? ` Datapack: ${a.datapacks.map(md).join(', ')}.` : ''}`,
    '',
    'Generated from the case files only. The company, the people, the vendors and every request are invented for a demonstration.',
    ...(a.b.skipped > 0 ? ['', `${plural(a.b.skipped, 'entry', 'entries')} in the case files had no stored outcome and ${a.b.skipped === 1 ? 'is' : 'are'} not shown.`] : []),
    '',
    '## Totals',
    '',
    mdTable(['Count', 'Number'], a.totals),
    '',
    '## Every decision',
    '',
    mdTable(DECISION_COLUMNS, a.decisions.map(decisionCells)),
    '',
    '## Overrules and reviews by a person',
    '',
    ...(a.reviews.length
      ? a.reviews.flatMap((r) => [
          `### ${md(r.id)}, ${dayText(r.day)}: ${r.overruled ? 'overruled' : 'confirmed'}`,
          '',
          `- The agents decided: ${md(r.agents)}`,
          `- The ${md(r.by)} decided: ${md(r.decision)}`,
          `- Reason given: ${md(r.reason)}`,
          `- Precedent set: ${md(r.precedent)}`,
          '',
        ])
      : ['No decision was reviewed by a person in this period.', '']),
    '## Precedents',
    '',
    ...(a.precedents.length
      ? a.precedents.flatMap((p) => [
          `### ${md(p.id)}: ${md(p.title)}`,
          '',
          `- Status: ${md(p.status)}`,
          `- Rule: ${md(p.rule)}`,
          `- ${md(p.set)}`,
          `- Reason given: ${md(p.reason)}`,
          ...(p.memory_id ? [`- Meko memory: ${md(p.memory_id)}`] : []),
          `- Decisions made under it:${p.under.length ? '' : ' none yet'}`,
          ...p.under.map((u) => `  - ${md(u)}`),
          '',
        ])
      : ['No precedent was set in this period.', '']),
    '## Precedents considered but not applied',
    '',
    a.notApplied.length
      ? mdTable(NOT_APPLIED_COLUMNS, a.notApplied.map((n) => [n.id, n.day, n.precedent, n.agents, n.final, n.why]))
      : 'None in this period.',
    '',
    '## How to check any line of this report',
    '',
    ...HOW_TO_CHECK.map((line, i) => `${i + 1}. ${line}`),
    '',
    mdTable(['Request', 'Case conversation', 'Outcome message', 'Outcome memory'], a.where.map((w) => [w.id, w.case_id, w.message, w.memory])),
    '',
  ];
  return lines.join('\n');
}
