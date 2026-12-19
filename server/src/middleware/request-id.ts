import type { RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';

/**
 * Correlation id for every log line and the matching response header.
 *
 * WHY the incoming header is re-checked with a character class: `x-request-id` is
 * attacker-controlled, and it is copied into structured logs. Newlines or control
 * characters in it would let a client forge extra log lines (log injection), so only a
 * conservative alphabet survives; anything else is replaced by our own UUID.
 */
const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export const requestId: RequestHandler = (request, response, next) => {
  const incoming = request.header('x-request-id') ?? '';
  const id = SAFE_ID.test(incoming) ? incoming : randomUUID();
  request.requestId = id;
  response.setHeader('x-request-id', id);
  next();
};
