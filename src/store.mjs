// What the desk keeps in Meko, and how agents hand work to each other through it.
//
// Meko facts this file is built on (see docs/MEKO.md):
//  - a conversation belongs to the agent that created it, so each agent keeps its own thread per request;
//  - the same session id always opens the same thread, so the next agent can open the earlier
//    agent's thread for the request and read its last turn: the reasoning, and where its sheet is;
//  - an artifact comes back whole by its hash, so the full work sheet travels as an artifact;
//  - memories are shared between the agents: each step also leaves a short note in words,
//    which is what later requests find when they look for similar earlier decisions.
import { createHash } from 'node:crypto';

export const DESK = 'approval-desk';
/** Who does each step of a request. The finance lead is a person. */
export const WHO = { intake: 'intake-agent', policy: 'policy-agent', decision: 'decision-agent', review: 'finance-lead', outcome: DESK };
/** What the desk itself writes to memory: a step note, or the precedent recorded at a person's review. */
const OUR_MEMORY = /^(\[REQ-\d+\] (intake|policy|decision|review|outcome): |Precedent P-\d{3}, in force from day \d+\. )/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Store {
  constructor(meko, datapackId) {
    this.meko = meko;
    this.datapack_id = datapackId;
    this.usage = { searches: 0, messages: 0, token_records: 0 };
  }

  /** Create a datapack for the desk and return a Store on it. */
  static async create(meko, name) {
    const boot = await meko.call('conversation_create', { agent_id: DESK, title: `${name} setup` });
    const dp = await meko.call('datapack_create', { name, conversation_id: boot.id });
    return new Store(meko, dp.datapack_id);
  }

  #args(conversationId, extra) {
    return { datapack_id: this.datapack_id, conversation_id: conversationId, ...extra };
  }

  /** Open (or reopen) an agent's own thread for a request. The same session id gives the same thread. */
  async thread(agent, requestId, title = `${requestId} ${agent}`) {
    const c = await this.meko.call('conversation_create', {
      agent_id: agent,
      session_id: agent === DESK ? requestId : `${requestId}/${agent}`,
      datapack_id: this.datapack_id,
      title,
    });
    return c.id;
  }

  /**
   * Save one agent turn with its reasoning and plan: this is what Meko shows as the decision trace.
   * The seed makes the same turn saved twice (a call repeated after a lost connection) one message, not two.
   */
  async turn(agent, threadId, { input, output, reasoning, plan, metadata }) {
    this.usage.messages++;
    const seed = createHash('sha256').update(`${threadId}|${JSON.stringify(metadata ?? {})}|${output}`).digest('hex');
    const r = await this.meko.call('conversation_add_message', this.#args(threadId, { agent_id: agent, input, output, reasoning, plan, metadata, seed }));
    return r.message_id;
  }

  /** The turns of a thread. A thread opened a moment ago may not be readable yet on Meko Cloud: it has no turns either way. */
  async readThread(agent, threadId) {
    try {
      const c = await this.meko.call('conversation_get', this.#args(threadId, { agent_id: agent, include_messages: true }));
      return c.messages ?? [];
    } catch (e) {
      if (e.code === 'not_found') return [];
      throw e;
    }
  }

  async putSheet(agent, threadId, filename, sheet) {
    const bytes = Buffer.from(JSON.stringify(sheet, null, 2));
    const r = await this.meko.call('artifact_put', this.#args(threadId, { agent_id: agent, filename, content_base64: bytes.toString('base64'), content_type: 'application/json' }));
    return r.content_hash;
  }

  async getSheet(agent, threadId, hash) {
    const r = await this.meko.call('artifact_get', this.#args(threadId, { agent_id: agent, content_hash: hash }));
    return JSON.parse(Buffer.from(r.content_base64, 'base64').toString('utf8'));
  }

  /**
   * Keep a generated document (the audit report) in Meko: the file as an artifact, and a turn in the desk's
   * audit thread that says what it covers and where it is, so anyone with the datapack can fetch it later.
   */
  async fileReport(filename, text, covers) {
    const thread = await this.thread(DESK, 'audit', 'Audit reports');
    const r = await this.meko.call('artifact_put', this.#args(thread, { agent_id: DESK, filename, content_base64: Buffer.from(text).toString('base64'), content_type: 'text/markdown' }));
    const message_id = await this.turn(DESK, thread, {
      input: `Write the audit report for ${covers}.`,
      output: `Audit report for ${covers} stored as artifact ${r.content_hash} (${filename}).`,
      reasoning: 'The report is built only from the case files read back from Meko: every stored turn, work sheet, review and outcome. Nothing is taken from the run that made the decisions.',
      plan: ['read every case file back from Meko', 'build the report', 'store it as an artifact'],
      metadata: { kind: 'audit report', artifact: r.content_hash, filename },
    });
    return { hash: r.content_hash, thread, message_id };
  }

  /** The audit reports filed in this datapack, oldest first: what each covers and its artifact hash. */
  async reports() {
    const thread = await this.thread(DESK, 'audit', 'Audit reports');
    return (await this.readThread(DESK, thread)).filter((t) => meta(t).kind === 'audit report').map((t) => ({ hash: meta(t).artifact, filename: meta(t).filename, said: t.output, at: t.created_at ?? null }));
  }

  async readReport(hash) {
    const thread = await this.thread(DESK, 'audit', 'Audit reports');
    const r = await this.meko.call('artifact_get', this.#args(thread, { agent_id: DESK, content_hash: hash }));
    return Buffer.from(r.content_base64, 'base64').toString('utf8');
  }

  /**
   * Record a finished step in Meko, in three parts:
   *  the full work sheet as an artifact; the turn with its reasoning and plan (Meko's decision trace),
   *  which also says where the sheet is; and a short note in shared memory.
   */
  async handOver({ requestId, step, summary, sheet, turn }) {
    const agent = WHO[step];
    const thread = await this.thread(agent, requestId);
    const hash = await this.putSheet(agent, thread, `${requestId}-${step}.json`, sheet);
    const message_id = await this.turn(agent, thread, { ...turn, metadata: { ...turn.metadata, request_id: requestId, step, sheet: hash } });
    const memory_id = await this.remember(agent, thread, `[${requestId}] ${step}: ${summary}`, { kind: 'step note', request_id: requestId, step, sheet: hash });
    return { thread, hash, message_id, memory_id };
  }

  /**
   * Pick up a step of a request: open the thread of whoever did it, read the last turn, fetch the sheet.
   * Returns null when the step is not there. With `wait`, keeps looking for a while first,
   * because Meko Cloud takes a few seconds to show a turn that was just saved.
   */
  async pickUp(reader, { requestId, step, wait = false }) {
    const owner = WHO[step];
    const thread = await this.thread(owner, requestId);
    for (let attempt = 0; ; attempt++) {
      const turns = await this.readThread(owner, thread);
      const turn = turns.findLast((t) => meta(t).step === step && meta(t).sheet);
      if (turn) return { sheet: await this.getSheet(reader, thread, meta(turn).sheet), sheet_hash: meta(turn).sheet, from: owner, thread, turn };
      if (!wait || attempt >= 30) return null;
      await sleep(1000);
    }
  }

  /** Search the knowledge base: the policy and every precedent a person has promoted. */
  async searchKnowledge(agent, threadId, query, limit = 6) {
    this.usage.searches++;
    const r = await this.meko.call('knowledgebase_search', this.#args(threadId, { agent_id: agent, query, limit }));
    return (r.results ?? []).map((c) => ({
      text: c.chunk_text,
      from_memory: c.metadata_filters?.source === 'memory' ? c.metadata_filters.memory_id : null,
      score: c.rerank_score ?? null,
    }));
  }

  /**
   * One wide search over memories, knowledge and past conversations. Also feeds Meko's own quality log.
   * Meko Cloud writes memories of its own from every saved turn (docs/MEKO.md), and they come back here
   * beside the desk's notes. `ours` marks what the desk wrote itself, so a caller can leave the rest alone.
   */
  async searchContext(agent, threadId, query, limit = 12) {
    this.usage.searches++;
    const r = await this.meko.call('context_search', this.#args(threadId, { agent_id: agent, query, limit }));
    return {
      memories: (r.results?.memory ?? []).map((m) => ({ id: m.id, text: m.memory, by: m.agent_id ?? m.metadata?.meko_agent_id, score: m.score ?? 0, ours: OUR_MEMORY.test(m.memory) })),
      match_quality: r.match_quality ?? null,
      tokens_saved_as_Meko_estimates: r.token_savings?.tokens_saved ?? null,
    };
  }

  async remember(agent, threadId, text, metadata) {
    const r = await this.meko.call('memory_add', this.#args(threadId, { agent_id: agent, text, metadata }));
    return r.results?.[0]?.id;
  }

  /**
   * A person accepts a memory into shared knowledge. One-way: Meko does not let it be edited afterwards.
   * With `findWith` (a search an agent would make for it), waits until that search returns the promoted memory,
   * because Meko Cloud indexes a promotion in the background and the next request must not be decided without it.
   */
  async promote(agent, threadId, memoryId, findWith) {
    const r = await this.meko.call('memory_promote', this.#args(threadId, { agent_id: agent, memory_ids: [memoryId] }));
    if (!r.inserted_ids?.includes(memoryId) && !r.updated_ids?.includes(memoryId)) throw new Error(`Meko did not promote memory ${memoryId}: ${JSON.stringify(r)}`);
    if (!findWith) return { waited_ms: 0 };
    const started = Date.now();
    for (let attempt = 0; attempt < 60; attempt++) {
      const found = await this.searchKnowledge(agent, threadId, findWith, 4);
      if (found.some((c) => c.from_memory === memoryId)) return { waited_ms: Date.now() - started };
      await sleep(2000);
    }
    throw new Error(`Memory ${memoryId} was promoted, but a search for "${findWith}" did not return it within two minutes`);
  }

  /** Record model tokens against a thread where Meko supports it (Meko Cloud). */
  async trackTokens(threadId, name, usage, messageId) {
    if (this.meko.target !== 'cloud' || !usage.input_tokens) return;
    this.usage.token_records++;
    await this.meko.call('track_token_usage', this.#args(threadId, {
      name,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      total_tokens: usage.input_tokens + usage.output_tokens,
      model: usage.model,
      message_id: messageId,
    }));
  }

  /** Put a document into the knowledge base and wait until it can be searched. */
  async uploadKnowledge(threadId, filename, bytes) {
    const ticket = await this.meko.call('knowledgebase_upload_document', this.#args(threadId, {
      filename,
      size: bytes.length,
      content_hash: createHash('sha256').update(bytes).digest('hex'),
      content_head_base64: bytes.subarray(0, 3072).toString('base64'),
    }));
    if (ticket.already_uploaded) return;
    const form = new FormData();
    for (const [k, v] of Object.entries(ticket.fields ?? {})) form.append(k, v);
    form.append('file', new Blob([bytes]), filename);
    const res = await fetch(ticket.url, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`knowledge upload failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    for (let i = 0; i < 60; i++) {
      const s = await this.meko.call('knowledgebase_document_status', this.#args(threadId, { document_key: ticket.key }));
      if (s.state === 'completed') return;
      if (['failed', 'abandoned', 'oversized'].includes(s.state)) throw new Error(`knowledge upload ${s.state}: ${s.message ?? ''}`);
      await sleep(1000);
    }
    throw new Error(`knowledge upload of ${filename} was still indexing after 60 s`);
  }
}

/** A stored turn's metadata as an object (Meko returns it parsed; a string is tolerated). */
function meta(turn) {
  const m = turn?.metadata;
  if (!m) return {};
  if (typeof m !== 'string') return m;
  try {
    return JSON.parse(m);
  } catch {
    return {};
  }
}
