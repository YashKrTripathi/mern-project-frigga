/**
 * Provider capability probe - run with: node scripts/check-provider.mjs
 *
 * WHY this exists instead of guessing: the ingestion pipeline needs an embeddings
 * endpoint that answers with exactly 1536 dimensions (docs/atlas-vector-search-index.json
 * is built at that width), and the agent needs a chat model that accepts function
 * tools. Both are properties of the gateway, not of this code, so they are checked
 * against the gateway rather than assumed.
 *
 * Secrets: the key is read from .env here and only ever reported as its length.
 * Every printed string is passed through mask(), so a provider error body that
 * echoes the request cannot leak the key into the terminal or into a log file.
 */
import { config } from 'dotenv';
config({ quiet: true });

const KEY = (process.env.OPENAI_API_KEY ?? '').trim();
const BASE = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').trim().replace(/\/+$/, '');

function mask(text) {
  if (!KEY) return String(text);
  return String(text).split(KEY).join('[key]');
}

function line(label, value) {
  console.log(mask(`${label}${value}`));
}

async function call(path, body) {
  const started = process.hrtime.bigint();
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000)
    });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON body: keep the raw text */ }
    return { status: res.status, ms, json, raw: text.slice(0, 400) };
  } catch (error) {
    return { status: 0, ms: 0, json: null, raw: `${error.name}: ${error.message}` };
  }
}

if (KEY.length < 20) {
  line('FAIL  ', 'OPENAI_API_KEY missing or shorter than 20 characters - set it in server/.env');
  process.exit(1);
}

line('base  ', BASE);
line('key   ', `read from .env (length ${KEY.length})`);

const chatModel = (process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini').trim();
const embedModel = (process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small').trim();

/* ---------------------------------------------------------------- 1. model list */
const models = await call('/models');
line('models', `GET /models -> HTTP ${models.status} (${models.ms.toFixed(0)} ms)`);
const ids = Array.isArray(models.json?.data) ? models.json.data.map((m) => m?.id).filter(Boolean) : [];
if (ids.length > 0) {
  line('      ', `${ids.length} model ids returned`);
  line('      ', 'embedding-looking: ' + (ids.filter((id) => /embed/i.test(id)).join(', ') || 'NONE'));
  line('      ', 'chat-looking     : ' + (ids.filter((id) => !/embed/i.test(id)).slice(0, 25).join(', ') || 'NONE'));
} else if (models.status !== 200) {
  line('      ', 'body: ' + (models.json?.error?.message ?? models.raw));
}

/* ------------------------------------------------------------------- 2. chat */
const chat = await call('/chat/completions', {
  model: chatModel,
  messages: [{ role: 'user', content: 'Reply with exactly: ok' }],
  max_tokens: 8,
  temperature: 0
});
const chatText = chat.json?.choices?.[0]?.message?.content ?? '';
line('chat  ', `model "${chatModel}" -> HTTP ${chat.status} (${chat.ms.toFixed(0)} ms) content="${chatText.trim().slice(0, 40)}"`);
if (chat.status !== 200) line('      ', 'body: ' + (chat.json?.error?.message ?? chat.raw));

/* ------------------------------------------------- 3. chat with a function tool */
const toolCall = await call('/chat/completions', {
  model: chatModel,
  messages: [
    { role: 'system', content: 'You must call the list_files tool. Never answer in prose.' },
    { role: 'user', content: 'Which files are indexed?' }
  ],
  tools: [{ type: 'function', function: { name: 'list_files', description: 'List indexed files.', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
  tool_choice: 'auto',
  max_tokens: 64
});
const called = toolCall.json?.choices?.[0]?.message?.tool_calls?.[0]?.function?.name ?? 'no tool call';
line('tools ', `function calling -> HTTP ${toolCall.status} asked for "${toolCall.status === 200 ? 'list_files' : '-'}", model called "${called}"`);
if (toolCall.status !== 200) line('      ', 'body: ' + (toolCall.json?.error?.message ?? toolCall.raw));

/* ------------------------------------------------------------- 4. embeddings */
const candidates = [embedModel, ...ids.filter((id) => /embed/i.test(id))].filter((m, i, a) => a.indexOf(m) === i).slice(0, 6);

for (const model of candidates) {
  // The pipeline sends `dimensions` (OpenAI's text-embedding-3 knob). A gateway that
  // ignores or rejects it still has to answer at 1536, or the Atlas index is unusable.
  const withDims = await call('/embeddings', { model, input: ['hello world'], dimensions: 1536 });
  const withLen = withDims.json?.data?.[0]?.embedding?.length ?? 0;
  line('embed ', `"${model}" with dimensions=1536 -> HTTP ${withDims.status}, ${withLen} dims`);
  if (withDims.status !== 200) {
    const noDims = await call('/embeddings', { model, input: ['hello world'] });
    const plainLen = noDims.json?.data?.[0]?.embedding?.length ?? 0;
    line('      ', `without dimensions -> HTTP ${noDims.status}, ${plainLen} dims :: ${noDims.json?.error?.message ?? withDims.raw}`);
  }
}

line('done  ', 'nothing here wrote your key anywhere; safe to paste this output');
