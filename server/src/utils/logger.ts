// Named import: under NodeNext the default export of pino's CommonJS build is the
// module namespace, which is not callable.
import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Structured logger (R5, R7, R11).
 *
 * WHY: console.log is unstructured and cannot be redacted. pino gives us one
 * machine-readable stream for the audit trail and, more importantly, a redaction
 * list so an accidentally passed API key, authorization header or cookie can
 * never reach the log file.
 */

const REDACTED_PATHS = [
  'OPENAI_API_KEY',
  'apiKey',
  'api_key',
  'openaiApiKey',
  'password',
  'authorization',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.authorization',
  '*.cookie',
  '*.apiKey',
  '*.api_key',
  '*.embedding'
];

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(env.NODE_ENV === 'test' ? { enabled: false, level: 'silent' } : {})
});

/** Child logger bound to a request id so one request's lines can be traced together. */
export function requestLogger(requestId: string) {
  return logger.child({ requestId });
}
