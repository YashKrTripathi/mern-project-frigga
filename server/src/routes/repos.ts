import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { ingestLimiter } from '../middleware/rateLimiters.js';
import {
  ingestSchema,
  repoIdSchema,
  ingestHandler,
  listReposHandler,
  repoStatusHandler,
  deleteRepoHandler
} from '../controllers/reposController.js';

/**
 * Ingestion surface. Every handler sits behind Zod validation (R12) and the strictest
 * limiter in the app (5 requests/hour, R5), because ingestion is the only path that
 * makes the server fetch and unpack a file from the internet.
 */
export const reposRouter = Router();

reposRouter.post('/ingest', ingestLimiter, validate({ body: ingestSchema }), ingestHandler);
reposRouter.get('/', listReposHandler);
reposRouter.get('/:id', validate({ params: repoIdSchema }), repoStatusHandler);
reposRouter.delete('/:id', validate({ params: repoIdSchema }), deleteRepoHandler);
