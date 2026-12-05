// Language model access. One function shape for every model:
//   ask({ agent, system, user, input }) -> { json, usage: { input_tokens, output_tokens, cost_usd, model } }
// `input` is the structured form of what `user` says in words; only the scripted model reads it.
import { execFileSync } from 'node:child_process';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function parseJson(text) {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new SyntaxError('no JSON object in the reply');
  return JSON.parse(body.slice(start, end + 1));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One call to OpenRouter. A busy or failing server is tried three times; any other error is thrown. */
async function complete(key, body) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const res = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Precedent' },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const reply = await res.json();
        if (!reply.error) return reply;
        problem = `OpenRouter: ${JSON.stringify(reply.error).slice(0, 300)}`;
      } else {
        problem = `OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`;
        if (res.status !== 429 && res.status < 500) throw new Error(problem);
      }
    } catch (e) {
      if (e.message === problem) throw e;
      problem = `OpenRouter could not be reached: ${e.message}`;
    }
    if (attempt >= 3) throw new Error(problem);
    await sleep(attempt * 4000);
  }
}

/**
 * A model on OpenRouter. The key comes from OPENROUTER_API_KEY or the macOS Keychain.
 * `check(json)` returns what is wrong with a reply, or nothing. A reply that is not JSON or does not pass
 * the check is sent back to the model once with the complaint; a second bad reply is an error.
 */
export function openRouter(model) {
  const key =
    process.env.OPENROUTER_API_KEY ||
    execFileSync('security', ['find-generic-password', '-s', 'openrouter-api-key', '-w'], { encoding: 'utf8' }).trim();

  return async function ask({ system, user, check = () => null }) {
    const usage = { input_tokens: 0, output_tokens: 0, cost_usd: 0, model, tries: 0 };
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
    let problem;
    for (let attempt = 0; attempt < 2; attempt++) {
      const body = await complete(key, { model, temperature: 0, response_format: { type: 'json_object' }, usage: { include: true }, messages });
      usage.tries++;
      usage.input_tokens += body.usage?.prompt_tokens ?? 0;
      usage.output_tokens += body.usage?.completion_tokens ?? 0;
      usage.cost_usd += body.usage?.cost ?? 0;
      const text = body.choices?.[0]?.message?.content ?? '';
      try {
        const json = parseJson(text);
        problem = check(json);
        if (!problem) return { json, usage };
      } catch (e) {
        problem = e.message; // a model sometimes wraps or cuts its JSON
      }
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: `That reply cannot be used: ${problem}. Reply again with the complete JSON object and nothing else.` });
    }
    throw new Error(`${model} gave an unusable reply twice: ${problem}`);
  };
}

/** A model replaced by plain functions, one per agent. Costs nothing; used by the tests. */
export function scripted(byAgent) {
  return async function ask({ agent, input, check = () => null }) {
    const fn = byAgent[agent];
    if (!fn) throw new Error(`scripted model has no answer for agent "${agent}"`);
    const json = fn(input);
    const problem = check(json);
    if (problem) throw new Error(`scripted model, ${agent}: ${problem}`);
    return { json, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, model: 'scripted' } };
  };
}
