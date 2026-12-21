import { useState, useEffect, type FormEvent } from 'react';
import { ArrowRight, Github, Link2, RefreshCw, LockKeyhole, Plus } from 'lucide-react';
import { ingestRepo, request } from '../api.js';
import type { Repo } from '../types.js';
import type { Session } from './GithubAccount.js';

interface Choice {
  id: number;
  full_name: string;
  private: boolean;
}
interface Props {
  sample: string;
  session: Session;
  onAccepted: (repo: Repo) => void;
  onError: (message: string) => void;
}

export function IngestPanel({ sample, session, onAccepted, onError }: Props) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(Boolean(session.login));
  const [repos, setRepos] = useState<Choice[]>([]);
  const [choice, setChoice] = useState('');
  const [hint, setHint] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (sample) {
      setPicker(false);
      setUrl(sample);
      setHint('');
      requestAnimationFrame(() => document.getElementById('repo-url')?.focus());
    }
  }, [sample]);
  const selected = repos.find((repo) => String(repo.id) === choice);

  useEffect(() => {
    if (!picker || !session.login) return;
    let alive = true;
    setLoading(true);
    setHint('');
    void request<{ repos: Choice[] }>('/api/github/repositories')
      .then((data) => {
        if (alive) setRepos(data.repos);
      })
      .catch((err) => {
        if (alive) setHint(err.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [picker, session.login, refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = picker && selected ? 'https://github.com/' + selected.full_name : url.trim();
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(target)) {
      setHint('Use https://github.com/owner/repository');
      return;
    }
    setHint('');
    setBusy(true);
    try {
      const { repo } = await ingestRepo(target, picker ? selected?.id : undefined);
      setUrl('');
      setChoice('');
      onAccepted(repo);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Indexing could not start.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="importer">
      <h2>
        <Plus size={19} /> Add repository
      </h2>
      <div className="tabs">
        <button
          type="button"
          aria-pressed={!picker}
          onClick={() => {
            setPicker(false);
            setHint('');
          }}
        >
          <Link2 size={15} /> Public URL
        </button>
        <button
          type="button"
          aria-pressed={picker}
          onClick={() => {
            setPicker(true);
            setHint('');
          }}
        >
          <Github size={15} /> My GitHub
        </button>
      </div>
      {picker && !session.login ? (
        <>
          <p>Sign in to choose public or private repositories from your GitHub account.</p>
          <button
            type="button"
            className="primary"
            onClick={() => document.getElementById('github-login')?.click()}
          >
            Connect GitHub <ArrowRight size={16} />
          </button>
        </>
      ) : (
        <>
          {picker ? (
            <>
              <select
                id="repo-url"
                aria-label="GitHub repository"
                value={choice}
                disabled={loading || busy}
                onChange={(e) => setChoice(e.target.value)}
              >
                <option value="">
                  {loading
                    ? 'Loading repositories…'
                    : repos.length
                      ? 'Select a repository'
                      : 'No repositories connected'}
                </option>
                {repos.map((repo) => (
                  <option value={repo.id} key={repo.id}>
                    {repo.full_name}
                    {repo.private ? ' · Private' : ''}
                  </option>
                ))}
              </select>
              <div className="flex justify-between text-xs text-accent">
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={'https://github.com/apps/' + session.app + '/installations/new'}
                >
                  Grant repository access ↗
                </a>
                <button
                  type="button"
                  aria-label="Reload repositories"
                  onClick={() => setRefresh((n) => n + 1)}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
              <p>
                <LockKeyhole size={13} className="inline" /> Indexing stores code in MongoDB and sends it to
                the configured AI provider. Only index code you can share with both.
              </p>
            </>
          ) : (
            <input
              id="repo-url"
              aria-label="Public GitHub URL"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo"
              value={url}
              maxLength={300}
              disabled={busy}
              onChange={(event) => setUrl(event.target.value)}
            />
          )}
          <button
            type="submit"
            className="primary"
            disabled={busy || (picker ? !selected || loading : !url.trim())}
          >
            {busy ? 'Submitting…' : 'Index repository'} <ArrowRight size={17} />
          </button>
        </>
      )}
      {hint && (
        <p role="alert" className="text-danger">
          {hint}
        </p>
      )}
    </form>
  );
}
