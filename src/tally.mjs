// A count of what this project has used of Meko Cloud's monthly allowance.
// The free plan allows 1,000 conversation messages a month, and no call reports how many are used
// (only the portal's Usage page does). So every cloud run adds to this file and checks it before it starts.
// The file is config/cloud-usage.local.json, kept out of git.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const FILE = new URL('../config/cloud-usage.local.json', import.meta.url);
/** Stop well short of the plan's 1,000, to leave room for the recorded demo. */
export const MESSAGE_CAP = 700;

const month = () => new Date().toISOString().slice(0, 7);

function load() {
  return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { months: {} };
}

/** Messages and searches counted so far this month. */
export function usedThisMonth() {
  return { messages: 0, searches: 0, ...load().months[month()] };
}

/** Throws when `planned` more messages would pass the cap. */
export function checkRoom(planned) {
  const { messages } = usedThisMonth();
  if (messages + planned > MESSAGE_CAP) {
    throw new Error(`Meko Cloud: ${messages} messages counted this month and this run needs about ${planned}; that passes the ${MESSAGE_CAP} this project allows itself. Not started.`);
  }
  return { used: messages, planned, after: messages + planned, cap: MESSAGE_CAP };
}

export function addUsage({ messages = 0, searches = 0 }) {
  const all = load();
  const now = usedThisMonth();
  all.months[month()] = { ...all.months[month()], messages: now.messages + messages, searches: now.searches + searches };
  writeFileSync(FILE, `${JSON.stringify(all, null, 2)}\n`);
  return all.months[month()];
}
