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
  .transform((raw) => raw.split(',').map((origin) => origin.trim()).filter((origin) => origin.length > 0))
  .refine((origins) => origins.length > 0, 'CLIENT_ORIGIN must contain at least one origin')
  .superRefine((origins, ctx) => {
    for (const origin of origins) {
      if (!/^https?:\/\/[^\s]+$/i.test(origin)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `CLIENT_ORIGIN entry "${origin}" is not an http(s) origin` });
      }
    }
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().trim().min(12, 'MONGODB_URI is required - paste your MongoDB Atlas connection string'),
  OPENAI_API_KEY: z.string().trim().min(20, 'OPENAI_API_KEY is required - server-side only, never exposed to the client (R5)'),
  CLIENT_ORIGIN: originAllowlist.default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Rate limits are tunable so ops can tighten them and so tests can exercise the 429 path (R5). */
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100000).default(30),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  INGEST_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100000).default(5),
  INGEST_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(86400000).default(3600000),
  /** Scratch space for the ingestion pipeline; kept out of git via .gitignore. */
  INGEST_TMP_DIR: z.string().min(1).default('.reposense-tmp'),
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
