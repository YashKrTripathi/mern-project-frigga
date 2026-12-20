import OpenAI from 'openai';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { HttpError } from '../utils/httpError.js';
import { EMBEDDING_DIMENSIONS } from '../models/CodeChunk.js';

/**
 * Batched embeddings with bounded retries (quality + R2 + R5).
 *
 * WHY batches of 100: one request per chunk would make a mid-size repository take
 * thousands of round trips and hit the per-minute token ceiling immediately.
 *
 * WHY the dimension check: text-embedding-3-small answers with a `dimensions`
 * parameter. If the code and the Atlas index disagree about the width, every
 * $vectorSearch call fails with an opaque server error - so the width is asserted
 * here, at the point where the mistake is created, and named in the error.
 */

/** Resolved from OPENAI_EMBEDDING_MODEL; must stay 1536-wide to match the Atlas vector index. */
export const EMBEDDING_MODEL = env.OPENAI_EMBEDDING_MODEL;
export const EMBEDDING_BATCH_SIZE = 100;
export const EMBEDDING_MAX_RETRIES = 4;
export const EMBEDDING_RETRY_BASE_MS = 400;
export const EMBEDDING_MAX_INPUT_CHARS = 8_000;

export interface EmbeddingResponse {
  readonly data: ReadonlyArray<{ readonly embedding: number[] }>;
}

/** Narrow seam so tests can run the batching/retry logic with no network (R8: no mocks of internals). */
export interface EmbeddingClient {
  create(params: { readonly model: string; readonly input: readonly string[]; readonly dimensions: number }): Promise<EmbeddingResponse>;
}

let sharedClient: EmbeddingClient | undefined;

export function embeddingClient(): EmbeddingClient {
  if (sharedClient) return sharedClient;
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY, baseURL: env.OPENAI_BASE_URL, timeout: 60_000, maxRetries: 0 });
  sharedClient = {
    create: async (params) => openai.embeddings.create({ model: params.model, input: [...params.input], dimensions: params.dimensions })
  };
  return sharedClient;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Control characters break the JSON encoder and null-terminated parsers upstream. */
export function sanitizeEmbeddingInput(text: string): string {
  // WHY \x escapes and not literal control characters: a raw NUL in a source file is
  // invisible, breaks editors and makes the file "binary" to tooling.
  return text.replace(/[\x00-\x1f]/g, '').slice(0, EMBEDDING_MAX_INPUT_CHARS);
}

function statusOf(error: unknown): number {
  return typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: unknown }).status) : 0;
}

function retryable(error: unknown): boolean {
  const status = statusOf(error);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return status === 0; // network/timeout style failures carry no HTTP status
}

async function createBatch(input: readonly string[], client: EmbeddingClient): Promise<number[][]> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= EMBEDDING_MAX_RETRIES; attempt += 1) {
    try {
      const response = await client.create({ model: EMBEDDING_MODEL, input, dimensions: EMBEDDING_DIMENSIONS });
      const vectors = response.data.map((item) => item.embedding);
      if (vectors.length !== input.length) {
        throw new HttpError(502, 'EMBEDDING_COUNT_MISMATCH', 'Embedding provider returned a different number of vectors than inputs.');
      }
      for (const vector of vectors) {
        if (vector.length !== EMBEDDING_DIMENSIONS) {
          throw new HttpError(
            502,
            'EMBEDDING_DIMENSION_MISMATCH',
            `Expected ${EMBEDDING_DIMENSIONS} dimensions from ${EMBEDDING_MODEL}, received ${vector.length}. The Atlas vector index must match this width.`
          );
        }
      }
      return vectors;
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError) throw error;
      const status = statusOf(error);
      if (status === 401 || status === 403) {
        // Refused credentials fail identically on every retry, so the loop stops here and
        // names the cause. The provider's own error text stays in the log, never in the
        // response (R10).
        logger.error({ status, model: EMBEDDING_MODEL, baseUrl: env.OPENAI_BASE_URL }, 'embedding provider refused this key for the model');
        throw new HttpError(
          502,
          'EMBEDDING_PROVIDER_REJECTED',
          `This API key is not allowed to use the embedding model "${EMBEDDING_MODEL}". The chat model works, but embeddings are a separate permission - ask the provider to enable one for the key.`
        );
      }
      if (!retryable(error) || attempt === EMBEDDING_MAX_RETRIES) break;
      const wait = EMBEDDING_RETRY_BASE_MS * 2 ** (attempt - 1);
      logger.warn({ attempt, retryInMs: wait }, 'embedding batch failed, retrying');
      await delay(wait);
    }
  }
  const status = statusOf(lastError);
  logger.error({ err: lastError, status, model: EMBEDDING_MODEL }, 'embedding batch permanently failed');
  // WHY the status and model name in the user-facing string: "could not reach the provider"
  // sent people to check their network when the real answer was usually the HTTP status -
  // 429 (the gateway is throttling), 5xx (it is down), 404 (this key has no such model) or
  // no status at all (connection refused). A number and a model name leak nothing; the
  // provider's own error body stays in the log, where the key could hide (R10).
  const why = status === 0 ? 'the connection to the provider failed' : `the provider answered HTTP ${String(status)}`;
  throw new HttpError(502, 'EMBEDDING_FAILED', `Embedding failed while indexing: ${why} from model "${EMBEDDING_MODEL}". Try again in a minute.`);
}

/** Embed a list of texts, preserving input order in the output. */
export async function embedTexts(texts: readonly string[], client: EmbeddingClient = embeddingClient()): Promise<number[][]> {
  if (texts.length === 0) return [];
  const sanitized = texts.map(sanitizeEmbeddingInput);
  const vectors: number[][] = [];
  for (let start = 0; start < sanitized.length; start += EMBEDDING_BATCH_SIZE) {
    const batch = sanitized.slice(start, start + EMBEDDING_BATCH_SIZE);
    const batchVectors = await createBatch(batch, client);
    vectors.push(...batchVectors);
    logger.debug({ embedded: vectors.length, of: sanitized.length }, 'embedding progress');
  }
  return vectors;
}

export async function embedQuery(query: string, client: EmbeddingClient = embeddingClient()): Promise<number[]> {
  const [vector] = await embedTexts([query], client);
  if (!vector) throw new HttpError(502, 'EMBEDDING_FAILED', 'Embedding provider returned no vector for the question.');
  return vector;
}
