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
        Your indexed repositories will appear here.
      </p>
    );
  }

  // WHY min-w-0 on the list and the rows: a repository name is one long unbreakable token,
  // so a grid item's automatic minimum size is the whole name. Without min-w-0 the list
  // refuses to shrink below it, the cards grow past the 340px column and paint over the row
  // below them - which is what swallowed every click on the Remove button.
  //
  // Selected = accent border + a thicker accent edge on the side the list hangs off, so the
  // row you are looking at is marked twice: once by colour, once by shape. On a dark ground
  // the hover wash is the solid `accent-soft` (an /40 wash of an already-dark tint is
  // invisible against a dark card).
  return (
    <ul className="grid min-w-0 gap-s2" aria-label="Indexed repositories">
      {repos.map((repo) => {
        const selected = repo.id === selectedId;
        return (
          <li key={repo.id} className={`min-w-0 rounded-card border bg-surface transition-shadow ${selected ? 'border-accent border-l-4 shadow-card' : 'border-rule'}`}>
            <button
              type="button"
              onClick={() => onSelect(repo)}
              aria-pressed={selected}
              className="w-full px-s3 py-s2 text-left hover:bg-accent-soft"
            >
              <span className="flex min-w-0 items-center justify-between gap-s2">
                <span className="min-w-0 truncate font-display text-sm font-semibold">{repo.name}</span>
                <StatusBadge status={repo.status} count={repo.status === 'ready' ? repo.chunkCount : undefined} />
              </span>
              <span className="mt-1 block min-w-0 break-words font-mono text-xs text-muted">{countLine(repo)}</span>
            </button>
            <div className="flex flex-wrap items-center justify-end gap-s1 border-t border-rule px-s2 py-1">
              {confirmingId === repo.id ? (
                <span className="flex min-w-0 flex-wrap items-center justify-end gap-s1 text-xs">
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
                    className="inline-flex min-h-6 items-center rounded-chip bg-danger px-2 py-0.5 text-xs font-medium text-paper disabled:opacity-60"
                  >
                    {deletingId === repo.id ? 'Deleting…' : 'Yes, delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingId(null)}
                    className="inline-flex min-h-6 items-center rounded-chip px-2 py-0.5 text-muted underline underline-offset-2 hover:text-ink"
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={repo.status === 'pending'}
                  title={repo.status === 'pending' ? 'Wait for indexing to finish' : undefined}
                  onClick={() => setConfirmingId(repo.id)}
                  className="inline-flex min-h-6 items-center rounded-chip px-2 py-0.5 text-xs text-muted underline underline-offset-2 hover:text-danger"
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
