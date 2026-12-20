import path from 'node:path';
import fs from 'node:fs/promises';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { notFound, payloadTooLarge, unsafeInput } from '../utils/httpError.js';
import { safeResolveInside } from '../utils/safePath.js';
import { neutralizeContextDelimiters, redactSecrets } from './redactor.js';
import { readFileFromChunks } from './retriever.js';
import type { RepoDoc } from '../models/Repo.js';

/**
 * The `read_file` tool's filesystem side (R10 confinement, R1 untrusted data).
 *
 * WHY resolve-then-compare instead of string checks: the model supplies the path, so
 * it is attacker-controlled. `path.resolve` collapses `..`, `//`, `./` and symlinks
 * to a canonical absolute path first; we then require that the canonical path starts
 * with the repository directory plus a separator. That is the only check that cannot
 * be fooled by `/repo/../../etc/passwd`, `/etc//passwd` or `/etc/passwd\0`.
 *
 * WHY the content is redacted again on the way out: the copy on disk was redacted
 * during ingestion, but a stale or hand-placed directory must never be able to put a
 * live key into a model prompt or into the HTTP response.
 */

export const READ_FILE_MAX_LINES = 400;
export const READ_FILE_MAX_CHARS = 20_000;
const MAX_PATH_ECHO = 300;

/**
 * The one scratch root, computed one way on purpose.
 *
 * WHY a function instead of inlining `path.resolve(process.cwd(), env.INGEST_TMP_DIR)`
 * at each use: `path.join(cwd, '/tmp/reposense')` gives '/app/tmp/reposense' while
 * `path.resolve` gives '/tmp/reposense'. Both spellings of INGEST_TMP_DIR have to mean
 * the same directory, or ingestion writes under one root and reads (and deletes) under
 * another - which is exactly what an absolute INGEST_TMP_DIR in a container triggers.
 */
function scratchRoot(): string {
  return path.resolve(process.cwd(), env.INGEST_TMP_DIR);
}

export function repoDirectory(repo: RepoDoc): string {
  const base = scratchRoot();
  const fallback = path.join(base, repo._id.toHexString());
  if (!repo.storagePath) return fallback;
  // storagePath is operator data, but it is still confined: a poisoned database row
  // must never become an arbitrary-read primitive.
  const stored = path.resolve(process.cwd(), repo.storagePath);
  return stored.startsWith(`${base}${path.sep}`) ? stored : fallback;
}

/** Stable, contained scratch directory for one repository. */
export function scratchDirectory(repoId: string): string {
  return path.join(scratchRoot(), repoId);
}

export interface ReadFileResult {
  readonly filePath: string;
  readonly content: string;
  readonly truncated: boolean;
  readonly source: 'disk' | 'chunks';
  /**
   * The line span actually returned. A citation is a promise to the reader that these
   * lines were really read, so the range is measured here (where the file is) and not
   * guessed by the agent.
   */
  readonly startLine: number;
  readonly endLine: number;
}

async function readFromDisk(directory: string, candidate: string): Promise<ReadFileResult | null> {
  const resolved = safeResolveInside(directory, candidate, 'filePath');
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile()) throw unsafeInput('filePath must name a regular file inside the repository.');
  if (stat.size > env.READ_FILE_MAX_BYTES) {
    throw payloadTooLarge(`File is larger than ${String(env.READ_FILE_MAX_BYTES)} bytes and cannot be returned in full.`);
  }
  const raw = await fs.readFile(resolved, 'utf8');
  const lines = raw.split('\n');
  const truncated = lines.length > READ_FILE_MAX_LINES;
  const body = truncated ? `${lines.slice(0, READ_FILE_MAX_LINES).join('\n')}\n[... truncated]` : raw;
  const redacted = neutralizeContextDelimiters(redactSecrets(body));
  const lastLine = truncated ? READ_FILE_MAX_LINES : lines.length;
  return { filePath: candidate.slice(0, MAX_PATH_ECHO), content: redacted, truncated, source: 'disk', startLine: 1, endLine: lastLine };
}

/**
 * Read one file of an ingested repository. Falls back to the stored chunks when the
 * scratch directory is gone (container restart, ephemeral disk) so the tool degrades
 * gracefully instead of inventing file contents (R9).
 */
export async function readRepoFile(repo: RepoDoc, candidate: string): Promise<ReadFileResult> {
  const fromDisk = await readFromDisk(repoDirectory(repo), candidate);
  if (fromDisk) return fromDisk;

  const fromChunks = await readFileFromChunks(repo._id, candidate);
  if (fromChunks === null) throw notFound('No such file in the indexed repository.', 'FILE_NOT_FOUND');

  const truncated = fromChunks.content.length > READ_FILE_MAX_CHARS;
  const body = truncated ? `${fromChunks.content.slice(0, READ_FILE_MAX_CHARS)}\n[... truncated]` : fromChunks.content;
  return {
    filePath: candidate.slice(0, MAX_PATH_ECHO),
    content: neutralizeContextDelimiters(redactSecrets(body)),
    truncated,
    source: 'chunks',
    startLine: fromChunks.startLine,
    endLine: truncated ? fromChunks.startLine : fromChunks.endLine
  };
}

/** Delete the scratch directory after ingestion; kept out of the request path (R11 - no leftover copies). */
export async function removeScratchDirectory(directory: string): Promise<void> {
  const resolved = path.resolve(directory);
  const base = scratchRoot();
  if (!resolved.startsWith(`${base}${path.sep}`)) {
    logger.warn({ directory }, 'refused to delete a directory outside the ingestion scratch root');
    return;
  }
  await fs.rm(resolved, { recursive: true, force: true });
}
