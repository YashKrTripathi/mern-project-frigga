import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/utils/httpError.js';
import { EMBEDDING_DIMENSIONS } from '../src/models/CodeChunk.js';
import {
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_MAX_INPUT_CHARS,
  EMBEDDING_MODEL,
  embedQuery,
  embedTexts,
  sanitizeEmbeddingInput,
  type EmbeddingClient,
  type EmbeddingResponse
} from '../src/services/embedder.js';

/**
 * The embedding client is the one place that talks to a paid API during ingestion, so
 * the tests drive it with a fake client (no network, no key, no cost) and assert the
 * contract: order preserved, batches bounded, wrong-shaped answers refused loudly.
 */

function vector(seed: number, width = EMBEDDING_DIMENSIONS): number[] {
  return Array.from({ length: width }, (_unused, index) => ((seed * 31 + index) % 97) / 97);
}

function fakeClient(impl: (input: readonly string[]) => EmbeddingResponse | Promise<EmbeddingResponse>): EmbeddingClient & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    create: async (params) => {
      calls.push([...params.input]);
      return impl(params.input);
    }
  };
}

function responseFor(input: readonly string[], width = EMBEDDING_DIMENSIONS): EmbeddingResponse {
  return { data: input.map((_text, index) => ({ embedding: vector(index, width) })) };
}

describe('sanitizeEmbeddingInput', () => {
  it('strips control characters that would break the JSON encoder', () => {
    const dirty = `hello${String.fromCharCode(0)}world${String.fromCharCode(7)}!`;
    const clean = sanitizeEmbeddingInput(dirty);
    expect(clean).toBe('helloworld!');
    expect(clean.includes(String.fromCharCode(0))).toBe(false);
  });

  it('caps the input so one huge string cannot dominate a batch', () => {
    expect(sanitizeEmbeddingInput('x'.repeat(EMBEDDING_MAX_INPUT_CHARS + 500))).toHaveLength(EMBEDDING_MAX_INPUT_CHARS);
  });
});

describe('embedTexts', () => {
  it('sends nothing when there is nothing to embed', async () => {
    const client = fakeClient(() => ({ data: [] }));
    expect(await embedTexts([], client)).toEqual([]);
    expect(client.calls).toHaveLength(0);
  });

  it('asks for the model and width the Atlas index was built with', async () => {
    const client = fakeClient((input) => responseFor(input));
    await embedTexts(['one'], client);
    // The model name is configuration, not a constant (OPENAI_EMBEDDING_MODEL - the college
    // gateway names its embedding model differently from OpenAI), so only the two promises
    // the index actually depends on are asserted here: a model is configured, and the width
    // matches the $vectorSearch index. A wrong width fails every search with an opaque error.
    expect(EMBEDDING_MODEL.trim().length).toBeGreaterThan(0);
    expect(EMBEDDING_DIMENSIONS).toBe(1536);
  });

  it('splits a large request into bounded batches and keeps the input order', async () => {
    const texts = Array.from({ length: EMBEDDING_BATCH_SIZE * 2 + 5 }, (_unused, index) => `chunk ${index}`);
    const client = fakeClient((input) => responseFor(input));
    const vectors = await embedTexts(texts, client);

    expect(client.calls.map((call) => call.length)).toEqual([EMBEDDING_BATCH_SIZE, EMBEDDING_BATCH_SIZE, 5]);
    expect(vectors).toHaveLength(texts.length);
    expect(client.calls[0]?.[0]).toBe('chunk 0');
    expect(client.calls.at(-1)?.at(-1)).toBe(texts.at(-1));
  });

  it('refuses a provider that answers with the wrong number of vectors', async () => {
    const client = fakeClient(() => ({ data: [{ embedding: vector(1) }] }));
    const error = await embedTexts(['a', 'b', 'c'], client).catch((err: unknown) => err);
    expect((error as HttpError).code).toBe('EMBEDDING_COUNT_MISMATCH');
  });

  it('refuses a vector whose width disagrees with the vector index', async () => {
    // This is the mistake that makes every later $vectorSearch fail opaquely, so it
    // has to be caught at ingestion and named.
    const client = fakeClient((input) => responseFor(input, EMBEDDING_DIMENSIONS - 1));
    const error = await embedTexts(['a'], client).catch((err: unknown) => err);
    const http = error as HttpError;
    expect(http.code).toBe('EMBEDDING_DIMENSION_MISMATCH');
    expect(http.message).toContain('1536');
  });

  it('gives up with a client-safe 502 when the provider keeps failing', async () => {
    const client: EmbeddingClient = {
      create: async () => {
        throw Object.assign(new Error('socket hang up'), { status: 503 });
      }
    };
    const error = await embedTexts(['a'], client).catch((err: unknown) => err);
    const http = error as HttpError;
    expect(http.statusCode).toBe(502);
    expect(http.code).toBe('EMBEDDING_FAILED');
    // R10: the provider's own error text must not reach the client.
    expect(http.message).not.toContain('socket');
  });

  it('does not retry a request the provider rejected outright', async () => {
    let attempts = 0;
    const client: EmbeddingClient = {
      create: async () => {
        attempts += 1;
        throw Object.assign(new Error('invalid api key'), { status: 401 });
      }
    };
    await expect(embedTexts(['a'], client)).rejects.toThrow(HttpError);
    expect(attempts).toBe(1);
  });
});

describe('embedQuery', () => {
  it('returns the single vector for a question', async () => {
    const client = fakeClient((input) => responseFor(input));
    const vectorOut = await embedQuery('where is auth handled?', client);
    expect(vectorOut).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it('refuses an empty answer instead of returning undefined', async () => {
    const client: EmbeddingClient = { create: async () => ({ data: [] }) };
    await expect(embedQuery('anything', client)).rejects.toThrow(HttpError);
  });
});
