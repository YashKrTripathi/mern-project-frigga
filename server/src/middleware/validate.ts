import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';
import { z as zod } from 'zod';
import { HttpError } from '../utils/httpError.js';

/**
 * Any schema, whatever its input and output.
 *
 * Zod 4 removed the old `ZodTypeAny` alias; `z.ZodType<unknown>` is its replacement for
 * a slot that only ever calls `safeParse()` on whatever schema was handed in. Named once
 * here so the three request parts below stay readable and no `any` enters the boundary.
 */
type AnySchema = z.ZodType<unknown>;

/**
 * Zod validation middleware factory (R12 - OWASP input validation, R10).
 *
 * WHY: every field that reaches a Mongoose query, a filesystem path or the model
 * prompt must be a validated primitive first. Validation happens in middleware so
 * controllers never see untyped input, and unknown keys are stripped (no mass
 * assignment). A single 400 shape keeps client error handling simple.
 */

export interface ValidatedRequest<Out> extends Request {
  validated: Out;
}

interface RequestSchemas {
  readonly body?: AnySchema;
  readonly params?: AnySchema;
  readonly query?: AnySchema;
}

const REQUEST_PARTS = ['params', 'query', 'body'] as const;
type RequestPart = (typeof REQUEST_PARTS)[number];

function formatIssue(path: PropertyKey[], message: string): string {
  return `${path.join('.') || '(root)'}: ${message}`;
}

export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: Record<string, unknown> = {};
    const issues: string[] = [];

    for (const part of REQUEST_PARTS) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (!result.success) {
        for (const issue of result.error.issues) issues.push(`${part}.${formatIssue(issue.path, issue.message)}`);
        continue;
      }
      validated[part] = result.data;
      // WHY also overwrite req[part]: anything that reads req.body later (logs, a
      // forwarded value) must see the parsed, trimmed, key-stripped data and not the raw
      // bytes the client sent.
      requestParts(req)[part] = result.data;
    }

    if (issues.length > 0) {
      next(new HttpError(400, 'INVALID_REQUEST', 'Request failed validation.', issues));
      return;
    }

    (req as unknown as ValidatedRequest<unknown>).validated = validated;
    next();
  };
}

/**
 * Read one parsed part of a validated request.
 *
 * WHY the part is named explicitly: the middleware stores body, params and query under
 * those keys, and a controller that destructures the whole map gets `undefined` fields
 * with no error at all - which then reaches a Mongoose query as `findById(undefined)`.
 * A handler that forgot its validate() middleware fails here, loudly, instead of
 * answering from undefined.
 */
export function readValidated<Out>(req: Request, part: RequestPart): Out {
  const value = (req as unknown as ValidatedRequest<Partial<Record<RequestPart, unknown>>>).validated?.[part];
  if (value === undefined) {
    throw new HttpError(500, 'NOT_VALIDATED', `Request ${part} was not validated before it was read.`);
  }
  return value as Out;
}

/** req.body/params/query are typed as immutable; this is the one place allowed to replace them. */
function requestParts(req: Request): Record<RequestPart, unknown> {
  return req as unknown as Record<RequestPart, unknown>;
}

/** 24-hex Mongo ObjectId as a string - blocks operator objects reaching Mongoose. */
export const objectIdSchema = zod
  .string()
  .trim()
  .regex(/^[0-9a-f]{24}$/, 'must be a 24-character hex Mongo ObjectId');

export function idParamSchema(): z.ZodObject<{ id: typeof objectIdSchema }> {
  return zod.object({ id: objectIdSchema });
}
