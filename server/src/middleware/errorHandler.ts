import type { ErrorRequestHandler, RequestHandler } from 'express';
import { isProduction } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { HttpError, isHttpError } from '../utils/httpError.js';

/**
 * Terminal error handler (R10 - integrity / anti-manipulation).
 *
 * WHY: an unhandled error is the classic information-leak path - stack traces and
 * driver messages name collections, paths and internal hosts. Only messages we
 * wrote ourselves (HttpError) reach the client, and in production even those are
 * reduced to a fixed string.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  const status = isHttpError(error) ? error.statusCode : 500;
  const log = logger.child({ requestId: res.getHeader('x-request-id'), path: req.path, method: req.method });

  if (status >= 500) log.error({ err: error }, 'request failed');
  else log.warn({ code: isHttpError(error) ? error.code : 'CLIENT_ERROR' }, 'request rejected');

  if (res.headersSent) return;

  if (isHttpError(error)) {
    res.status(error.statusCode).json({
      error: isProduction ? 'Request could not be processed.' : error.message,
      code: error.code,
      ...(error.details && !isProduction ? { details: error.details } : {})
    });
    return;
  }

  // WHY separate from INVALID_JSON: "your body was too big" and "your body was not
  // JSON" need different client behaviour, and collapsing 413 into 400 tells the
  // client to retry the same oversized payload.
  if (isPayloadTooLarge(error)) {
    res.status(413).json({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
    return;
  }

  if (isBodyParseError(error)) {
    res.status(400).json({ error: 'Request body must be valid JSON.', code: 'INVALID_JSON' });
    return;
  }

  res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
};

/** Errors thrown by body parsers arrive with a status but are not our HttpError. */
function parserStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const candidate: { status?: unknown; statusCode?: unknown } = error;
  const status = candidate.status ?? candidate.statusCode;
  return typeof status === 'number' ? status : undefined;
}

/** express-json flags the size rejection with `type: 'entity.too.large'` and status 413. */
function isPayloadTooLarge(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'entity.too.large') return true;
  return parserStatus(error) === 413;
}

function isBodyParseError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate: { message?: unknown } = error;
  return parserStatus(error) === 400 && typeof candidate.message === 'string' && candidate.message.includes('JSON');
}

/** 404 for unknown API routes - also generic, so route existence is not leaked. */
export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'Resource not found.', code: 'NOT_FOUND' });
};

export function clientSafeMessage(error: unknown): string {
  return isHttpError(error) ? error.message : 'Operation failed.';
}
