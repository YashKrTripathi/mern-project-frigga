import 'dotenv/config';
import { z } from 'zod';

/**
 * Startup configuration gate (R5, R10).
 *
 * WHY: a missing OPENAI_API_KEY or MONGODB_URI must stop the process before it
 * serves a single request. Failing here turns a confusing 500 in production into
 * a one-line message in the boot log. Secrets are validated for presence/shape
 * only and are never logged.
 */

/** Comma-separated origin allowlist, e.g. "http://localhost:5173,https://app.example.com". */
const originAllowlist = z
  .string()
  .min(1, 'CLIENT_ORIGIN is required (comma-separated list of allowed browser origins)')
  // The default is declared on the string stage, before the split, because in Zod 4
  // `.default()` is typed against the output of the stage it sits on (after `.transform()`
  // that would be `string[]`). Same behaviour either way: the default is an environment
  // value, so it goes through the same split/trim/validate path as one written in .env.
  .default('http://localhost:5173')
  .transform((raw) => raw.split(',').map((origin) => origin.trim()).filter((origin) => origin.length > 0))
  .refine((origins) => origins.length > 0, 'CLIENT_ORIGIN must contain at least one origin')
  .superRefine((origins, ctx) => {
    for (const origin of origins) {
      if (!/^https?:\/\/[^\s]+$/i.test(origin)) {
        ctx.addIssue({ code: 'custom', message: `CLIENT_ORIGIN entry "${origin}" is not an http(s) origin` });
      }
    }
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().trim().min(12, 'MONGODB_URI is required - paste your MongoDB Atlas connection string'),
  OPENAI_API_KEY: z.string().trim().min(20, 'OPENAI_API_KEY is required - server-side only, never exposed to the client (R5)'),
  /**
   * Provider endpoint and model names.
   *
   * WHY these are configurable instead of hardcoded: the key is a secret and the
   * endpoint is an environment fact, so neither belongs in source. Defaults are the
   * OpenAI values, so an .env that says nothing about them behaves exactly as before.
   * OPENAI_BASE_URL must be the versioned root the SDK appends paths to, e.g.
   * "https://gateway.example.com/v1" - not the full "/chat/completions" URL.
   * `z.url().trim()` is the Zod 4 form of the old `z.string().trim().url()`; checked on
   * Zod 4.6.7 that .trim() still runs before the url check, so a value padded with spaces
   * by an .env file parses instead of stopping the boot.
   */
  OPENAI_BASE_URL: z.url().trim().default('https://api.openai.com/v1'),
  OPENAI_CHAT_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  /**
   * The embedding model may be swapped only for another 1536-wide one: the Atlas
   * vector index (docs/atlas-vector-search-index.json) is built at that width, and
   * embedder.ts asserts it on every response, so a wider/narrower model fails loudly
   * at the first batch instead of poisoning the index.
   */
  OPENAI_EMBEDDING_MODEL: z.string().trim().min(1).default('text-embedding-3-small'),
  CLIENT_ORIGIN: originAllowlist,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Rate limits are tunable so ops can tighten them and so tests can exercise the 429 path (R5). */
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100000).default(30),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  INGEST_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100000).default(5),
  INGEST_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(86400000).default(3600000),
  /** Scratch space for the ingestion pipeline; kept out of git via .gitignore. */
  INGEST_TMP_DIR: z.string().min(1).default('.reposense-tmp'),
  /**
   * How many proxy hops sit in front of this process (R5, R10).
   *
   * WHY a count and not `trust proxy = true`: `true` trusts every address in
   * `X-Forwarded-For`, so any client can pick the bucket the rate limiter puts it in.
   * A number trusts only that many hops counted from the right, which is what an
   * nginx/Caddy/PaaS front door actually is. 0 (the default) keeps today's behaviour:
   * `req.ip` is the socket address, nothing else is believed.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  /** Hard ceiling on how much of one file read_file may return to the model. */
  READ_FILE_MAX_BYTES: z.coerce.number().int().min(1024).max(1048576).default(163840)
});

function formatIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`).join('\n');
}

function loadEnv(): z.infer<typeof envSchema> {
  const result = envSchema.safeParse(process.env);
  if (result.success) return result.data;
  throw new Error(`Invalid environment configuration - fix .env and restart:\n${formatIssues(result.error)}`);
}

export const env: z.infer<typeof envSchema> = loadEnv();

export const isProduction: boolean = env.NODE_ENV === 'production';
export const isTest: boolean = env.NODE_ENV === 'test';

/** Mask a secret for log lines: never prints the value, only its shape. */
export function describeSecret(value: string): string {
  return `set (length ${value.length})`;
}
