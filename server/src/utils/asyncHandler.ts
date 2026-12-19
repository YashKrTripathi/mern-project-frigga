import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Centralised async wrapper (code-quality rule + R10).
 *
 * WHY: an un-awaited promise inside an Express handler is an unhandled rejection
 * - the request hangs and the stack trace goes to stdout. Wrapping every async
 * controller routes failures through next() so the single error handler decides
 * what the client sees (generic message in production, no stack trace).
 */
export type AsyncRequestHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

export function asyncHandler(handler: AsyncRequestHandler): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

/**
 * Fire-and-forget with a mandatory failure hook.
 *
 * WHY: ingestion is long-running, so the HTTP response returns immediately. A
 * bare `void pipeline()` would swallow real errors; this keeps them visible.
 */
export function runInBackground(task: () => Promise<void>, onFailure: (error: unknown) => void): void {
  task().catch((error: unknown) => {
    onFailure(error);
  });
}
