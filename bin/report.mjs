#!/usr/bin/env node
// Store the audit report in Meko as an artifact, and fetch it back.
// The report is built from case files that bin/cases.mjs read back from Meko, and from nothing else.
//
//   node bin/report.mjs --datapack <id> --cases <cases.json>   build the report and store it; prints its hash
//   node bin/report.mjs --datapack <id> --list                 the reports stored in this datapack
//   node bin/report.mjs --datapack <id> --get <hash>           print a stored report
//
// MEKO_TARGET=local (default) or cloud. Storing a report writes one turn, which counts as one message on Meko Cloud.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Meko } from '../src/meko.mjs';
import { Store } from '../src/store.mjs';
import { auditReportMarkdown } from '../src/render.mjs';
import { checkRoom, addUsage } from '../src/tally.mjs';

const { values: opt } = parseArgs({ options: { datapack: { type: 'string' }, cases: { type: 'string' }, list: { type: 'boolean' }, get: { type: 'string' } } });
if (!opt.datapack || (!opt.cases && !opt.list && !opt.get)) {
  console.error('Usage: node bin/report.mjs --datapack <id> (--cases <cases.json> | --list | --get <hash>)');
  process.exit(2);
}
const meko = Meko.connect();
const store = new Store(meko, opt.datapack);

if (opt.list) {
  const reports = await store.reports();
  for (const r of reports) console.log(`${r.at ?? ''}  ${r.hash}  ${r.said}`);
  if (!reports.length) console.log('No audit report is stored in this datapack yet.');
} else if (opt.get) {
  process.stdout.write(await store.readReport(opt.get));
} else {
  const cases = JSON.parse(readFileSync(opt.cases, 'utf8')).filter((c) => c?.request_id != null);
  if (!cases.length) {
    console.error(`${opt.cases} holds no case files.`);
    process.exit(1);
  }
  if (meko.target === 'cloud') checkRoom(1);
  const days = cases.map((c) => c.request?.day).filter((d) => d != null);
  const covers = `${cases.length} requests, day ${Math.min(...days)} to day ${Math.max(...days)}`;
  const text = auditReportMarkdown(cases);
  const filed = await store.fileReport('audit-report.md', text, covers);
  if (meko.target === 'cloud') addUsage(store.usage);
  const back = await store.readReport(filed.hash);
  if (back !== text) throw new Error('The report read back from Meko is not the report that was stored');
  console.log(`Audit report for ${covers} stored in Meko (${meko.target}, datapack ${opt.datapack}).`);
  console.log(`Artifact hash: ${filed.hash}`);
  console.log(`Read back from Meko and compared: the same ${text.length} characters.`);
}
