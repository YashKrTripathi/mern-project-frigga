import fs from 'node:fs/promises';
import { logger } from '../utils/logger.js';
import { HttpError } from '../utils/httpError.js';
import { clientSafeMessage } from '../middleware/errorHandler.js';
import { CodeChunk } from '../models/CodeChunk.js';
import { Repo } from '../models/Repo.js';
import type { RepoDoc } from '../models/Repo.js';
import {
  downloadRepoArchive,
  extractArchiveToDirectory,
  MAX_FILE_BYTES,
  parseGitHubUrl,
  type ArchiveFetcher,
  type ExtractedFile
} from './github.js';
import { chunkRepository, type ChunkDraft } from './chunker.js';
import { embedTexts, type EmbeddingClient } from './embedder.js';
import { redactSecretsDetailed } from './redactor.js';
import { scratchDirectory } from './fileReader.js';

/**
 * Pipeline 1: URL → searchable index.
 *
 * Order is deliberate: download → extract (safety gates) → redact → chunk → embed.
 * Redaction happens before chunking so a secret can never be split across two chunks
 * and re-form on the way into a prompt, and before embedding so a secret can never
 * exist inside a vector (R2 - a vector cannot be "un-redacted" later).
 */

export const CHUNK_STORE_BATCH = 100;

/**
 * Wall-clock ceiling for one pipeline run.
 *
 * WHY it exists even though every stage has its own timeout: stage timeouts bound a
 * *single* network call, not the whole job. A repository with thousands of chunks makes
 * hundreds of embedding calls, each legal, and the sum is unbounded - so the one number
 * an operator can reason about ("no ingest runs longer than 15 minutes") had to be
 * checked somewhere, and that place is `assertWithinDeadline`, called at every stage
 * boundary and before every store batch.
 *
 * WHY a deadline instead of `AbortSignal.timeout` on the whole run: the stages that do
 * the damage (writing vectors, saving the Repo row) must not be cut off mid-write. The
 * deadline is honoured *between* operations, so a batch either happens or does not.
 */
export const MAX_INGEST_MS = 15 * 60_000;

/** Client-safe reason stored instead a phantom "pending" state (R10: no internals, no stack). */
export const INTERRUPTED_BY_RESTART_MESSAGE =
  'Ingestion was interrupted by a server restart before it finished. Submit the repository again to retry.';

/** Stop a run that has outlived MAX_INGEST_MS; the stage name says where it stopped. */
function assertWithinDeadline(deadline: number, stage: string): void {
  if (Date.now() <= deadline) return;
  throw new HttpError(
    504,
    'INGEST_TIMEOUT',
    `Ingestion took more than ${String(Math.round(MAX_INGEST_MS / 60_000))} minutes and was stopped during ${stage}. Try a smaller repository.`
  );
}

/**
 * Mark repositories that were still `pending` when this process started.
 *
 * WHY: a pipeline runs in the background of one process. Kill that process mid-run and
 * the row stays `pending` forever - the client polls a state machine with no worker
 * behind it, and (worse) with the unique index on `{url, status: 'pending'}` a fresh
 * attempt for that URL is now rejected permanently. One update at boot closes both: no
 * row outlives the process that was working on it.
 *
 * WHY `lastError` in the same `$set`: it is `select: false`, so it can only be written
 * where it is named explicitly - and a `failed` row the user cannot explain is worse
 * than a `pending` one only for an operator reading logs.
 */
export async function reconcileInterruptedIngestion(): Promise<number> {
  const result = await Repo.updateMany(
    { status: 'pending' },
    { $set: { status: 'failed', lastError: INTERRUPTED_BY_RESTART_MESSAGE } }
  );
  const marked = result.modifiedCount ?? 0;
  if (marked > 0) logger.warn({ marked }, 'repositories left pending by a previous run were marked failed');
  return marked;
}

export interface IngestDeps {
  readonly fetchImpl?: ArchiveFetcher;
  readonly client?: EmbeddingClient;
}

export interface IngestOutcome {
  readonly repoId: string;
  readonly fileCount: number;
  readonly chunkCount: number;
  readonly redactions: number;
  readonly durationMs: number;
}

interface PreparedFile {
  readonly filePath: string;
  readonly content: string;
  readonly language: string;
}

