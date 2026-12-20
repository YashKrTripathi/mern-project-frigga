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

const STYLES: Record<RepoStatus, string> = {
  pending: 'bg-accent-soft text-accent-deep animate-pulse',
  ready: 'bg-accent text-paper',
  failed: 'bg-[#F4E4E1] text-danger'
};

export function StatusBadge({ status, count }: { status: RepoStatus; count?: number | undefined }): JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-chip px-2 py-0.5 text-xs font-medium uppercase tracking-wide ${STYLES[status]}`}
    >
      {LABELS[status]}
      {count !== undefined && count > 0 ? <span className="font-mono normal-case">{count.toLocaleString('en-US')}</span> : null}
    </span>
  );
}
