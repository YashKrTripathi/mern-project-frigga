import { Suggestions } from './Welcome.js';
import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { ApiError, askQuestion, QUESTION_MAX_CHARS } from '../api.js';
import type { AnswerResponse, RepoStatus } from '../types.js';
import { AnswerCard } from './AnswerCard.js';
import { Notice } from './Notice.js';

/**
 * The question box and the thread it produces.
 *
 * WHY the thread lives in component state and the component is remounted per repository
 * (App gives it a `key`): chat is session-scoped by design (R11). Nothing is written to
 * localStorage, nothing survives a reload, and switching repository cannot leak an
 * earlier question into the new context.
 *
 * WHY `retryAfterSeconds` is shown rather than swallowed: the 30/hour and 30/minute
 * limits are the server's (R5). The honest UI says when to come back instead of letting
 * the user click the same button harder.
 */
interface Turn {
  readonly question: string;
  readonly response?: AnswerResponse;
}

interface ChatPanelProps {
  readonly repoId: string;
  readonly repoUrl: string;
  readonly repoStatus: RepoStatus;
}

/**
 * Why the box is closed. A failed index and a queued one look the same while they are
 * both "not ready", but only one of them fixes itself, so the help line names the state
 * the badge actually shows instead of always promising a queue.
 */
function helpText(status: RepoStatus, length: number): string {
  if (status === 'ready' && length > 0 && length < 3) return 'Enter at least 3 characters.';
  if (status === 'ready') return `${String(length)}/${String(QUESTION_MAX_CHARS)} characters · Ctrl+Enter to ask`;
  if (status === 'failed') return 'Indexing failed. Check the repository details and try again.';
  return 'This repository is still queued — questions are refused until its index is ready.';
}

export function ChatPanel({ repoId, repoUrl, repoStatus }: ChatPanelProps): JSX.Element {
  const repoReady = repoStatus === 'ready';
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'warn'; message: string } | null>(null);
  const threadEnd = useRef<HTMLDivElement | null>(null);

  const trimmed = question.trim();

  async function ask(): Promise<void> {
    if (trimmed.length < 3 || !repoReady || pending !== null) return;
    const asked = trimmed.slice(0, QUESTION_MAX_CHARS);
    setPending(asked);
    setNotice(null);
    setQuestion('');
    try {
      const response = await askQuestion(repoId, asked);
      setTurns((current) => [...current, { question: asked, response }]);
    } catch (error) {
      setTurns((current) => [...current, { question: asked }]);
      if (error instanceof ApiError && error.rateLimited) {
        const wait = error.retryAfterSeconds ?? 60;
        setNotice({ tone: 'warn', message: `Too many questions. Try again in ${String(wait)} second${wait === 1 ? '' : 's'}.` });
      } else {
        setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'The question could not be answered.' });
      }
    } finally {
      setPending(null);
      // WHY after the state update settles: the new card is what we want in view.
      requestAnimationFrame(() => threadEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }));
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void ask();
  }

  function onTextareaKey(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // WHY Ctrl/Cmd+Enter as well as a button: a long question is written in the textarea,
    // and reaching for the mouse mid-thought breaks the flow. Shift+Enter stays a newline.
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void ask();
    }
  }

  return (
    <section className="grid grid-cols-1 gap-s3 [overflow-wrap:anywhere]" aria-label="Ask the repository">
      <form onSubmit={onSubmit} className="rounded-card border border-rule bg-surface p-s3 shadow-card">
        <label htmlFor="question" className="eyebrow">
          Ask about{' '}
          <span className="break-all font-mono normal-case tracking-normal text-accent-deep">{repoUrl.replace('https://github.com/', '')}</span>
        </label>
        <textarea
          id="question"
          name="question"
          rows={3}
          maxLength={QUESTION_MAX_CHARS}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={onTextareaKey}
          disabled={!repoReady || pending !== null}
          placeholder="How does the retry logic work, and which file decides the back-off?"
          aria-describedby="question-help"
          className="mt-s2 w-full resize-y rounded-card border border-rule bg-paper px-s2 py-s2 text-sm leading-relaxed placeholder:text-muted/70 focus:border-accent disabled:opacity-60"
        />
        <div className="mt-s2 flex flex-wrap items-center justify-between gap-s2">
          <p id="question-help" className="text-xs text-muted">
            {helpText(repoStatus, question.length)}
          </p>
          <button
            type="submit"
            disabled={!repoReady || pending !== null || trimmed.length < 3}
            className="rounded-chip bg-accent px-s3 py-s2 text-sm font-medium text-paper transition-colors duration-150 hover:bg-accent-deep active:translate-y-px disabled:cursor-not-allowed disabled:bg-muted disabled:text-paper"
          >
            {pending !== null ? 'Thinking…' : 'Ask'}
          </button>
        </div>
      </form>

      {notice ? (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.message}
        </Notice>
      ) : null}

      {/* The thread gets a visible heading, not just an aria-label: the answers are the
          product, so the part of the screen they occupy should be named on the screen. */}
      <div className="grid grid-cols-1 gap-s2 content-start">
        <h2 className="eyebrow">Answer thread</h2>

        {pending !== null ? (
          <p role="status" className="flex items-center gap-s2 rounded-card border border-rule bg-surface px-s3 py-s2 text-sm text-muted shadow-card">
            <span aria-hidden="true" className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
            Searching the index and composing an answer…
          </p>
        ) : null}

        {turns.length === 0 && pending === null ? (
          repoReady ? <Suggestions choose={value => { setQuestion(value); document.getElementById('question')?.focus(); }}/> : null
        ) : null}

        <div className="grid grid-cols-1 gap-s2">
          {turns.map((turn, index) =>
            turn.response ? (
              <AnswerCard key={`${String(index)}:${turn.question.slice(0, 24)}`} question={turn.question} response={turn.response} repoUrl={repoUrl} />
            ) : (
              <p key={`${String(index)}:${turn.question.slice(0, 24)}`} className="rounded-card border border-danger/40 bg-danger-soft px-s3 py-s2 text-sm text-danger">
                No answer for: {turn.question}
              </p>
            )
          )}
          <div ref={threadEnd} />
        </div>
      </div>
    </section>
  );
}
