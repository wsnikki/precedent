// Both ledgers must give the answer key's numbers: budget left, counted amount, precedent register.
// The Postgres ledger is checked only when LEDGER_POSTGRES=cloud is set (it uses the Meko Cloud database).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { MemoryLedger } from '../src/ledger.mjs';
import { PostgresLedger, cloudConnection } from '../src/ledger-postgres.mjs';
import { decideAll } from '../src/oracle.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const company = load('company');
const { requests } = load('requests');
const { overrules } = load('overrules');
const key = decideAll(company, requests, overrules);
const byRequest = new Map(overrules.map((o) => [o.request, o]));

function replayAnswerKey(ledger) {
  for (const r of requests) {
    const counted = r.amount + ledger.approvedInWindow(r).reduce((s, d) => s + d.amount, 0);
    assert.equal(counted, key.get(r.id).counted, `${r.id} counted amount`);
    const o = byRequest.get(r.id);
    if (o) ledger.addPrecedent({ ...o.precedent, reason: o.reason, by: o.by, request: r.id, day: r.day, memory_id: 'm' });
    ledger.record(r, key.get(r.id).final.decision);
  }
  assert.equal(Number(ledger.left.FAC), -200);
  assert.equal(Number(ledger.left.MKT), -300);
  assert.equal(ledger.precedent('P-001').replaced_by, 'P-004');
  assert.equal(ledger.precedent('P-004').replaced_by, null);
  assert.equal(ledger.precedent('P-009'), undefined);
  assert.equal(ledger.decisionOn('REQ-040'), key.get('REQ-040').final.decision);
  assert.equal(ledger.decisionOn('REQ-999'), undefined);
  assert.equal(ledger.nextPrecedentId(), 'P-006');

  // A review after the fact replaces the outcome on record, and the budget follows.
  const approved = requests.find((r) => key.get(r.id).final.decision === 'approve');
  const left = Number(ledger.left[approved.team]);
  ledger.record(approved, 'reject');
  assert.equal(ledger.decisionOn(approved.id), 'reject');
  assert.equal(Number(ledger.left[approved.team]), left + approved.amount);
  ledger.record(approved, 'approve');
  assert.equal(Number(ledger.left[approved.team]), left);
  assert.equal(ledger.vendor('Quickfix Tools').on_approved_list, false);
  assert.equal(ledger.vendor('Northwind Devices').framework_agreement, true);
}

test('the in-memory ledger reproduces the answer key', () => {
  replayAnswerKey(new MemoryLedger(company));
});

const configFile = new URL('../config/cloud.local.json', import.meta.url);
const skip = process.env.LEDGER_POSTGRES === 'cloud' && existsSync(configFile) ? false : 'set LEDGER_POSTGRES=cloud to check the Postgres ledger';
test('the Postgres ledger reproduces the answer key', { skip }, () => {
  const ledger = new PostgresLedger(cloudConnection(JSON.parse(readFileSync(configFile, 'utf8'))));
  ledger.reset(company);
  replayAnswerKey(ledger);
  ledger.reset(company);
});
