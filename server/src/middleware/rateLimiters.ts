import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

/**
 * Rate limits (R5 - model theft / abuse, R12).
 *
 * WHY: without limits one script can (a) drive the OpenAI tool loop until the
 * bill hurts and (b) sweep the whole repository out through embeddings. Chat is
 * capped at 30 requests/minute/IP, ingestion at 5/hour/IP. Both limits come from
 * env so operators can tighten them and tests can exercise the 429 path.
 */

/** The typed `Options` union of express-rate-limit is generic over the request; inference is simpler and safer than annotating it. */
function limiterOptions(max: number, windowMs: number, message: string) {
  return {
    windowMs,
    limit: max,
    standardHeaders: 'draft-7' as const,
    legacyHeaders: false,
    // WHY: this check throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR (a 500) whenever a request
    // carries X-Forwarded-For while `trust proxy` is off. We keep it off on purpose - the
    // header is spoofable, so the limiter deliberately identifies callers by req.ip, the
    // socket address (app.ts, TRUST_PROXY_HOPS). Silencing the validator is a decision
    // about which side to be safe on, not an oversight: behind a real proxy set the hop
    // count instead of enabling this check.
    validate: { xForwardedForHeader: false },
    handler: (_request: Request, response: Response): void => {
      response.status(429).json({ error: message, code: 'RATE_LIMITED', retryAfterSeconds: Math.ceil(windowMs / 1000) });
    }
  };
}

export const chatLimiter = rateLimit(
  limiterOptions(
    env.CHAT_RATE_LIMIT_MAX,
    env.CHAT_RATE_LIMIT_WINDOW_MS,
    `Chat limit reached (${env.CHAT_RATE_LIMIT_MAX} requests per ${Math.round(env.CHAT_RATE_LIMIT_WINDOW_MS / 1000)}s). Please wait.`
  )
);

export const ingestLimiter = rateLimit(
  limiterOptions(
    env.INGEST_RATE_LIMIT_MAX,
    env.INGEST_RATE_LIMIT_WINDOW_MS,
    `Ingestion limit reached (${env.INGEST_RATE_LIMIT_MAX} requests per ${Math.round(env.INGEST_RATE_LIMIT_WINDOW_MS / 60000)} min). Please wait.`
  )
);
