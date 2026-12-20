import { useState } from 'react';
import type { FormEvent } from 'react';
import { ingestRepo } from '../api.js';
import type { Repo } from '../types.js';

/**
 * The one form that adds data to the system, so it is also the form with the most
 * instructions on it.
 *
 * WHY the same grammar as the server: typing is where a user learns that only a public
 * `github.com/owner/repo` URL is accepted. This check is a courtesy — the server repeats
 * it exactly, and a hostile URL is refused there, not here (R10).
 */
const GITHUB_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/;
const PLACEHOLDER = 'https://github.com/expressjs/express';

export function IngestPanel({ onAccepted, onError }: { onAccepted: (repo: Repo) => void; onError: (message: string) => void }): JSX.Element {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = url.trim();
    if (!GITHUB_URL.test(trimmed)) {
      setHint('Use the exact form https://github.com/owner/repo — no branch, no .git, no other host.');
      return;
    }
    setHint(null);
    setBusy(true);
    try {
      const { repo } = await ingestRepo(trimmed);
      setUrl('');
      onAccepted(repo);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Ingestion could not start.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-s2">
      <label htmlFor="repo-url" className="font-display text-xs uppercase tracking-widest text-muted">
        Public GitHub repository
      </label>
      <input
        id="repo-url"
        name="repo-url"
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={PLACEHOLDER}
        value={url}
        maxLength={300}
        onChange={(event) => setUrl(event.target.value)}
        aria-describedby="ingest-help"
        disabled={busy}
        className="w-full rounded-card border border-rule bg-white px-s2 py-s2 font-mono text-sm placeholder:text-muted/60 focus:border-accent disabled:bg-rule/30"
      />
      <button
        type="submit"
        disabled={busy || url.trim().length === 0}
        className="rounded-chip bg-accent px-s3 py-s2 text-sm font-medium text-paper transition-colors duration-150 hover:bg-accent-deep active:translate-y-px disabled:cursor-not-allowed disabled:bg-muted disabled:text-paper"
      >
        {busy ? 'Submitting…' : 'Index repository'}
      </button>
      <p id="ingest-help" className={`text-xs leading-relaxed ${hint ? 'text-danger' : 'text-muted'}`}>
        {hint ?? 'Indexing takes seconds to a few minutes. Up to 5 repositories per hour.'}
      </p>
    </form>
  );
}
