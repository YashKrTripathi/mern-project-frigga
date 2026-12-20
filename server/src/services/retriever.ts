import type { PipelineStage, Types } from 'mongoose';
import { CodeChunk, EMBEDDING_PATH, VECTOR_INDEX_NAME } from '../models/CodeChunk.js';
import { embedQuery, type EmbeddingClient } from './embedder.js';

/**
 * Vector retrieval over $vectorSearch (the R4 and R6 boundary).
 *
 * WHY the projection is written out field by field: R4 says a raw embedding must
 * never leave the database. `_id: 0, embedding: 0` plus an inclusion-only list
 * means a new schema field cannot leak by accident, and the exclusion is stated
 * twice on purpose - once by omission, once explicitly - because this is the one
 * query in the system where the wrong default is a security incident.
 *
 * WHY numCandidates is a multiple of limit: $vectorSearch uses an HNSW graph, which
 * returns the best *approximate* candidates it happened to visit. Asking for 10x
 * candidates and then keeping `limit` trades a little latency for a much better
 * chance that the true nearest neighbours are in the visited set.
 */

export const RETRIEVAL_LIMIT = 5;
export const NUM_CANDIDATES_MULTIPLIER = 10;
/** Below this cosine score the chunk is noise; the agent should say it lacks context (R9). */
export const MIN_SIMILARITY_SCORE = 0.35;

export interface RetrievedChunk {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly content: string;
  readonly language: string;
  readonly score: number;
}

/**
 * The exact shape sent to MongoDB. Exported so a unit test can assert the security
 * invariants (repoId pre-filter present, embedding excluded) without a live cluster.
 */
export function buildVectorSearchPipeline(
  repoId: Types.ObjectId,
  queryVector: readonly number[],
  limit: number = RETRIEVAL_LIMIT
): PipelineStage[] {
  return [
    {
      $vectorSearch: {
        index: VECTOR_INDEX_NAME,
        path: EMBEDDING_PATH,
        queryVector: [...queryVector],
        numCandidates: limit * NUM_CANDIDATES_MULTIPLIER,
        limit,
        // Pre-filter: one repository's chunks can never be retrieved for another repo.
        filter: { repoId }
      }
    },
    { $set: { score: { $meta: 'vectorSearchScore' } } },
    { $match: { score: { $gte: MIN_SIMILARITY_SCORE } } },
    {
      $project: {
        _id: 0,
        embedding: 0,
        repoId: 0,
        createdAt: 0,
        updatedAt: 0,
        filePath: 1,
        startLine: 1,
        endLine: 1,
        content: 1,
        language: 1,
        score: 1
      }
    }
  ];
}

export async function semanticSearch(
  repoId: Types.ObjectId,
  question: string,
  options: { limit?: number; client?: EmbeddingClient } = {}
): Promise<RetrievedChunk[]> {
  const queryVector = await embedQuery(question, options.client);
  const pipeline = buildVectorSearchPipeline(repoId, queryVector, options.limit ?? RETRIEVAL_LIMIT);
  const results = await CodeChunk.aggregate<RetrievedChunk>(pipeline).option({ maxTimeMS: 10_000 });
  return results.map((chunk) => ({ ...chunk, score: Number(chunk.score ?? 0) }));
}

/** list_files tool: what is actually in this index, so the agent cannot guess filenames. */
export async function listIndexedFiles(repoId: Types.ObjectId): Promise<Array<{ filePath: string; chunks: number; lines: number }>> {
  // The generic describes the documents *after* the final $project, i.e. what `rows` holds.
  const rows = await CodeChunk.aggregate<{ filePath: string; chunks: number; lines: number }>([
    { $match: { repoId } },
    {
      $group: {
        _id: '$filePath',
        chunks: { $sum: 1 },
        lines: { $sum: { $subtract: ['$endLine', '$startLine'] } }
      }
    },
    { $sort: { _id: 1 } },
    { $limit: 400 },
    { $project: { _id: 0, filePath: '$_id', chunks: 1, lines: 1 } }
  ]).option({ maxTimeMS: 10_000 });
  return rows.map((row) => ({ filePath: row.filePath, chunks: row.chunks, lines: row.lines }));
}

export interface ChunkedFileRead {
  readonly content: string;
  /** The first and last line actually recovered, so the citation can name a real range. */
  readonly startLine: number;
  readonly endLine: number;
}

/** read_file database fallback, used when the on-disk copy has been cleaned up. */
export async function readFileFromChunks(repoId: Types.ObjectId, filePath: string): Promise<ChunkedFileRead | null> {
  // `embedding` is select:false on the schema, so it cannot come back from this
  // query even if someone later widens the selection (R4 defence in depth).
  const chunks = await CodeChunk.find({ repoId, filePath })
    .select('startLine endLine content')
    .sort({ startLine: 1 })
    .maxTimeMS(10_000)
    .lean<{ startLine: number; endLine: number; content: string }[]>();
  if (chunks.length === 0) return null;
  const first = chunks[0];
  const last = chunks[chunks.length - 1];
  return {
    content: chunks.map((chunk) => `${String(chunk.startLine).padStart(4, ' ')} | ${chunk.content}`).join('\n'),
    startLine: first?.startLine ?? 1,
    endLine: last?.endLine ?? first?.startLine ?? 1
  };
}
