import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteRepo, fetchRepoStatus, fetchRepos } from './api.js';
import type { AuditSummary, Repo, RepoStatus } from './types.js';

/**
 * Repository state, kept in one place because three parts of the screen care about it:
 * the list, the question box (which is disabled until a repository is `ready`) and the
 * status line.
 *
 * WHY it polls instead of using a socket: ingestion is a background job that finishes in
 * seconds to a few minutes, and a `GET /api/repos` every 3 s while something is still
 * working is one cheap, unauthenticated, cacheable read. A WebSocket would mean a
 * stateful endpoint this application has no reason to expose (R11).
 *
 * WHY polling stops on its own: `pending` is the only non-terminal state the server has
 * (`ready` and `failed` are final), so a quiet system produces zero background traffic.
 */
const POLL_MS = 3000;
const NON_TERMINAL: readonly RepoStatus[] = ['pending'];

function isWorking(repos: readonly Repo[]): boolean {
  return repos.some((repo) => NON_TERMINAL.includes(repo.status));
}

function firstUseful(repos: readonly Repo[]): string | null {
  const ready = repos.find((repo) => repo.status === 'ready');
  return (ready ?? repos[0])?.id ?? null;
}

export interface ReposState {
  readonly repos: readonly Repo[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly selectedId: string | null;
  readonly selected: Repo | null;
  readonly audit: AuditSummary | null;
  select: (id: string) => void;
  accept: (repo: Repo) => void;
  remove: (id: string) => Promise<void>;
  dismissError: () => void;
}

export function useRepos(): ReposState {
  const [repos, setRepos] = useState<readonly Repo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [audit, setAudit] = useState<AuditSummary | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const merge = useCallback((incoming: readonly Repo[]): void => {
    setRepos(incoming);
    if (selectedRef.current === null) setSelectedId(firstUseful(incoming));
  }, []);

  // First paint: the list once, and the error the user has to act on.
  useEffect(() => {
    let alive = true;
    void fetchRepos()
      .then(({ repos: found }) => {
        if (alive) merge(found);
      })
      .catch((reason: unknown) => {
        if (alive) setError(reason instanceof Error ? reason.message : 'The repository list could not be loaded.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [merge]);

  // Poll only while something is still being indexed.
  useEffect(() => {
    if (!isWorking(repos)) return;
    const timer = setInterval(() => {
      void fetchRepos()
        .then(({ repos: found }) => merge(found))
        .catch(() => {
          // A dropped poll is not a user-facing failure: the next tick retries, and the
          // rows on screen are only a few seconds stale.
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [repos, merge]);

  // The selected repository carries the audit summary, so it is the one worth reading
  // in detail — and this is also how a finished index replaces its own row.
  useEffect(() => {
    if (selectedId === null) {
      setAudit(null);
      return;
    }
    let alive = true;
    const load = (): void => {
      void fetchRepoStatus(selectedId)
        .then((status) => {
          if (!alive) return;
          setAudit(status.audit);
          setRepos((current) => current.map((repo) => (repo.id === status.repo.id ? status.repo : repo)));
        })
        .catch(() => {
          if (alive) setAudit(null);
        });
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [selectedId]);

  const remove = useCallback(async (id: string): Promise<void> => {
    await deleteRepo(id);
    setError(null);
    if (selectedRef.current === id) {
      selectedRef.current = null;
      setSelectedId(null);
    }
    const { repos: remaining } = await fetchRepos();
    merge(remaining);
  }, [merge]);

  const accept = useCallback((repo: Repo): void => {
    setRepos((current) => [repo, ...current.filter((existing) => existing.id !== repo.id)]);
    selectedRef.current = repo.id;
    setSelectedId(repo.id);
  }, []);

  const selected = repos.find((repo) => repo.id === selectedId) ?? null;

  return {
    repos,
    loading,
    error,
    selectedId,
    selected,
    audit,
    select: setSelectedId,
    accept,
    remove,
    dismissError: () => setError(null)
  };
}
