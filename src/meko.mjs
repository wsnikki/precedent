// Meko client: MCP tool calls over HTTP (JSON-RPC), no dependencies.
// One switch, MEKO_TARGET, picks the local open-source Meko or Meko Cloud.
import { execFileSync } from 'node:child_process';

const TARGETS = {
  local: {
    url: 'http://127.0.0.1:7777/mcp',
    // The local server's client token; printed by `meko token`.
    token: () => execFileSync('meko', ['token'], { encoding: 'utf8' }).trim(),
  },
  cloud: {
    url: 'https://mcp.mekodata.ai/mcp',
    // The account API key is kept in the macOS Keychain, never in files.
    token: () =>
      process.env.MEKO_API_KEY ||
      execFileSync('security', ['find-generic-password', '-s', 'meko', '-a', 'api', '-w'], { encoding: 'utf8' }).trim(),
  },
};

export class MekoError extends Error {
  constructor(tool, code, detail) {
    super(`${tool}: ${code}${detail ? ` (${detail})` : ''}`);
    this.name = 'MekoError';
    this.tool = tool;
    this.code = code;
  }
}

export class Meko {
  #token;
  #nextId = 1;

  constructor({ url, token, target }) {
    this.url = url;
    this.target = target;
    this.#token = token;
  }

  static connect(target = process.env.MEKO_TARGET || 'local') {
    const t = TARGETS[target];
    if (!t) throw new Error(`MEKO_TARGET must be one of ${Object.keys(TARGETS).join(', ')}; got "${target}"`);
    return new Meko({ url: t.url, token: t.token(), target });
  }

  /** One JSON-RPC call. A dropped connection or a busy server is tried three times; anything else is thrown at once. */
  async #rpc(method, params) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(this.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.#token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'User-Agent': 'precedent/0.1',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: this.#nextId++, method, params }),
        });
      } catch (e) {
        // Nothing listening (no local Meko running) is not worth waiting for.
        if (attempt >= 3 || e.cause?.code === 'ECONNREFUSED') throw new MekoError(params?.name ?? method, 'unreachable', e.cause?.code ?? e.message);
      }
      if (res && (res.ok || (res.status !== 429 && res.status < 500) || attempt >= 3)) {
        if (!res.ok) throw new MekoError(params?.name ?? method, `http_${res.status}`, await res.text());
        const text = await res.text();
        // Meko Cloud may answer as a one-event stream; the local server answers plain JSON.
        const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data:'))?.slice(5);
        const body = JSON.parse(json);
        if (body.error) throw new MekoError(method, body.error.code, body.error.message);
        return body.result;
      }
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }

  async tools() {
    const { tools } = await this.#rpc('tools/list', {});
    return tools.map((t) => t.name);
  }

  /** Call one Meko tool. Returns the parsed reply; throws MekoError on a tool or transport error. */
  async call(tool, args = {}) {
    // Meko Cloud takes `metadata` only as a JSON string; the local server takes either.
    if (args.metadata && typeof args.metadata === 'object') args = { ...args, metadata: JSON.stringify(args.metadata) };
    const result = await this.#rpc('tools/call', { name: tool, arguments: args });
    const text = result.content?.[0]?.text ?? '';
    let reply;
    try {
      reply = JSON.parse(text);
    } catch {
      if (result.isError || /^Error:/.test(text)) throw new MekoError(tool, 'tool_error', text);
      return text;
    }
    // Meko reports errors a caller can act on in-band: {error, detail}.
    if (reply && typeof reply === 'object' && typeof reply.error === 'string') {
      throw new MekoError(tool, reply.error, typeof reply.detail === 'string' ? reply.detail : JSON.stringify(reply.detail));
    }
    return reply;
  }
}
