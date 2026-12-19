import { Types } from 'mongoose';
import type { PipelineStage } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '../src/models/CodeChunk.js';
import {
  MIN_SIMILARITY_SCORE,
  NUM_CANDIDATES_MULTIPLIER,
  RETRIEVAL_LIMIT,
  buildVectorSearchPipeline
} from '../src/services/retriever.js';

/**
 * R4 in one pipeline: the vector is the most sensitive thing in the database, so the
 * shape of this query is asserted here instead of discovered in production.
 */

interface StageMap {
  readonly [key: string]: Record<string, unknown>;
}

function stages(repoId: Types.ObjectId, limit?: number): StageMap[] {
  const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_unused, index) => index / EMBEDDING_DIMENSIONS);
  return buildVectorSearchPipeline(repoId, vector, limit) as unknown as StageMap[];
}

const repoId = new Types.ObjectId();

describe('buildVectorSearchPipeline', () => {
  it('runs the vector search first, then score, threshold, projection', () => {
    const pipeline = stages(repoId);
    expect(Object.keys(pipeline[0] ?? {})).toEqual(['$vectorSearch']);
    expect(Object.keys(pipeline[1] ?? {})).toEqual(['$set']);
    expect(Object.keys(pipeline[2] ?? {})).toEqual(['$match']);
    expect(Object.keys(pipeline[3] ?? {})).toEqual(['$project']);
    expect(pipeline).toHaveLength(4);
  });

  it('pre-filters on repoId so one repository can never be read through another (R10)', () => {
    const search = stages(repoId)[0]?.$vectorSearch;
    expect(search?.filter).toEqual({ repoId });
  });

  it('visits far more candidates than it returns, because HNSW is approximate', () => {
    const search = stages(repoId)[0]?.$vectorSearch;
    expect(search?.numCandidates).toBe(RETRIEVAL_LIMIT * NUM_CANDIDATES_MULTIPLIER);
    expect(search?.limit).toBe(RETRIEVAL_LIMIT);
    expect(NUM_CANDIDATES_MULTIPLIER).toBe(10);

    const narrow = stages(repoId, 3)[0]?.$vectorSearch;
    expect(narrow?.numCandidates).toBe(30);
  });

  it('copies the query vector instead of holding the caller’s array', () => {
    const vector = [1, 2, 3];
    const pipeline = buildVectorSearchPipeline(repoId, vector, 2) as unknown as StageMap[];
    const search = pipeline[0]?.$vectorSearch;
    vector[0] = 999;
    expect(search?.queryVector).toEqual([1, 2, 3]);
  });

  it('drops chunks below the similarity floor, which is what makes R9 possible', () => {
    const match = stages(repoId)[2]?.$match;
    expect(match).toEqual({ score: { $gte: MIN_SIMILARITY_SCORE } });
    expect(MIN_SIMILARITY_SCORE).toBeGreaterThan(0);
  });

  it('never projects the embedding, the repoId or the _id back out (R4)', () => {
    const project = stages(repoId)[3]?.$project;
    expect(project?.embedding).toBe(0);
    expect(project?._id).toBe(0);
    expect(project?.repoId).toBe(0);
    expect(project?.createdAt).toBe(0);
    expect(project?.updatedAt).toBe(0);
  });

  it('projects an inclusion list, so a new schema field cannot leak by omission', () => {
    const project = stages(repoId)[3]?.$project;
    const included = Object.entries(project ?? {})
      .filter(([_key, value]) => value === 1)
      .map(([key]) => key)
      .sort();
    expect(included).toEqual(['content', 'endLine', 'filePath', 'language', 'score', 'startLine']);
  });

  it('is accepted by Mongoose as a valid pipeline type', () => {
    // Compile-time guard: the function must stay typed as PipelineStage[].
    const pipeline: PipelineStage[] = buildVectorSearchPipeline(repoId, [0.1, 0.2], 4);
    expect(pipeline.length).toBe(4);
  });
});
