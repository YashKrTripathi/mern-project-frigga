/**
 * Local type declarations for dependencies that ship JavaScript only.
 *
 * WHY hand-written instead of `any` or `@ts-ignore`: the whole point of the strict
 * build is that a middleware cannot be called with the wrong shape. A precise
 * declaration keeps that guarantee while the package itself stays untyped upstream.
 */

declare module 'express-mongo-sanitize' {
  import type { RequestHandler } from 'express';

  interface MongoSanitizeOptions {
    /** Character that replaces `$` and `.` in keys. Must not be a valid key prefix. */
    readonly replacement?: string;
    readonly allowDots?: boolean;
    readonly allowArray?: boolean;
    readonly allowObject?: boolean;
  }

  export default function mongoSanitize(options?: MongoSanitizeOptions): RequestHandler;
}

declare global {
  namespace Express {
    interface Request {
      /** Set by middleware/request-id.ts; echoed in the `x-request-id` response header. */
      requestId?: string;
    }
  }
}

export {};
