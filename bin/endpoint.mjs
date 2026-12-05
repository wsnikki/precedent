#!/usr/bin/env node
// Make the Meko Cloud database reachable from where this computer is now.
//
// The database accepts connections only from a list of addresses, and Meko does not let the list
// be edited. So when the computer's public address has moved, the endpoint is retired and made again
// with the new address. The data stays: it lives on the branch, not on the endpoint.
//
//   node bin/endpoint.mjs           check, and remake the endpoint if this address is not allowed
//   node bin/endpoint.mjs --check   only say whether the database can be reached
import { readFileSync, writeFileSync } from 'node:fs';
import { Meko } from '../src/meko.mjs';
import { DESK } from '../src/store.mjs';
import { PostgresLedger, cloudConnection } from '../src/ledger-postgres.mjs';

const configFile = new URL('../config/cloud.local.json', import.meta.url);
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reachable() {
  try {
    new PostgresLedger({ ...cloudConnection(config), attempts: 1 }).ping();
    return true;
  } catch {
    return false;
  }
}

const address = (await (await fetch('https://api.ipify.org')).text()).trim();
if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) throw new Error(`could not read this computer's public address: "${address.slice(0, 80)}"`);
const cidr = `${address.split('.').slice(0, 3).join('.')}.0/24`;

if (reachable()) {
  console.log(`The database answers from ${address}. Nothing to do.`);
  process.exit(0);
}
console.log(`The database does not answer from ${address} (allowed: ${config.amp.allowed_cidrs.join(', ')}).`);
if (process.argv.includes('--check')) process.exit(1);

const meko = Meko.connect('cloud');
const admin = await meko.call('conversation_create', { agent_id: DESK, session_id: 'admin', datapack_id: config.datapack_id, title: 'Desk admin' });
const where = { cluster_id: config.amp.cluster_id, branch_id: config.amp.branch_id, datapack_id: config.datapack_id, conversation_id: admin.id };

for (const c of await meko.call('amp_compute_list', where)) {
  console.log(`Retiring endpoint ${c.address} …`);
  await meko.call('amp_compute_delete', { ...where, compute_id: c.id });
}
const { password } = cloudConnection(config); // the database keeps the password it was first made with
const made = await meko.call('amp_compute_create', { ...where, role: 'read_write', password, connectivity_mode: 'ingress_external', allowed_cidrs: [cidr] });
const compute = made.compute ?? made;
const [host, port] = String(compute.address).split(':');
if (!host || !port) throw new Error(`the new endpoint has no address yet: ${JSON.stringify(Object.keys(made))}`);

config.amp = { ...config.amp, compute_id: compute.id, host, port: Number(port), user: compute.login_user ?? config.amp.user, allowed_cidrs: [cidr] };
writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`New endpoint ${host}:${port}, open to ${cidr}. Saved in config/cloud.local.json.`);
console.log('Waiting for it to answer. Its name can take up to 15 minutes to be known to this network …');

for (let i = 0; i < 100; i++) {
  if (reachable()) {
    console.log('The database answers.');
    process.exit(0);
  }
  await sleep(10000);
}
console.error('The new endpoint did not answer within 17 minutes. Run this again with --check in a few minutes.');
process.exit(1);
