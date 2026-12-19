import type { AnswerResponse, ToolName } from '../types.js';
import { Markdown } from './Markdown.js';
import { Sources } from './Sources.js';

/**
 * One question and the answer it produced.
 *
 * WHY the "AI-generated" strip reads from `meta.aiGeneratedLabel`: the server decides that
 * an answer is machine-made and says so (R6, R9). The client is not trusted to decide, and
 * it is not allowed to hide the label — there is no prop that turns it off.
 *
 * WHY `toolsUsed` is visible: an answer that came from one similarity search and an answer
 * where the agent opened four files should not look identical. This is the honest version
 * of "how confident should I be".
 */
const TOOL_LABELS: Record<ToolName, string> = {
  semantic_search: 'searched the index',
  read_file: 'opened a file',
  list_files: 'listed files'
};

export function AnswerCard({ question, response, repoUrl }: { question: string; response: AnswerResponse; repoUrl: string }): JSX.Element {
  const refused = response.meta.outcome === 'insufficient_context';

  return (
    <article className="rounded-card border border-rule bg-white shadow-card">
      <header className="border-b border-rule px-s3 py-s2">
        <p className="font-display text-xs uppercase tracking-widest text-muted">You asked</p>
        <p className="mt-1 text-sm leading-relaxed">{question}</p>
      </header>

      <div className="px-s3 py-s3">
        {response.toolsUsed.length > 0 ? (
          <ul className="mb-s3 flex flex-wrap gap-s1" aria-label="Tools the agent used">
            {response.toolsUsed.map((tool) => (
              <li key={tool} className="rounded-chip bg-accent-soft px-2 py-0.5 text-xs text-accent-deep">
                <span className="font-mono">{tool}</span>
                <span className="ml-1 text-muted">· {TOOL_LABELS[tool]}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {refused ? (
          <p className="rounded-card border border-rule bg-paper px-s3 py-s2 text-sm italic text-muted">{response.answer}</p>
        ) : (
          <Markdown>{response.answer}</Markdown>
        )}

        <Sources sources={response.sources} repoUrl={repoUrl} />
      </div>

      <footer className="border-t border-rule bg-paper px-s3 py-s2">
        <p className="text-xs font-medium text-accent-deep">{response.meta.aiGeneratedLabel}</p>
        <p className="mt-1 font-mono text-[0.6875rem] text-muted">
          {response.meta.model} · {String(response.meta.iterations)} turn
          {response.meta.iterations === 1 ? '' : 's'} · {response.meta.tokenCount.toLocaleString('en-US')} tokens ·{' '}
          {(response.meta.responseTimeMs / 1000).toFixed(1)}s
        </p>
      </footer>
    </article>
  );
}
