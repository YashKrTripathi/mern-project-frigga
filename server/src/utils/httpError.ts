/**
 * Application error type.
 *
 * WHY: the error handler must know whether a message is safe to show the client.
 * An HttpError carries an operator-written, client-safe message; anything else is
 * treated as internal and reported generically (R10 - no stack traces, no
 * internals in responses).
 */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: readonly string[];

  constructor(statusCode: number, code: string, message: string, details?: readonly string[]) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * WHY a `code` argument on every helper: the message is written for a human and will be
 * reworded one day; the code is what clients and tests switch on. Giving each failure a
 * stable machine name (ALREADY_INGESTING, REPO_NOT_READY, FILE_NOT_FOUND) is what lets
 * the UI react to a specific failure without string matching.
 */
export function badRequest(message: string, code = 'BAD_REQUEST', details?: readonly string[]): HttpError {
  return new HttpError(400, code, message, details);
}

export function notFound(message: string, code = 'NOT_FOUND'): HttpError {
  return new HttpError(404, code, message);
}

export function payloadTooLarge(message: string, code = 'PAYLOAD_TOO_LARGE'): HttpError {
  return new HttpError(413, code, message);
}

export function unsafeInput(message: string, code = 'UNSAFE_INPUT'): HttpError {
  return new HttpError(400, code, message);
}

export function isHttpError(value: unknown): value is HttpError {
  return value instanceof HttpError;
}
