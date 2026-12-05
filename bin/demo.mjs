#!/usr/bin/env node
// The whole thing in one command, on a local Meko:
// the desk decides the 40 invented requests, the trail is read back from Meko,
// the reader pages are built from it, and the audit report is stored in Meko as an artifact.
//
//   node bin/demo.mjs                                      no model key needed: a scripted stand-in decides (plain rules, NOT AI)
//   node bin/demo.mjs --model anthropic/claude-haiku-5.5   a real model through OpenRouter (about USD 0.09)
//
// Needs a running local Meko: `meko start`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Meko } from '../src/meko.mjs';

const { values: opt } = parseArgs({ options: { model: { type: 'string' } } });

try {
  await Meko.connect('local').tools();
} catch {
  console.error('No local Meko is answering. Install it (https://github.com/yugabyte/meko) and run: meko start');
  process.exit(1);
}

const out = fileURLToPath(new URL('../out/demo', import.meta.url));
const step = (title, script, args) => {
  console.log(`\n== ${title}`);
  execFileSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { stdio: 'inherit', env: { ...process.env, MEKO_TARGET: 'local' } });
};

step('1 of 4  The desk decides 40 requests; the finance lead reviews five of them', './run.mjs', [...(opt.model ? ['--model', opt.model] : ['--scripted']), '--out', out]);
const { datapack_id } = JSON.parse(readFileSync(`${out}/summary.json`, 'utf8'));
step('2 of 4  Every case is read back from Meko', './cases.mjs', ['--datapack', datapack_id, '--out', `${out}/cases.json`]);
step('3 of 4  The reader pages are built from the case files', './site.mjs', [`${out}/cases.json`, `${out}/site`]);
step('4 of 4  The audit report is stored in Meko as an artifact', './report.mjs', ['--datapack', datapack_id, '--cases', `${out}/cases.json`]);

console.log(`\nOpen ${out}/site/index.html in a browser.`);
console.log('Start with REQ-006: a request the policy alone rejects, approved because a person had ruled on a case like it the day before.');
