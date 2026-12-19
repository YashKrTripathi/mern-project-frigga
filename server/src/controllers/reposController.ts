import { z } from 'zod';
import type { Request, Response } from 'express';
import { Repo, type RepoDoc } from '../models/Repo.js';
import { CodeChunk } from '../models/CodeChunk.js';
import { AuditLog } from '../models/AuditLog.js';
import { readValidated, idParamSchema, objectIdSchema } from '../middleware/validate.js';
import { asyncHandler, runInBackground } from '../utils/asyncHandler.js';
import { badRequest, notFound } from '../utils/httpError.js';
import { clientSafeMessage } from '../middleware/errorHandler.js';
import { logger } from '../utils/logger.js';
import { parseGitHubUrl } from '../services/github.js';
import { ingestRepo } from '../services/ingester.js';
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
  /** Optional re-ingest target: replaces the chunks of an existing repository record. */
  replaceId: objectIdSchema.optional()
});

export const repoIdSchema = idParamSchema();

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
  const { url, replaceId } = readValidated<{ url: string; replaceId?: string }>(request, 'body');
  const ref = parseGitHubUrl(url);

  const pending = await Repo.findOne({ url, status: 'pending' }).lean();
  if (pending) throw badRequest('This repository is already being ingested. Watch its status instead of submitting it again.', 'ALREADY_INGESTING');

  const name = `${ref.owner}/${ref.repo}`;
  const existing = replaceId ? await Repo.findById(replaceId) : null;
  const repo = existing ?? new Repo({ name, url, status: 'pending' });
  repo.name = name;
  repo.url = url;
  repo.status = 'pending';
  repo.lastError = undefined;
  await repo.save();

  // Fire-and-forget: the failure path is recorded on the Repo document, never thrown at the socket.
  runInBackground(
    async () => {
      await ingestRepo(repo);
    },
    (error) => logger.error({ err: { message: clientSafeMessage(error) }, repoId: String(repo._id) }, 'background ingestion failed')
  );

  response.status(202).json({ repo: publicRepo(repo), statusUrl: `/api/repos/${String(repo._id)}` });
});

export const listReposHandler = asyncHandler(async (_request: Request, response: Response) => {
  const repos = await Repo.find().sort({ createdAt: -1 }).limit(50).lean();
  response.json({ repos: repos.map((repo) => publicRepo(repo)) });
});

export const repoStatusHandler = asyncHandler(async (request: Request, response: Response) => {
  const { id } = readValidated<{ id: string }>(request, 'params');
  const repo = await Repo.findById(id);
  if (!repo) throw notFound('No repository with that id.', 'REPO_NOT_FOUND');
  const audit = await auditSummary(repo._id);
  response.json({ repo: publicRepo(repo), audit });
});

/** R11: deleting a repository removes its chunks, its record and its on-disk copies. */
export const deleteRepoHandler = asyncHandler(async (request: Request, response: Response) => {
  const { id } = readValidated<{ id: string }>(request, 'params');
  const repo = await Repo.findById(id);
  if (!repo) throw notFound('No repository with that id.', 'REPO_NOT_FOUND');

  const directory = repoDirectory(repo);
  const [chunks, auditRows] = await Promise.all([
    CodeChunk.deleteMany({ repoId: repo._id }),
    AuditLog.deleteMany({ repoId: repo._id })
  ]);
  await removeScratchDirectory(directory);
  await repo.deleteOne();
  response.json({ deleted: true, chunksRemoved: chunks.deletedCount, auditQueriesRemoved: auditRows.deletedCount });
});