/** Read, redact, and write the redacted copy back so disk matches the index (R2). */
async function prepareFiles(files: readonly ExtractedFile[]): Promise<{ prepared: PreparedFile[]; redactions: number }> {
  const prepared: PreparedFile[] = [];
  let redactions = 0;
  for (const file of files) {
    const raw = await fs.readFile(file.absolutePath, 'utf8');
    const result = redactSecretsDetailed(raw.slice(0, MAX_FILE_BYTES));
    redactions += result.total;
    if (result.text.trim().length === 0) continue;
    await fs.writeFile(file.absolutePath, result.text, 'utf8');
    prepared.push({ filePath: file.filePath, content: result.text, language: file.language });
  }
  return { prepared, redactions };
}

/** The file path is prepended so the vector carries "where" as well as "what". */
function embeddingInput(chunk: ChunkDraft): string {
  return `${chunk.filePath} (${chunk.language})\n${chunk.content}`;
}

async function storeChunks(
  repo: RepoDoc,
  drafts: readonly ChunkDraft[],
  deadline: number,
  client?: EmbeddingClient
): Promise<number> {
  // Re-ingesting replaces the old vectors; nothing else ever deletes them.
  await CodeChunk.deleteMany({ repoId: repo._id });
  let inserted = 0;
  for (let start = 0; start < drafts.length; start += CHUNK_STORE_BATCH) {
    // The one loop that can run for many minutes, so it is where the guard matters most.
    assertWithinDeadline(deadline, `indexing chunk ${String(start + 1)} of ${String(drafts.length)}`);
    const group = drafts.slice(start, start + CHUNK_STORE_BATCH);
    const vectors = await embedTexts(group.map(embeddingInput), client);
    const operations = group.map((chunk, index) => ({
      insertOne: {
        document: {
          repoId: repo._id,
          filePath: chunk.filePath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          content: chunk.content,
          language: chunk.language,
          embedding: vectors[index] ?? []
        }
      }
    }));
    const result = await CodeChunk.bulkWrite(operations, { ordered: false });
    inserted += result.insertedCount;
    logger.info({ repoId: String(repo._id), inserted, of: drafts.length }, 'indexing progress');
  }
  return inserted;
}

async function markFailed(repo: RepoDoc, error: unknown): Promise<void> {
  try {
    repo.status = 'failed';
    repo.lastError = clientSafeMessage(error).slice(0, 400);
    await repo.save();
  } catch (saveError) {
    logger.error({ err: saveError, repoId: String(repo._id) }, 'could not record ingestion failure');
  }
}

/** Run the whole pipeline for one Repo document. Throws after recording the failure. */
export async function ingestRepo(repo: RepoDoc, deps: IngestDeps = {}): Promise<IngestOutcome> {
  const startedAt = Date.now();
  const deadline = startedAt + MAX_INGEST_MS;
  const directory = scratchDirectory(String(repo._id));
  try {
    const ref = parseGitHubUrl(repo.url);
    logger.info({ repoId: String(repo._id), owner: ref.owner, repo: ref.repo }, 'ingestion started');

    const archive = await downloadRepoArchive(ref, deps.fetchImpl);
    assertWithinDeadline(deadline, 'downloading the archive');
    const extracted = await extractArchiveToDirectory(archive, directory);
    const { prepared, redactions } = await prepareFiles(extracted);
    assertWithinDeadline(deadline, 'reading and redacting the files');

    const drafts = chunkRepository(prepared);
    if (drafts.length === 0) throw new HttpError(422, 'NO_INDEXABLE_CONTENT', 'No supported text files were found in this repository.');

    const chunkCount = await storeChunks(repo, drafts, deadline, deps.client);

    repo.status = 'ready';
    repo.fileCount = prepared.length;
    repo.chunkCount = chunkCount;
    repo.storagePath = directory;
    repo.lastError = undefined;
    await repo.save();

    const outcome: IngestOutcome = {
      repoId: String(repo._id),
      fileCount: prepared.length,
      chunkCount,
      redactions,
      durationMs: Date.now() - startedAt
    };
    logger.info(outcome, 'ingestion finished');
    return outcome;
  } catch (error) {
    await markFailed(repo, error);
    throw error;
  }
}
