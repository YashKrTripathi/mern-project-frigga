import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

/**
 * One embedded slice of one file, with the line span it came from.
 *
 * WHY one document per chunk: the citation the user clicks is a chunk boundary,
 * so the chunk must be the stored unit. startLine/endLine travel with the vector
 * for the whole life of the record - that is what makes answers auditable (R6).
 *
 * WHY `select: false` on embedding (R4 - model inversion): a raw vector is a
 * lossy copy of the repository's source. Mongoose will not return it from ordinary
 * queries even if a developer forgets, and every API projection excludes it again.
 */

export interface CodeChunkAttrs {
  repoId: Types.ObjectId;
  filePath: string;
  startLine: number;
  endLine: number;
  content: string;
  language: string;
  embedding: number[];
}

export interface CodeChunkDoc extends HydratedDocument<CodeChunkAttrs> {
  _id: Types.ObjectId;
}

/** Must match the Atlas vector index definition exactly (see docs/atlas-vector-search-index.json). */
export const EMBEDDING_DIMENSIONS = 1536;
export const EMBEDDING_PATH = 'embedding';
export const VECTOR_INDEX_NAME = 'vector_index';

const codeChunkSchema = new Schema<CodeChunkAttrs>(
  {
    repoId: { type: Schema.Types.ObjectId, ref: 'Repo', required: true, index: true },
    filePath: { type: String, required: true, trim: true, maxlength: 500 },
    startLine: { type: Number, required: true, min: 1 },
    endLine: { type: Number, required: true, min: 1 },
    content: { type: String, required: true, maxlength: 4000 },
    language: { type: String, required: true, trim: true, lowercase: true, maxlength: 20 },
    embedding: { type: [Number], required: true, select: false }
  },
  { timestamps: true, versionKey: false }
);

/** Supports list_files and the read_file database fallback. */
codeChunkSchema.index({ repoId: 1, filePath: 1, startLine: 1 });

export const CodeChunk = model<CodeChunkAttrs>('CodeChunk', codeChunkSchema);
