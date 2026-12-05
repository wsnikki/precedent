// The ledger kept in Postgres: the database that lives inside the Meko datapack (or any Postgres).
// Same methods as MemoryLedger. It talks through the `psql` command, so the project needs no driver.
import { execFileSync } from 'node:child_process';

const WINDOW_DAYS = 6; // policy clause 6.1

/** The address of a host as a public name server gives it, or null. */
function publicAddress(host) {
  try {
    const lines = execFileSync('dig', ['+short', '+time=5', host, '@1.1.1.1'], { encoding: 'utf8' }).split('\n');
    return lines.find((l) => /^\d+\.\d+\.\d+\.\d+$/.test(l.trim()))?.trim() ?? null;
  } catch {
    return null;
  }
}

const SCHEMA = `
create table if not exists desk_vendors (name text primary key, approved boolean not null, framework boolean not null);
create table if not exists desk_budgets (team text primary key, budget numeric not null);
create table if not exists desk_decisions (
  request_id text primary key, day int not null, team text not null, vendor text not null,
  amount numeric not null, decision text not null check (decision in ('approve','reject','escalate')));
create table if not exists desk_precedents (
  id text primary key, title text not null, rule text not null, reason text, set_by text,
  request_id text, day int, replaces text, replaced_by text, memory_id text);
`;

export class PostgresLedger {
  /**
   * @param {object} conn {host, port, user, database, password, sslmode}
   */
  constructor(conn) {
    this.conn = conn;
  }

  #sql(sql, vars = {}) {
    const args = ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'];
    for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v ?? ''}`);
    const { host, port, user, database, password, sslmode = 'require', attempts = 3 } = this.conn;
    // A dropped connection is tried again; a statement the database refused is not.
    for (let attempt = 1; ; attempt++) {
      const at = this.conn.hostaddr ? ` hostaddr=${this.conn.hostaddr}` : '';
      try {
        const out = execFileSync('psql', [...args, `host=${host}${at} port=${port} user=${user} dbname=${database} sslmode=${sslmode}`], {
          input: sql,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: '20', PGOPTIONS: '-c client_min_messages=warning' },
        });
        return out.trim();
      } catch (e) {
        const said = String(e.stderr ?? e.message).trim();
        // A new endpoint's name can be unknown to the local network for a while: ask a public name server once.
        if (!this.conn.hostaddr && /could not translate host name/.test(said) && (this.conn.hostaddr = publicAddress(host))) continue;
        if (attempt >= attempts || !/connection to server|could not translate host name|timeout expired/.test(said)) throw new Error(`Postgres: ${said.slice(0, 400)}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
      }
    }
  }

  #json(sql, vars) {
    const out = this.#sql(sql, vars);
    return out ? JSON.parse(out) : null;
  }

  /** Throws when the database cannot be reached. */
  ping() {
    this.#sql('select 1;');
  }

  /** Create the tables and load the company's vendors and budgets. Clears earlier decisions and precedents. */
  reset(company) {
    const vendors = Object.entries(company.vendors).map(([name, v]) => ({ name, approved: Boolean(v.approved), framework: Boolean(v.framework) }));
    const budgets = Object.entries(company.cost_centres).map(([team, c]) => ({ team, budget: c.budget }));
    this.#sql(
      `${SCHEMA}
       truncate desk_vendors, desk_budgets, desk_decisions, desk_precedents;
       insert into desk_vendors select * from json_populate_recordset(null::desk_vendors, :'vendors'::json);
       insert into desk_budgets select * from json_populate_recordset(null::desk_budgets, :'budgets'::json);`,
      { vendors: JSON.stringify(vendors), budgets: JSON.stringify(budgets) },
    );
  }

  vendor(name) {
    const v = this.#json(`select row_to_json(v) from desk_vendors v where name = :'name';`, { name });
    return { name, on_approved_list: Boolean(v?.approved), framework_agreement: Boolean(v?.framework) };
  }

  budgetLeft(team) {
    return Number(
      this.#sql(
        `select b.budget - coalesce((select sum(amount) from desk_decisions d where d.team = b.team and d.decision = 'approve'), 0)
         from desk_budgets b where b.team = :'team';`,
        { team },
      ),
    );
  }

  approvedInWindow({ team, vendor, day }) {
    const rows = this.#json(
      `select coalesce(json_agg(json_build_object('id', request_id, 'day', day, 'team', team, 'vendor', vendor, 'amount', amount, 'decision', decision) order by day, request_id), '[]')
       from desk_decisions
       where decision = 'approve' and team = :'team' and vendor = :'vendor' and :day - day between 0 and ${WINDOW_DAYS};`,
      { team, vendor, day },
    );
    return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
  }

  /** The outcome on record for a request, or undefined when it is not decided yet. */
  decisionOn(requestId) {
    return this.#sql(`select decision from desk_decisions where request_id = :'id';`, { id: requestId }) || undefined;
  }

  /** Record the outcome that stands for a request. Recording again replaces the earlier outcome. */
  record(request, decision) {
    this.#sql(
      `insert into desk_decisions (request_id, day, team, vendor, amount, decision)
       values (:'id', :day, :'team', :'vendor', :amount, :'decision')
       on conflict (request_id) do update set decision = excluded.decision;`,
      { id: request.id, day: request.day, team: request.team, vendor: request.vendor, amount: request.amount, decision },
    );
  }

  addPrecedent(p) {
    this.#sql(
      `begin;
       insert into desk_precedents (id, title, rule, reason, set_by, request_id, day, replaces, memory_id)
       values (:'id', :'title', :'rule', :'reason', :'by', :'request', :day, nullif(:'replaces', ''), :'memory_id');
       update desk_precedents set replaced_by = :'id' where id = nullif(:'replaces', '');
       commit;`,
      { id: p.id, title: p.title, rule: p.rule, reason: p.reason, by: p.by, request: p.request, day: p.day, replaces: p.replaces, memory_id: p.memory_id },
    );
  }

  /** Ids of the precedents that have not been replaced. */
  precedentsInForce() {
    return this.#json(`select coalesce(json_agg(id order by id), '[]') from desk_precedents where replaced_by is null;`);
  }

  precedent(id) {
    return this.#json(`select row_to_json(p) from desk_precedents p where id = :'id';`, { id }) ?? undefined;
  }

  /** The id the next precedent gets: one after the highest on record. */
  nextPrecedentId() {
    const next = this.#sql(`select coalesce(max(substring(id from 3)::int), 0) + 1 from desk_precedents;`);
    return `P-${next.padStart(3, '0')}`;
  }

  /** Budget left per team, for comparing two ledgers. */
  get left() {
    return this.#json(
      `select json_object_agg(b.team, b.budget - coalesce((select sum(amount) from desk_decisions d where d.team = b.team and d.decision = 'approve'), 0)) from desk_budgets b;`,
    );
  }
}

/**
 * Connection to the project's Meko Cloud database: ids from config/cloud.local.json,
 * password from MEKO_AMP_PASSWORD or the macOS Keychain (never from a file).
 */
export function cloudConnection(config) {
  const password =
    process.env.MEKO_AMP_PASSWORD ||
    execFileSync('security', ['find-generic-password', '-s', 'meko-amp', '-a', 'cloud_admin', '-w'], { encoding: 'utf8' }).trim();
  return { host: config.amp.host, port: config.amp.port, user: config.amp.user, database: config.amp.database, password };
}
