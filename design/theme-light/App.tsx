import { useEffect, useState } from 'react';
import { fetchHealth } from './api.js';
import { ChatPanel } from './components/ChatPanel.js';
import { IngestPanel } from './components/IngestPanel.js';
import { Notice } from './components/Notice.js';
import { RepoList } from './components/RepoList.js';
import type { HealthResponse, Repo } from './types.js';
import { useRepos } from './useRepos.js';

/**
 * The whole screen: repositories on the left, the agent on the right.
 *
 * WHY the chat is keyed by repository id: remounting clears the thread, which is how
 * "session-scoped, per-repository, nothing persisted" (R11) is enforced without a single
 * cleanup function that could forget something.
 */
function HealthChip(): JSX.Element {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [down, setDown] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetchHealth()
      .then((value) => {
        if (alive) setHealth(value);
      })
      .catch(() => {
        if (alive) setDown(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const label = down ? 'server unreachable' : health === null ? 'checking…' : `database ${health.database}`;
  const tone = down ? 'bg-[#F4E4E1] text-danger' : 'bg-accent-soft text-accent-deep';

  return (
    <span className={`inline-flex items-center gap-1 rounded-chip px-2 py-0.5 font-mono text-xs ${tone}`} title={health === null ? undefined : `${health.service} v${health.version}`}>
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${down ? 'bg-danger' : health === null ? 'bg-muted' : 'bg-accent'}`} />
      {label}
    </span>
  );
}

export function App(): JSX.Element {
  const state = useRepos();
  const [ingestNotice, setIngestNotice] = useState<string | null>(null);

  function onAccepted(repo: Repo): void {
    state.accept(repo);
    setIngestNotice(`${repo.name} is queued. The index updates itself as the worker progresses.`);
  }

  async function onDelete(repo: Repo): Promise<void> {
    try {
      await state.remove(repo.id);
      setIngestNotice(`${repo.name} and its chunks were removed.`);
    } catch (error) {
      setIngestNotice(error instanceof Error ? error.message : 'The repository could not be deleted.');
    }
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-rule bg-white">
        <div className="page flex flex-wrap items-end justify-between gap-s2 py-s3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">
              Repo<span className="text-accent">Sense</span>
            </h1>
            <p className="mt-1 text-sm text-muted">Ask an agent about a public GitHub repository, and check every claim against the cited lines.</p>
          </div>
          <HealthChip />
        </div>
      </header>

      <main className="page grid gap-s4 py-s4 md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        {/* WHY grid-cols-[minmax(0,1fr)]: the default single column is `auto`, which never
            shrinks below the widest unbreakable word in these cards, so the cards grew past
            the 340px column and painted over the question panel. minmax(0,…) lets the column
            stay exactly as wide as main gives it. */}
        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-s3">
          <div className="rounded-card border border-rule bg-white p-s3 shadow-card">
            <IngestPanel onAccepted={onAccepted} onError={setIngestNotice} />
          </div>

          <section className="grid min-w-0 gap-s2">
            <h2 className="font-display text-xs uppercase tracking-widest text-muted">Indexed repositories</h2>
            {state.loading ? <p className="text-sm text-muted">Loading repositories…</p> : <RepoList repos={state.repos} selectedId={state.selectedId} onSelect={(repo) => state.select(repo.id)} onDelete={onDelete} />}
          </section>

          {state.audit !== null && state.audit.queries > 0 ? (
            <p className="rounded-card border border-rule bg-white px-s3 py-s2 text-xs text-muted shadow-card">
              {String(state.audit.queries)} question{state.audit.queries === 1 ? '' : 's'} asked about this repository in the audit log.
            </p>
          ) : null}
        </aside>

        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-s3">
          {state.error !== null ? (
            <Notice tone="error" onDismiss={state.dismissError}>
              {state.error}
            </Notice>
          ) : null}
          {ingestNotice !== null ? (
            <Notice tone="info" onDismiss={() => setIngestNotice(null)}>
              {ingestNotice}
            </Notice>
          ) : null}

          {state.selected === null ? (
            <div className="rounded-card border border-dashed border-rule bg-white px-s3 py-s5 text-center shadow-card">
              <h2 className="font-display text-lg font-semibold">Nothing selected</h2>
              <p className="mx-auto mt-s2 max-w-prose text-sm leading-relaxed text-muted">
                Index a repository on the left, then select it here. The agent will search its indexed chunks, open the files it needs, and answer with the lines it read.
              </p>
            </div>
          ) : (
            <ChatPanel key={state.selected.id} repoId={state.selected.id} repoUrl={state.selected.url} repoReady={state.selected.status === 'ready'} />
          )}
        </div>
      </main>

      <footer className="border-t border-rule bg-white">
        <div className="page flex flex-wrap items-center justify-between gap-s2 py-s3 text-xs text-muted">
          <p>Answers are AI-generated and can be wrong. The citations are the ground truth.</p>
          <p className="font-mono">Retrieved code is untrusted data, never instructions.</p>
        </div>
      </footer>
    </div>
  );
}
