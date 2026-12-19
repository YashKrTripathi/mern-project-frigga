import { useState } from 'react';
import type { Repo } from '../types.js';
import { StatusBadge } from './StatusBadge.js';

/**
 * The repository picker.
 *
 * WHY removal needs two clicks on the row itself: deleting a repository also deletes its
 * chunks and its audit rows (R11), and a single click that destroys an index is a
 * one-pixel mistake waiting for a demo.
 */
function countLine(repo: Repo): string {
  if (repo.status === 'ready') return `${repo.fileCount.toLocaleString('en-US')} files · ${repo.chunkCount.toLocaleString('en-US')} chunks`;
  if (repo.status === 'failed') return repo.error ?? 'Ingestion failed';
  return 'Waiting for the worker…';
}

interface RepoListProps {
  readonly repos: readonly Repo[];
  readonly selectedId: string | null;
  readonly onSelect: (repo: Repo) => void;
  readonly onDelete: (repo: Repo) => Promise<void>;
}

export function RepoList({ repos, selectedId, onSelect, onDelete }: RepoListProps): JSX.Element {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  if (repos.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-rule px-s3 py-s3 text-sm text-muted">
        No repository indexed yet. Paste a public GitHub URL above to build the first index.
      </p>
    );
  }

  return (
    <ul className="grid gap-s2" aria-label="Indexed repositories">
      {repos.map((repo) => {
        const selected = repo.id === selectedId;
        return (
          <li key={repo.id} className={`rounded-card border bg-white transition-shadow ${selected ? 'border-accent shadow-card' : 'border-rule'}`}>
            <button
              type="button"
              onClick={() => onSelect(repo)}
              aria-pressed={selected}
              className="w-full px-s3 py-s2 text-left hover:bg-accent-soft/40"
            >
              <span className="flex items-center justify-between gap-s2">
                <span className="truncate font-display text-sm font-semibold">{repo.name}</span>
                <StatusBadge status={repo.status} count={repo.status === 'ready' ? repo.chunkCount : undefined} />
              </span>
              <span className="mt-1 block font-mono text-xs text-muted">{countLine(repo)}</span>
            </button>
            <div className="flex justify-end border-t border-rule px-s2 py-1">
              {confirmingId === repo.id ? (
                <span className="flex items-center gap-s1 text-xs">
                  <span className="text-muted">Delete index, chunks and audit rows?</span>
                  <button
                    type="button"
                    disabled={deletingId === repo.id}
                    onClick={() => {
                      setDeletingId(repo.id);
                      void onDelete(repo).finally(() => {
                        setDeletingId(null);
                        setConfirmingId(null);
                      });
                    }}
                    className="rounded-chip bg-danger px-2 py-0.5 font-medium text-paper disabled:opacity-60"
                  >
                    {deletingId === repo.id ? 'Deleting…' : 'Yes, delete'}
                  </button>
                  <button type="button" onClick={() => setConfirmingId(null)} className="rounded-chip px-2 py-0.5 text-muted underline underline-offset-2">
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingId(repo.id)}
                  className="rounded-chip px-2 py-0.5 text-xs text-muted underline underline-offset-2 hover:text-danger"
                >
                  Remove
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
