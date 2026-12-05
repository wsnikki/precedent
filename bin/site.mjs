#!/usr/bin/env node
// Write the reader site from case files read back from Meko: the desk log, one page per request,
// the precedents and the audit report (as a page and as Markdown).
//
//   node bin/site.mjs <cases.json> <outDir>
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderCasePage, renderIndexPage, renderPrecedentsPage, renderAuditPage, auditReportMarkdown, caseFileName } from '../src/render.mjs';

const [casesPath, outDir] = process.argv.slice(2);
if (!casesPath || !outDir) {
  console.error('Usage: node bin/site.mjs <cases.json> <outDir>');
  process.exit(2);
}
const all = JSON.parse(readFileSync(casesPath, 'utf8'));
if (!Array.isArray(all)) {
  console.error(`${casesPath} must hold an array of case files.`);
  process.exit(2);
}
const cases = all.filter((c) => c?.request_id != null);

mkdirSync(join(outDir, 'case'), { recursive: true });
writeFileSync(join(outDir, 'index.html'), renderIndexPage(all));
writeFileSync(join(outDir, 'precedents.html'), renderPrecedentsPage(all));
writeFileSync(join(outDir, 'audit.html'), renderAuditPage(all));
writeFileSync(join(outDir, 'audit-report.md'), auditReportMarkdown(all));
for (const c of cases) writeFileSync(join(outDir, 'case', caseFileName(c.request_id)), renderCasePage(c, all));

console.log(`Wrote index.html, precedents.html, audit.html, audit-report.md and ${cases.length} case pages to ${outDir}`);
if (cases.length < all.length) console.log(`Left out, because no outcome was stored: ${all.length - cases.length}.`);
