// The reader pages and the audit report are built only from case files read back from Meko.
// These tests run on eight real case files (days 1 and 2), one of which came back empty.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCasePage, renderIndexPage, renderPrecedentsPage, renderAuditPage, auditReportMarkdown } from '../src/render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixturePath = join(root, 'fixtures', 'cases-days-1-2.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const cases = fixture.filter(Boolean);
const copy = (x) => structuredClone(x);
const byId = (all, id) => all.find((c) => c?.request_id === id);
const sheet = (c, step) => c.steps.find((s) => s.step === step).sheet;

/** What a reader sees: the page without its style, script and tags. */
const seen = (page) =>
  page
    .replace(/<(style|script)>[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,:;)])/g, '$1');
const top = (page) => seen(page).split('How the decision was reached')[0];

/** A later request whose review sets a precedent that replaces P-001, and a request decided after that. */
function withReplacement() {
  const all = copy(fixture);
  const setter = copy(byId(all, 'REQ-003'));
  const precedent = { id: 'P-009', title: 'Framework vendors: one quote, up to 25,000', rule: 'One quote is enough up to 25,000.', replaces: 'P-001', text: '', memory_id: 'mem-009', day: 3 };
  setter.request_id = setter.request.id = 'REQ-900';
  setter.request.day = setter.outcome.day = 3;
  sheet(setter, 'review').precedent = precedent;
  setter.outcome.review.precedent = precedent;
  setter.outcome.follows_precedent = 'P-009';

  const later = copy(byId(all, 'REQ-007'));
  later.request_id = later.request.id = 'REQ-901';
  later.request.day = later.outcome.day = 3;
  sheet(later, 'decision').precedents_shown = [
    { id: 'P-001', status: 'replaced by P-009', memory_id: 'm1' },
    { id: 'P-009', status: 'in force', memory_id: 'mem-009' },
  ];
  sheet(later, 'decision').considered_but_not_applied = [
    { id: 'P-001', why_not: 'P-001 was replaced by P-009 and is no longer followed.' },
    { id: 'P-009', why_not: 'The vendor has no framework agreement.' },
  ];
  all.push(setter, later);
  return all;
}

test('text from a case file is escaped on every page and in the Markdown', () => {
  const all = copy(fixture);
  const c = byId(all, 'REQ-003');
  c.request.item = '<xss-item>';
  c.request.vendor = 'Fish & "Chips" <xss-vendor>';
  c.request.reason = "it's <xss-reason>";
  c.outcome.summary = '<xss-summary>';
  sheet(c, 'intake').summary = '<xss-intake>';
  sheet(c, 'intake').flags = ['<xss-flag>'];
  sheet(c, 'policy').checks[0].note = '<xss-note onerror="x">';
  sheet(c, 'policy').explanation = '<xss-policy>';
  sheet(c, 'decision').explanation = '<xss-explanation>';
  sheet(c, 'decision').basis[0].why = '<xss-basis>';
  c.steps[0].turn.reasoning = '<xss-reasoning>';
  c.steps[0].turn.plan = ['<xss-plan>'];
  c.steps[0].thread_id = '<xss-thread>';
  for (const review of [sheet(c, 'review'), c.outcome.review]) {
    review.reason = '<xss-review> & more';
    review.precedent.title = '<xss-title>';
    review.precedent.rule = '<xss-rule>';
  }
  const near = byId(all, 'REQ-007');
  sheet(near, 'decision').considered_but_not_applied[0].why_not = '</td><xss-why>';
  const odd = copy(byId(all, 'REQ-001'));
  odd.request_id = odd.request.id = 'X" onmouseover="alert(1)';
  all.push(odd);

  const htmlPages = [...all.filter(Boolean).map((x) => renderCasePage(x, all)), renderIndexPage(all), renderPrecedentsPage(all), renderAuditPage(all)];
  for (const page of [...htmlPages, auditReportMarkdown(all)]) assert.ok(!page.includes('<xss'), 'a tag from the data reached the page');
  for (const page of htmlPages) assert.ok(!page.includes('" onmouseover="'), 'a quote from the data closed an attribute');
  const casePage = renderCasePage(c, all);
  for (const marker of ['item', 'vendor', 'reason', 'intake', 'flag', 'note', 'policy', 'explanation', 'basis', 'reasoning', 'plan', 'thread', 'review', 'title']) {
    assert.ok(casePage.includes(`&lt;xss-${marker}`), `the case page lost the text of ${marker}`);
  }
  assert.ok(casePage.includes('Fish &amp; &quot;Chips&quot;'));
  assert.ok(casePage.includes('it&#39;s'));
  assert.ok(renderCasePage(near, all).includes('&lt;/td&gt;&lt;xss-why&gt;'));
  assert.ok(renderPrecedentsPage(all).includes('&lt;xss-rule&gt;'));
  assert.ok(auditReportMarkdown(all).includes('&lt;xss-review> & more'));
});

