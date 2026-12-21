import type {
  AnswerResponse,
  ApiErrorBody,
  DeleteResponse,
  HealthResponse,
  IngestResponse,
  Repo,
  StatusResponse
} from './types.js';

/**
 * The only place in the client that talks to the server.
 *
 * WHY relative `/api` paths: in development Vite proxies them to the Express server, so
 * the browser stays on one origin and the server's CORS allowlist never has to be
 * loosened to make the UI work (R10). Session cookies are restricted to this origin.
 */

const API_BASE: string = import.meta.env.VITE_API_BASE_URL ?? '';

export const QUESTION_MAX_CHARS = 1000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: readonly string[];
  readonly retryAfterSeconds?: number;

  constructor(status: number, body: Partial<ApiErrorBody>) {
    super(body.code === 'GITHUB_ACCESS'
      ? 'Check GitHub access to this repository or sign in again.'
      : body.error || 'The server refused the request.');
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code ?? 'UNKNOWN';
    this.details = body.details ?? [];
    if (body.retryAfterSeconds !== undefined) this.retryAfterSeconds = body.retryAfterSeconds;
  }

  /** True when the answer is limited by our own rate limiter rather than by a mistake. */
  get rateLimited(): boolean {
    return this.code === 'RATE_LIMITED';
  }
}

export async function request<Out>(path: string, init: RequestInit = {}): Promise<Out> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(init.headers ?? {}) }
    });
  } catch {
    // A failed fetch says nothing about the server's internals; say plainly that it is
    // unreachable. Nothing here is ever assembled from the server's text (R10).
    throw new ApiError(0, { error: 'Cannot reach the RepoSense server. Is it running on port 4000?', code: 'NETWORK' });
  }

  const text = await response.text();
  const parsed: unknown = text.length > 0 ? safeJson(text) : null;

  if (!response.ok) {
    throw new ApiError(response.status, isRecord(parsed) ? (parsed as Partial<ApiErrorBody>) : {});
  }
  if (!isRecord(parsed)) {
    throw new ApiError(502, { error: 'The server sent a response we could not read.', code: 'BAD_RESPONSE' });
  }
  return parsed as unknown as Out;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/api/health');
}

export function fetchRepos(): Promise<{ repos: readonly Repo[] }> {
  return request<{ repos: readonly Repo[] }>('/api/repos');
}

export function fetchRepoStatus(id: string): Promise<StatusResponse> {
  return request<StatusResponse>(`/api/repos/${encodeURIComponent(id)}`);
}

export function ingestRepo(url: string, githubId?: number): Promise<IngestResponse> {
  return request<IngestResponse>('/api/repos/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: url.trim(), githubId })
  });
}

export function deleteRepo(id: string): Promise<DeleteResponse> {
  return request<DeleteResponse>(`/api/repos/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function askQuestion(repoId: string, question: string): Promise<AnswerResponse> {
  return request<AnswerResponse>('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoId, question: question.trim().slice(0, QUESTION_MAX_CHARS) })
  });
}
