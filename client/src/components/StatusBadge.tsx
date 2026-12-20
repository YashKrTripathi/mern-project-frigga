import type { RepoStatus } from '../types.js';

/**
 * The three states the server can actually report (`REPO_STATUSES`). A spinner is not
 * information, so `queued` says what the worker has not gotten to yet, and the pulse lives
 * on the row that is still waiting rather than on an invented fourth state.
 */
const LABELS: Record<RepoStatus, string> = {
  pending: 'queued',
  ready: 'ready',
  failed: 'failed'
};

/* Each state is a tint of its own signal colour, never a new hue: queued and ready are both
   green (one dim and pulsing, one solid), failed is the same red family the notices use. */
const STYLES: Record<RepoStatus, string> = {
  pending: 'bg-accent-soft text-accent-deep animate-pulse',
  ready: 'bg-accent text-paper',
  failed: 'bg-danger-soft text-danger'
};

export function StatusBadge({ status, count }: { status: RepoStatus; count?: number | undefined }): JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-chip px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-wide ${STYLES[status]}`}
    >
      {LABELS[status]}
      {count !== undefined && count > 0 ? <span className="font-mono normal-case">{count.toLocaleString('en-US')}</span> : null}
    </span>
  );
}
