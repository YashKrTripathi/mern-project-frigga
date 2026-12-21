import { useEffect, useState } from 'react';
import { Layers, Library, Database, GitBranch } from 'lucide-react';
import { fetchHealth, request } from './api.js';
import { ChatPanel } from './components/ChatPanel.js';
import { IngestPanel } from './components/IngestPanel.js';
import { Notice } from './components/Notice.js';
import { RepoList } from './components/RepoList.js';
import { GithubAccount, type Session } from './components/GithubAccount.js';
import { Welcome } from './components/Welcome.js';
import type { Repo } from './types.js';
import { useRepos } from './useRepos.js';

function Workspace({ session }: { session: Session }) {
  const state = useRepos();
  const [sample, setSample] = useState('');
  const [notice, setNotice] = useState('');
  const [health, setHealth] = useState('Checking');
  useEffect(() => {
    void fetchHealth()
      .then((data) => setHealth(data.database))
      .catch(() => setHealth('Offline'));
  }, []);

  async function remove(repo: Repo) {
    try {
      await state.remove(repo.id);
      setNotice('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not remove this repository.');
    }
  }

  return (
    <div className="shell">
      <header className="mast">
        <div className="page">
          <h1>
            <span>
              <Layers size={21} />
            </span>
            RepoSense
          </h1>
          <GithubAccount session={session} />
        </div>
      </header>
      <main className="page workspace">
        <aside>
          <IngestPanel
            key={sample}
            sample={sample}
            session={session}
            onAccepted={(repo) => {
              setNotice('');
              state.accept(repo);
              setSample('');
            }}
            onError={setNotice}
          />
          <section className="library">
            <h2>
              <Library size={18} /> Library <span>{state.repos.length}</span>
            </h2>
            {state.loading ? (
              <p>Loading…</p>
            ) : (
              <RepoList
                repos={state.repos}
                selectedId={state.selectedId}
                onSelect={(repo) => state.select(repo.id)}
                onDelete={remove}
              />
            )}
          </section>
        </aside>
        <div className="content">
          {state.error && (
            <Notice tone="error" onDismiss={state.dismissError}>
              {state.error}
            </Notice>
          )}
          {notice && (
            <Notice tone="error" onDismiss={() => setNotice('')}>
              {notice}
            </Notice>
          )}
          {state.selected ? (
            <>
              <h2 className="repoHeading">
                <GitBranch size={24} />
                {state.selected.name}
              </h2>
              {state.audit && state.audit.queries > 0 && (
                <p className="text-xs text-muted">
                  {state.audit.queries} previous {state.audit.queries === 1 ? 'question' : 'questions'} on
                  this index
                </p>
              )}
              <ChatPanel
                key={state.selected.id}
                repoId={state.selected.id}
                repoUrl={state.selected.url}
                repoStatus={state.selected.status}
              />
            </>
          ) : (
            <Welcome
              onChoose={(value) => {
                setSample('');
                requestAnimationFrame(() => setSample(value));
              }}
            />
          )}
        </div>
      </main>
      <footer className="page foot">
        <span>
          <Database size={14} /> Database {health}
        </span>
        <span>AI can make mistakes. Check the cited lines.</span>
      </footer>
    </div>
  );
}

// Establish the session before the library and health requests run in parallel.
let initial: Promise<Session> | undefined;
export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    initial ??= request<Session>('/api/github/session');
    void initial.then(setSession).catch(() => setError(true));
  }, []);
  return session ? (
    <Workspace session={session} />
  ) : (
    <div className="m-auto text-center py-20">
      {error ? (
        <button className="login mx-auto" onClick={() => location.reload()}>
          Connection failed · Retry
        </button>
      ) : (
        'Opening workspace…'
      )}
    </div>
  );
}