test('a pipe in a case file does not break a Markdown table', () => {
  const all = copy(fixture);
  byId(all, 'REQ-007').request.item = 'Racking | bay 4';
  const row = auditReportMarkdown(all).split('\n').find((l) => l.startsWith('| REQ-007 |'));
  assert.ok(row.includes('Racking \\| bay 4'));
});

test('a case without a review step renders, with its steps in order and no person', () => {
  const page = renderCasePage(byId(fixture, 'REQ-001'), fixture);
  const text = seen(page);
  assert.match(top(page), /Outcome Approved/);
  const order = ['Intake agent', 'Policy agent', 'Decision agent', 'Approval desk'].map((who) => text.indexOf(`${who} `));
  assert.ok(order.every((at) => at > 0), 'a step is missing');
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(page.match(/<li class="step /g).length, 4);
  assert.ok(!page.includes('class="step person"'));
  assert.ok(!/overruled/i.test(top(page)));
  assert.ok(text.includes('Overruled by a person no'));
  assert.equal(page.match(/<details>/g).length, 4);
});

test('a case with missing parts still renders', () => {
  const bare = { request_id: 'REQ-777', steps: [{ step: 'decision', who: 'Decision agent', kind: 'agent', turn: null, sheet: { decision: 'reject', basis: [], considered_but_not_applied: [] } }], outcome: { final: 'reject' } };
  const loose = [bare, { request_id: 'REQ-778' }, { request_id: 'REQ-779', steps: [{ step: 'policy', sheet: null }, null], outcome: null }];
  for (const all of [[bare], [null, bare], undefined]) {
    assert.match(seen(renderCasePage(bare, all)), /Outcome Rejected/);
  }
  assert.match(seen(renderCasePage(bare, [bare])), /No stored turn was found/);
  assert.match(seen(renderCasePage({ request_id: 'REQ-778' }, [])), /Outcome Not recorded No reason is stored for this outcome\./);
  for (const render of [renderIndexPage, renderAuditPage, auditReportMarkdown]) {
    assert.ok(render(loose).includes('REQ-778'));
  }
  for (const page of [...loose.map((c) => renderCasePage(c, loose)), renderIndexPage(loose), renderAuditPage(loose), auditReportMarkdown(loose)]) {
    assert.ok(!/undefined|\bnull\b|NaN|\[object/.test(seen(page)), 'a missing value was printed as code');
  }
  for (const render of [renderIndexPage, renderPrecedentsPage, renderAuditPage, auditReportMarkdown]) {
    assert.equal(typeof render([]), 'string');
    assert.equal(typeof render([bare, null]), 'string');
  }
});

test('a case that followed a precedent shows its rule at the top and links to the case where it was set', () => {
  const page = renderCasePage(byId(fixture, 'REQ-006'), fixture);
  const rule = sheet(byId(fixture, 'REQ-003'), 'review').precedent.rule;
  const head = top(page);
  assert.match(head, /Outcome Approved/);
  assert.ok(head.includes('Decided by precedent P-001: Framework vendors: one quote is enough'));
  assert.ok(head.includes(rule));
  assert.ok(head.includes('Set by the finance lead on day 1, when reviewing REQ-003.'));
  assert.ok(head.includes('By the policy alone the answer would have been: Reject (clause 2.3).'));
  assert.ok(page.split('How the decision was reached')[0].includes('<a href="../case/REQ-003.html">REQ-003</a>'));
  assert.ok(!head.includes('overruled'));
});

test('the overruled case states both decisions and the reason at the top, and marks the person', () => {
  const c = byId(fixture, 'REQ-003');
  const page = renderCasePage(c, fixture);
  const head = top(page);
  assert.match(head, /Outcome Approved/);
  assert.ok(head.includes('A person overruled the agents'));
  assert.ok(head.includes('The agents decided: Rejected, under policy clause 2.3.'));
  assert.ok(head.includes('The finance lead decided: Approved.'));
  assert.ok(head.includes(c.outcome.review.reason));
  assert.ok(head.includes('This reason became precedent P-001'));
  assert.ok(head.includes('Followed since by REQ-006'));
  assert.ok(!head.includes('Decided by precedent'), 'the case that set a precedent must not claim it followed it');
  assert.equal(page.match(/<li class="step person">/g).length, 1);
  assert.match(page, /Finance lead<span class="tag">Person<\/span>/);
  assert.equal(page.match(/<span class="tag">Agent<\/span>/g).length, 3);
});

test('a precedent that was considered and not applied is shown with the stated reason', () => {
  const c = byId(fixture, 'REQ-007');
  const page = renderCasePage(c, fixture);
  assert.ok(top(page).includes('Precedent P-001 was considered and did not apply.'));
  const part = seen(page).split('Precedents considered')[1].split('Where this is stored')[0];
  assert.ok(part.includes('Not applied'));
  assert.ok(!part.includes('Followed'));
  assert.ok(part.includes(sheet(c, 'decision').considered_but_not_applied[0].why_not));
  const followed = seen(renderCasePage(byId(fixture, 'REQ-006'), fixture)).split('Precedents considered')[1];
  assert.ok(followed.includes('Followed'));
});

test('sheets are shown as tables and lists, never as raw JSON, and the answer key is not shown', () => {
  for (const c of cases) {
    const page = renderCasePage(c, fixture);
    assert.ok(!/[{[]\s*"[a-z_]+":/.test(page), `${c.request_id} shows raw JSON`);
    assert.ok(!page.includes('[object Object]'));
    assert.ok(!page.includes(c.request.plant), `${c.request_id} shows the planted label`);
    assert.ok(!/\bexpect\b/i.test(seen(page)));
    for (const s of c.steps) {
      for (const id of [s.thread_id, s.turn.message_id, s.handover_memory_id]) assert.ok(page.includes(id), `${c.request_id} does not show stored id ${id}`);
    }
    assert.ok(page.includes(c.datapack_id) && page.includes(c.case_id));
  }
  const policy = renderCasePage(byId(fixture, 'REQ-007'), fixture);
  assert.match(policy, /<th>Clause<\/th><th>Question<\/th><th>Result<\/th><th>Note<\/th>/);
  assert.equal(policy.match(/class="nowrap fail"/g).length, 1);
});

test('the index counts match the fixture and there is one row per request, in the order given', () => {
  const page = renderIndexPage(fixture);
  const shown = Object.fromEntries([...page.matchAll(/<li><b>(\d+)<\/b>([^<]+)<\/li>/g)].map((m) => [m[2], Number(m[1])]));
  const followed = (c) => sheet(c, 'decision').follows_precedent;
  assert.deepEqual(shown, {
    Requests: cases.length,
    Approved: cases.filter((c) => c.outcome.final === 'approve').length,
    Rejected: cases.filter((c) => c.outcome.final === 'reject').length,
    'Sent to a person': cases.filter((c) => c.outcome.final === 'escalate').length,
    'Decided by precedent': cases.filter((c) => followed(c) && !c.outcome.overruled).length,
    'Overruled by a person': cases.filter((c) => c.outcome.overruled).length,
  });
  assert.deepEqual(shown, { Requests: 7, Approved: 4, Rejected: 2, 'Sent to a person': 1, 'Decided by precedent': 1, 'Overruled by a person': 2 });
  const rows = [...page.matchAll(/<td class="nowrap"><a href="case\/([^"]+)\.html">/g)].map((m) => m[1]);
  assert.deepEqual(rows, cases.map((c) => c.request_id));
  const reversed = renderIndexPage([...fixture].reverse());
  assert.deepEqual([...reversed.matchAll(/<td class="nowrap"><a href="case\/([^"]+)\.html">/g)].map((m) => m[1]), cases.map((c) => c.request_id).reverse());
  const row = (id) => seen(page.split(`case/${id}.html`)[1].split('</tr>')[0]);
  assert.match(row('REQ-003'), /Reject Approved none Overruled by the finance lead set P-001/);
  assert.match(row('REQ-006'), /Reject Approved P-001 $/);
  assert.match(row('REQ-005'), /Send to a person Sent to a person none $/);
  assert.match(seen(page), /1 entry in the case files had no stored outcome/);
});

test('the precedents page lists each precedent with who set it and the later requests that followed it', () => {
  const page = renderPrecedentsPage(fixture);
  const section = (id) => page.split(`<section class="precedent" id="${id}">`)[1].split('</section>')[0];
  assert.equal(page.match(/<section class="precedent"/g).length, 2);
  const p1 = seen(section('P-001'));
  assert.ok(p1.includes('Status: In force.'));
  assert.ok(p1.includes('Set by the finance lead on day 1, when reviewing REQ-003.'));
  assert.ok(section('P-001').split('Later requests that followed it')[1].split('Considered but not applied')[0].includes('<a href="case/REQ-006.html">REQ-006</a>'));
  assert.ok(!section('P-001').split('Later requests that followed it')[1].split('Considered but not applied')[0].includes('REQ-003'), 'the case that set a precedent did not follow it');
  assert.match(seen(section('P-002')), /Later requests that followed it: none yet\./);
});

test('a replaced precedent is labelled as replaced, and by which one, on the precedents page and on case pages', () => {
  const all = withReplacement();
  const page = renderPrecedentsPage(all);
  const section = (id) => seen(page.split(`<section class="precedent" id="${id}">`)[1].split('</section>')[0]);
  assert.ok(section('P-001').includes('Status: Replaced by P-009 (day 3, on REQ-900).'));
  assert.ok(section('P-009').includes('Status: In force. It replaces P-001.'));
  assert.ok(section('P-002').includes('Status: In force.'));

  const before = seen(renderCasePage(byId(all, 'REQ-006'), all));
  assert.ok(before.includes('In force when this was decided. Replaced later by P-009 (day 3, on REQ-900)'));
  const after = seen(renderCasePage(byId(all, 'REQ-901'), all)).split('Precedents considered')[1];
  assert.ok(after.includes('Replaced by P-009 when this was decided'));
  assert.ok(after.includes('P-001 was replaced by P-009 and is no longer followed.'));
  const setter = top(renderCasePage(byId(all, 'REQ-900'), all));
  assert.ok(setter.includes('This reason became precedent P-009'));
  assert.ok(setter.includes('It replaces P-001.'));

  assert.ok(!seen(renderCasePage(byId(fixture, 'REQ-006'), fixture)).includes('Replaced'), 'nothing is replaced in the fixture itself');
  assert.ok(auditReportMarkdown(all).includes('- Status: Replaced by P-009 (day 3, on REQ-900)'));
  assert.match(auditReportMarkdown(all), /\| Precedents replaced \| 1 \|/);
});

test('when the agents followed a precedent and a person overruled them, the case is not counted as decided by precedent', () => {
  const all = copy(fixture);
  const c = copy(byId(all, 'REQ-006'));
  const review = copy(byId(all, 'REQ-003').steps.find((s) => s.step === 'review'));
  const precedent = { id: 'P-009', title: 'Framework vendors: one quote, up to 15,000', rule: 'One quote is enough up to 15,000.', replaces: 'P-001', text: '', memory_id: 'mem-009', day: 3 };
  review.sheet = { ...review.sheet, decision: 'reject', reason: 'Single-quote purchases have grown too large.', precedent };
  c.request_id = c.request.id = 'REQ-950';
  c.request.day = 3;
  c.steps.splice(3, 0, review);
  c.outcome = { ...c.outcome, day: 3, final: 'reject', desk_decision: 'approve', overruled: true, follows_precedent: 'P-009', review: review.sheet };
  all.push(c);

  const head = top(renderCasePage(c, all));
  assert.match(head, /Outcome Rejected/);
  assert.ok(head.includes('The agents decided: Approved, following precedent P-001. The finance lead decided: Rejected.'));
  assert.ok(head.includes('This reason became precedent P-009'));
  assert.ok(!head.includes('Decided by precedent'));
  assert.ok(seen(renderCasePage(c, all)).includes('In force when the agents decided. Replaced by P-009 in the review of this request'));

  const counts = Object.fromEntries([...renderIndexPage(all).matchAll(/<li><b>(\d+)<\/b>([^<]+)<\/li>/g)].map((m) => [m[2], Number(m[1])]));
  assert.equal(counts['Decided by precedent'], 1);
  assert.equal(counts['Overruled by a person'], 3);
  assert.equal(counts.Rejected, 3);

  const p1 = seen(renderPrecedentsPage(all).split('<section class="precedent" id="P-001">')[1].split('</section>')[0]);
  assert.ok(p1.includes('REQ-950, day 3: Design tool, 20 seats, one year. The agents followed it and decided: Approved. The finance lead then overruled: Rejected.'));
  const p9 = seen(renderPrecedentsPage(all).split('<section class="precedent" id="P-009">')[1].split('</section>')[0]);
  assert.match(p9, /Later requests that followed it: none yet\./);
});

test('the audit report in Markdown lists every request once in its decisions table', () => {
  const report = auditReportMarkdown(fixture);
  const table = report.split('## Every decision')[1].split('\n## ')[0].split('\n').filter((l) => l.startsWith('|')).slice(2);
  assert.equal(table.length, cases.length);
  for (const c of cases) {
    const rows = table.filter((l) => l.includes(c.request_id));
    assert.equal(rows.length, 1, `${c.request_id} is in ${rows.length} rows`);
    assert.ok(rows[0].startsWith(`| ${c.request_id} | ${c.outcome.day} |`));
  }
  assert.match(table.find((l) => l.includes('REQ-006')), /\| 19,000 \| Reject \| Approved \| Approved \| P-001 \| none \|$/);
  assert.match(table.find((l) => l.includes('REQ-003')), /\| 14,500 \| Reject \| Rejected \| Approved \| none \| Overruled by the finance lead \|$/);
});

test('the audit report covers the period, totals, overrules, precedents, near misses and how to check, the same in both forms', () => {
  const report = auditReportMarkdown(fixture);
  const page = seen(renderAuditPage(fixture));
  assert.ok(report.includes('Period covered: day 1 to day 2.'));
  assert.ok(page.includes('Period covered: day 1 to day 2.'));
  for (const line of ['| Requests | 7 |', '| Approved | 4 |', '| Rejected | 2 |', '| Sent to a person | 1 |', '| Decided by precedent | 1 |', '| Overruled by a person | 2 |', '| Precedents set | 2 |']) {
    assert.ok(report.includes(line), line);
  }
  const overrules = report.split('## Overrules and reviews by a person')[1].split('\n## ')[0];
  const precedents = report.split('## Precedents\n')[1].split('\n## ')[0];
  const notApplied = report.split('## Precedents considered but not applied')[1].split('\n## ')[0];
  for (const c of cases.filter((x) => x.outcome.overruled)) {
    assert.ok(overrules.includes(`### ${c.request_id}, day ${c.outcome.day}: overruled`));
    assert.ok(overrules.includes(`- Reason given: ${c.outcome.review.reason}`));
    assert.ok(page.includes(c.outcome.review.reason));
    const p = c.outcome.review.precedent;
    assert.ok(precedents.includes(`### ${p.id}: ${p.title}`));
    assert.ok(precedents.includes(`- Rule: ${p.rule}`));
    assert.ok(precedents.includes(`- Meko memory: ${p.memory_id}`));
  }
  assert.ok(precedents.includes('  - REQ-006, day 2: Approved.'));
  assert.deepEqual(
    notApplied.split('\n').filter((l) => l.startsWith('| REQ-')).map((l) => l.split(' | ').slice(0, 3).join(' ').replace('| ', '')),
    ['REQ-004 1 P-001', 'REQ-005 2 P-001', 'REQ-007 2 P-001', 'REQ-008 2 P-001'],
  );
  const where = report.split('## How to check any line of this report')[1];
  for (const c of cases) {
    const outcome = c.steps.find((s) => s.step === 'outcome');
    assert.ok(where.includes(`| ${c.request_id} | ${c.case_id} | ${outcome.turn.message_id} | ${outcome.handover_memory_id} |`));
    assert.ok(page.includes(c.case_id));
  }
  assert.equal(report, auditReportMarkdown(copy(fixture)), 'the report must depend only on the case files');
});

test('bin/site.mjs writes every page, and every link between the pages leads to a file that exists', () => {
  const out = mkdtempSync(join(tmpdir(), 'precedent-site-'));
  try {
    execFileSync(process.execPath, [join(root, 'bin', 'site.mjs'), fixturePath, out]);
    for (const name of ['index.html', 'precedents.html', 'audit.html', 'audit-report.md']) assert.ok(existsSync(join(out, name)), name);
    assert.deepEqual(readdirSync(join(out, 'case')).sort(), cases.map((c) => `${c.request_id}.html`).sort());
    const files = ['index.html', 'precedents.html', 'audit.html', ...readdirSync(join(out, 'case')).map((f) => join('case', f))];
    let links = 0;
    for (const file of files) {
      const page = readFileSync(join(out, file), 'utf8');
      for (const [, href] of page.matchAll(/href="([^"]+)"/g)) {
        const [path, anchor] = href.split('#');
        const target = path ? resolve(dirname(join(out, file)), decodeURIComponent(path)) : join(out, file);
        assert.ok(existsSync(target), `${file} links to ${href}, which does not exist`);
        if (anchor) assert.ok(readFileSync(target, 'utf8').includes(`id="${anchor}"`), `${file} links to ${href}, but nothing there has that id`);
        links++;
      }
    }
    assert.ok(links > 50);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
