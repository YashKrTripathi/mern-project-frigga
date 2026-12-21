import { Github, LogOut, X, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { request } from '../api.js';

export interface Session {
  login: string | null;
  app: string | null;
}
export function GithubAccount({ session }: { session: Session }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    []
  );

  async function start() {
    const attempt = ++run.current;
    setError('');
    setCode('');
    dialog.current?.showModal();
    try {
      if (session.login) {
        await request('/api/github/logout', { method: 'POST' });
        location.reload();
        return;
      }
      if (!session.app)
        throw new Error(
          'GitHub sign-in needs a GitHub App on this server. You can still paste a public URL.'
        );
      const data = await request<{ code: string; interval: number }>('/api/github/start', { method: 'POST' });
      if (attempt !== run.current) return;
      setCode(data.code);
      let wait = data.interval;
      while (attempt === run.current) {
        await new Promise((resolve) => setTimeout(resolve, wait + 300));
        if (attempt !== run.current) return;
        const result = await request<{ ok?: boolean; interval: number }>('/api/github/poll', {
          method: 'POST'
        });
        if (result.ok) {
          location.reload();
          return;
        }
        wait = result.interval;
      }
    } catch (err) {
      if (attempt === run.current) setError(err instanceof Error ? err.message : 'Please sign in again.');
    }
  }
  return (
    <>
      <button id="github-login" className="login" onClick={() => void start()}>
        <Github size={18} /> {session.login ? '@' + session.login : 'Sign in with GitHub'}
        {session.login && (
          <>
            <LogOut size={15} />
            <span className="sr-only">Sign out</span>
          </>
        )}
      </button>
      <dialog
        ref={dialog}
        onClose={() => {
          run.current++;
        }}
        aria-label="GitHub account"
      >
        <button className="close" aria-label="Close" onClick={() => dialog.current?.close()}>
          <X size={18} />
        </button>
        <Github size={30} />
        <h2 className="text-xl font-bold my-4">{session.login ? 'Signing out' : 'Connect GitHub'}</h2>
        {error ? (
          <p role="alert">{error}</p>
        ) : code ? (
          <>
            <p>Enter this code on GitHub to authorize {session.app}. Only use a code you requested here.</p>
            <strong className="device">{code}</strong>
            <a className="login" href="https://github.com/login/device" target="_blank" rel="noreferrer">
              Open GitHub <ExternalLink size={15} />
            </a>
            <p role="status" className="mt-4 text-sm">
              Waiting for approval…
            </p>
          </>
        ) : (
          <p role="status">Connecting…</p>
        )}
      </dialog>
    </>
  );
}
