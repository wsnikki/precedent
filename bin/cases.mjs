#!/usr/bin/env node
// Read every decided request's trail back from Meko and write it as one JSON file of case files.
// The reader pages and the audit report are built from this file and nothing else.
//
//   node bin/cases.mjs --datapack <id> --out out/cases.json
//
// MEKO_TARGET=local (default) or cloud.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { Meko } from '../src/meko.mjs';
import { Store } from '../src/store.mjs';
import { readCase } from '../src/casefile.mjs';

const { values: opt } = parseArgs({ options: { datapack: { type: 'string' }, out: { type: 'string' } } });
if (!opt.datapack || !opt.out) {
  console.error('Usage: node bin/cases.mjs --datapack <id> --out <file.json>');
  process.exit(2);
}
const { requests } = JSON.parse(readFileSync(new URL('../data/requests.json', import.meta.url), 'utf8'));
const store = new Store(Meko.connect(), opt.datapack);

const cases = [];
for (const r of requests) {
  const { expect, plant, ...asSubmitted } = r; // the answer key is not part of the record
  const c = await readCase(store, asSubmitted);
  if (c) cases.push(c);
}
mkdirSync(dirname(opt.out), { recursive: true });
writeFileSync(opt.out, JSON.stringify(cases, null, 2));
console.log(`${cases.length} case files read from Meko (${store.meko.target}, datapack ${opt.datapack}) and written to ${opt.out}`);
