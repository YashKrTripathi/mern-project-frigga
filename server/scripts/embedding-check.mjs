/**
 * Is the embedding model actually usable right now?
 *
 * Why this exists: when indexing dies with `EMBEDDING_FAILED`, the app can only say what
 * the provider answered (HTTP 502, 429, 404…) - not whether the model name in `.env` is
 * one the gateway really serves. This asks the gateway the two questions that separate
 * "it is busy" from "this key has no embedding model", in about two seconds and with no
 * ingestion spent.
 *
 * Run it from anywhere:  node server/scripts/embedding-check.mjs
 *
 * SECURITY: it reads server/.env itself and prints no key, no header and no length. The
 * key only ever goes into one Authorization header, to the base URL already in .env.
 */
import { readFileSync } from 'node:fs';
import { config } from 'dotenv';

config({ path: new URL('../.env', import.meta.url), quiet: true });

const base = (process.env.OPENAI_BASE_URL ?? '').replace(/\/$/, '');
const key = process.env.OPENAI_API_KEY ?? '';
const model = process.env.OPENAI_EMBEDDING_MODEL ?? '';

if (!base || !key) {
  console.log('No OPENAI_BASE_URL / OPENAI_API_KEY found in server/.env - nothing to check.');
  process.exit(1);
}

console.log(`gateway: ${base}`);
console.log(`embedding model in .env: ${model || '(not set)'}`);

/** One request, reported as status + the first line of the provider's own message. */
async function probe(label, path, init) {
  try {
    const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
    const body = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300);
    console.log(`${label}: HTTP ${String(response.status)}  ${body}`);
    return response.status;
  } catch (error) {
    console.log(`${label}: ${error instanceof Error ? error.name : 'failed'} - ${String(error).slice(0, 200)}`);
    return 0;
  }
}

const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };

/** The model names this key can see, whatever shape the gateway returns them in. */
async function listModels(baseUrl, authHeaders) {
  const response = await fetch(`${baseUrl}/models`, { headers: authHeaders, signal: AbortSignal.timeout(30_000) });
  const body = await response.json();
  const rows = Array.isArray(body) ? body : (body.data ?? body.models ?? []);
  return rows.map((row) => (typeof row === 'string' ? row : String(row.id ?? row.name ?? ''))).filter(Boolean);
}

const listed = await probe('GET /models', '/models', { headers });
if (listed === 200) {
  // Name the models instead of dumping JSON, then answer the one question that matters.
  try {
    const names = (await listModels(base, headers)).sort();
    console.log(`models this key may use (${String(names.length)}): ${names.join(', ')}`);
    console.log(names.includes(model) ? `  -> "${model}" IS offered.` : `  -> "${model}" is NOT in that list - fix .env or ask for it to be enabled.`);
  } catch {
    /* the raw body was already printed above; nothing to add */
  }
}

/**
 * Embeddings, reported the way the app needs them: status, the provider's own words, and the
 * WIDTH of the vector it gave back - because the Atlas $vectorSearch index is 1536-wide and a
 * 200 from a 1024-wide model is a different problem from a 502.
 */
async function probeEmbeddings(label, body) {
  try {
    const response = await fetch(`${base}/embeddings`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const text = (await response.text()).replace(/\s+/g, ' ').trim();
    let width = 'no vector';
    try {
      const vector = JSON.parse(text)?.data?.[0]?.embedding;
      if (Array.isArray(vector)) width = `vector width ${String(vector.length)}`;
    } catch {
      /* not JSON; the raw first line below is the more useful half anyway */
    }
    console.log(`${label}: HTTP ${String(response.status)}  [${width}]  ${text.slice(0, 200)}`);
    return response.status;
  } catch (error) {
    console.log(`${label}: ${error instanceof Error ? error.name : 'failed'}`);
    return 0;
  }
}

// The same one-string request in the four shapes a gateway might expect. Our app always sends
// `dimensions: 1536`, which is only meaningful to OpenAI's text-embedding-3 family - a gateway
// serving a different backend can choke on it and answer 502. If one of the no-`dimensions`
// lines below succeeds, the fix is in this app (stop sending it), not at the college.
const input = 'RepoSense self check';
const shapes = [
  ['input array + dimensions 1536 (what the app sends)', { model, input: [input], dimensions: 1536 }],
  ['input array, no dimensions', { model, input: [input] }],
  ['input string, no dimensions', { model, input }],
  ['input string + dimensions 1536', { model, input, dimensions: 1536 }]
];
for (const [label, body] of shapes) {
  await probeEmbeddings(`POST /embeddings - ${label}`, body);
}

// Chat on the same key, to show the failure is embeddings-specific and not the key dying.
const chatModel = process.env.OPENAI_CHAT_MODEL ?? '';
if (chatModel) {
  await probe('POST /chat/completions (1 tiny message)', '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: chatModel, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], max_tokens: 5 })
  });
}

console.log('\nHow to read it:');
console.log('  every line 502 with the same body -> college-side: the embedding upstream is down. Nothing in this app can fix it.');
console.log('  a no-dimensions line 200          -> the gateway cannot handle `dimensions`; the app must stop sending it. Tell me which line worked.');
console.log('  a 200 whose width is NOT 1536     -> the model is a different size than the Atlas index; the index has to be rebuilt at that width.');
console.log('  chat 200 while embeddings 502     -> the key is fine; only the embedding route is broken (say this to the college - it is the useful detail).');
