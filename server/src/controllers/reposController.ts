import { authorizedArchive, checkAccess } from '../routes/github.js';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { Repo } from '../models/Repo.js';
import { CodeChunk } from '../models/CodeChunk.js';
import { AuditLog } from '../models/AuditLog.js';
import { readValidated, idParamSchema } from '../middleware/validate.js';
import { asyncHandler, runInBackground } from '../utils/asyncHandler.js';
import { badRequest, notFound } from '../utils/httpError.js';
import { clientSafeMessage } from '../middleware/errorHandler.js';
import { logger } from '../utils/logger.js';
import { parseGitHubUrl } from '../services/github.js';
import { ingestRepo } from '../services/ingester.js';
import { isDuplicateKeyError } from '../config/db.js';
import { removeScratchDirectory, repoDirectory } from '../services/fileReader.js';
import { auditSummary } from '../services/auditor.js';

/**
 * Ingestion endpoints.
 *
 * WHY 202 + polling: cloning, redacting and embedding a repository takes tens of
 * seconds to minutes. Holding one HTTP request open that long means proxy timeouts and
 * a browser that cannot show progress, so the request returns a repo id immediately and
 * the client polls /api/repos/:id - which is also the Repo.status state machine.
 */

export const ingestSchema = z.object({
  url: z.string().trim().min(12).max(300),
  /** The picker supplies a stable GitHub ID. Public URL submissions omit it. */
  githubId: z.number().int().positive().safe().optional()
});

export const repoIdSchema = idParamSchema();

/**
 * One sentence, used by both ways of detecting "already ingesting" (the pre-check and the
 * duplicate-key catch below), so a client can match on `code` and never see two wordings.
 */
const ALREADY_INGESTING_MESSAGE = 'This repository is already being ingested. Watch its status instead of submitting it again.';

/**
 * The fields a browser is allowed to see. Typed structurally so a full document and a
 * `.lean()` query result share one projection - the list route must not answer with a
 * different shape (or with `_id`/`__v`) just because it used a cheaper query.
 */
interface RepoView {
  readonly _id: unknown;
  readonly name: string;
  readonly url: string;
  readonly status: string;
  readonly fileCount: number;
  readonly chunkCount: number;
  readonly lastError?: string;
  readonly createdAt?: unknown;
  readonly updatedAt?: unknown;
}

function publicRepo(repo: RepoView): Record<string, unknown> {
  return {
    id: String(repo._id),
    name: repo.name,
    url: repo.url,
    status: repo.status,
    fileCount: repo.fileCount,
    chunkCount: repo.chunkCount,
    error: repo.status === 'failed' ? (repo.lastError ?? 'Ingestion failed.') : undefined,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt
  };
}

export const ingestHandler = asyncHandler(async (request: Request, response: Response) => {
  const { url, githubId } = readValidated<{ url: string; githubId?: number }>(request, 'body');
  const ref = parseGitHubUrl(url);

  const workspace = request.workspace;
  if (githubId) await checkAccess(request.github, ref.owner + '/' + ref.repo, githubId);
  const pending = await Repo.findOne({ workspace, url, status: 'pending' }).lean();
  if (pending) throw badRequest(ALREADY_INGESTING_MESSAGE, 'ALREADY_INGESTING');

  const name = `${ref.owner}/${ref.repo}`;
  const repo = new Repo({ workspace, githubId, name, url, status: 'pending' });
  const fetchImpl = githubId && request.github ? authorizedArchive(request.github.token, githubId) : undefined;
  try {
    await repo.save();
  } catch (error) {
    // WHY this is caught here: the `findOne` above and this `save` are two round trips, so
    // two requests for the same URL can both pass the check and both start a pipeline -
    // downloading, extracting and embedding the same repository at once. The partial unique
    // index on { workspace, url, status: 'pending' } (models/Repo.ts) is what closes that window, and
    // the loser surfaces as a duplicate key. It is the same situation the check describes,
    // so it gets the same 400 and the same sentence, not a 500 from a driver error (R10).
    if (!isDuplicateKeyError(error)) throw error;
    throw badRequest(ALREADY_INGESTING_MESSAGE, 'ALREADY_INGESTING');
  }

  // Fire-and-forget: the failure path is recorded on the Repo document, never thrown at the socket.
  runInBackground(
    async () => {
      if (fetchImpl) await ingestRepo(repo, { fetchImpl });
      else await ingestRepo(repo);
    },
    (error) => logger.error({ err: { message: clientSafeMessage(error) }, repoId: String(repo._id) }, 'background ingestion failed')
  );

  response.status(202).json({ repo: publicRepo(repo), statusUrl: `/api/repos/${String(repo._id)}` });
});

/**
 * `lastError` is `select: false` in the schema (it is a detail field, never needed by the
 * agent), so a plain query never returns it - and `publicRepo` quietly fell back to
 * "Ingestion failed." for every failure, which told the user nothing. `+lastError` asks for
 * it on the two routes that display it. Safe to expose: it is written through
 * `clientSafeMessage`, which only ever passes through an operator-written HttpError message.
 */
export const listReposHandler = asyncHandler(async (_request: Request, response: Response) => {
  const repos = await Repo.find({ workspace: _request.workspace }).select('+lastError').sort({ createdAt: -1 }).limit(50).lean();
  response.json({ repos: repos.map((repo) => publicRepo(repo)) });
});

export const repoStatusHandler = asyncHandler(async (request: Request, response: Response) => {
  const { id } = readValidated<{ id: string }>(request, 'params');
  const repo = await Repo.findById(id).select('+lastError');
  if (!repo || repo.workspace !== request.workspace) throw notFound('No repository with that id.', 'REPO_NOT_FOUND');
  const audit = await auditSummary(repo._id);
  response.json({ repo: publicRepo(repo), audit });
});

/** R11: deleting a repository removes its chunks, its record and its on-disk copies. */
export const deleteRepoHandler = asyncHandler(async (request: Request, response: Response) => {
  const { id } = readValidated<{ id: string }>(request, 'params');
  const repo = await Repo.findById(id);
  if (!repo || repo.workspace !== request.workspace) throw notFound('No repository with that id.', 'REPO_NOT_FOUND');

  if (repo.status === 'pending') throw badRequest('Wait for indexing to finish before removing this repository.', 'INDEX_BUSY');
  const directory = repoDirectory(repo);
  const [chunks, auditRows] = await Promise.all([
    CodeChunk.deleteMany({ repoId: repo._id }),
    AuditLog.deleteMany({ repoId: repo._id })
  ]);
  await removeScratchDirectory(directory);
  await repo.deleteOne();
  response.json({ deleted: true, chunksRemoved: chunks.deletedCount, auditQueriesRemoved: auditRows.deletedCount });
});
