/**
 * The client's view of the API, written to match the server field for field.
 *
 * WHY hand-written instead of generated or `any`: the whole point of the API contract is
 * that a browser never receives an embedding, a Mongo `_id`, an internal error string or
 * a secret (R4, R10). Types are where that promise is checked at compile time — a field
 * that is not in the server's projection cannot appear here.
 */

/** The server's own state machine: `REPO_STATUSES` in `server/src/models/Repo.ts`. */
export type RepoStatus = 'pending' | 'ready' | 'failed';

/** What `GET /api/repos` and `GET /api/repos/:id` return — note: no `_id`, no vector. */
export interface Repo {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly status: RepoStatus;
  readonly fileCount: number;
  readonly chunkCount: number;
  /** Only present when status is 'failed', and already client-safe. */
  readonly error?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface AuditSummary {
  readonly queries: number;
  /** Absent when the repository has never been queried (JSON drops undefined). */
  readonly lastQuery?: string | null;
}

export interface IngestResponse {
  readonly repo: Repo;
  readonly statusUrl: string;
}

export interface StatusResponse {
  readonly repo: Repo;
  readonly audit: AuditSummary;
}

export interface DeleteResponse {
  readonly deleted: boolean;
  readonly chunksRemoved: number;
  readonly auditQueriesRemoved: number;
}

/** One row of the citation list: a span of a file the agent actually had in front of it. */
export interface Source {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly snippet: string;
  /** Only a vector-search hit has one; a file the agent opened in full has nothing to score. */
  readonly score?: number;
}

/** The agent's tool allowlist; a fourth name would mean the server was changed. */
export type ToolName = 'semantic_search' | 'read_file' | 'list_files';

export interface AnswerMeta {
  readonly model: string;
  readonly outcome: 'answered' | 'insufficient_context';
  readonly iterations: number;
  readonly tokenCount: number;
  readonly responseTimeMs: number;
  readonly aiGenerated: boolean;
  readonly aiGeneratedLabel: string;
}

export interface AnswerResponse {
  readonly answer: string;
  readonly sources: readonly Source[];
  readonly toolsUsed: readonly ToolName[];
  readonly meta: AnswerMeta;
}

export interface HealthResponse {
  readonly status: string;
  readonly service: string;
  readonly environment: string;
  readonly database: string;
  readonly uptimeSeconds: number;
}

/** The one error shape the server produces; `code` is stable, English is not. */
export interface ApiErrorBody {
  readonly error: string;
  readonly code: string;
  readonly details?: readonly string[];
  readonly retryAfterSeconds?: number;
}
