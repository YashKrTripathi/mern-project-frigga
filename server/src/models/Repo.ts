import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

/**
 * One ingested GitHub repository (R6 explainability anchor).
 *
 * WHY `status`: ingestion is long (download → extract → redact → chunk → embed),
 * so the HTTP request returns before it finishes and the client polls. The status
 * field is the state machine for that poll. `lastError` carries an
 * operator-written, client-safe reason (never a stack trace, R10).
 */

export const REPO_STATUSES = ['pending', 'ready', 'failed'] as const;
export type RepoStatus = (typeof REPO_STATUSES)[number];

export interface RepoAttrs {
  workspace?: string;
  githubId?: number;
  name: string;
  url: string;
  status: RepoStatus;
  chunkCount: number;
  fileCount: number;
  storagePath?: string;
  lastError?: string;
}

/**
 * A persisted Repo document.
 *
 * WHY the timestamps are optional here: Mongoose adds `createdAt`/`updatedAt` at
 * runtime (`timestamps: true`) but does not type them onto query results. Declaring
 * them required would make the value returned by `Repo.findById()` unassignable to
 * this type, which would force a cast in every controller; optional keeps both sides
 * honest - the database always fills them, the type says "read them defensively".
 */
export interface RepoDoc extends HydratedDocument<RepoAttrs> {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

const repoSchema = new Schema<RepoAttrs>(
  {
    workspace: { type: String, index: true },
    githubId: Number,
    name: { type: String, required: true, trim: true, maxlength: 200 },
    url: { type: String, required: true, trim: true, maxlength: 300 },
    status: { type: String, enum: REPO_STATUSES, default: 'pending', index: true },
    chunkCount: { type: Number, default: 0, min: 0 },
    fileCount: { type: Number, default: 0, min: 0 },
    /**
     * Directory holding the redacted source copies, so the agent's read_file tool
     * can return lines that fall between stored chunks. Rebuilt from chunks if the
     * scratch directory is gone (restart, ephemeral disk).
     */
    storagePath: { type: String, trim: true, maxlength: 500 },
    lastError: { type: String, trim: true, maxlength: 400, select: false }
  },
  { timestamps: true, versionKey: false }
);

/**
 * A repository URL may be re-ingested, but never twice at the same time.
 *
 * WHY *partial* unique: the promise is "one pending row per URL", not "one row per
 * URL" - re-submitting a URL that is already indexed is meant to create a second
 * attempt (README run checklist), and a plain unique index on `url` would break that.
 * The filter keeps only `pending` documents in the index, so the database itself
 * enforces the check the controller performs by hand, and two simultaneous POSTs for
 * the same URL can no longer both pass the `findOne` and both start a pipeline.
 *
 * WHY `unique: false` here would have been a lie: a non-unique compound index enforces
 * nothing. It only made the line look like a constraint in the schema.
 *
 * NOTE: `autoIndex` is off in `config/db.ts`, so this index exists only because
 * `ensureIndexes()` is called at boot - a schema declaration alone creates nothing.
 */
repoSchema.index({ workspace: 1, url: 1, status: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });

export const Repo = model<RepoAttrs>('Repo', repoSchema);
