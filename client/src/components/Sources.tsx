import type { Source } from '../types.js';

/**
 * The numbered citation list under an answer (R6).
 *
 * WHY the numbering is done here and nowhere else: the model writes `[3]` while it
 * composes, and this list is built from the same `sources[]` array in the same order, so
 * number three in the prose is row three here. That is the whole citation contract, and
 * it needs no HTML rewriting — which is why it is safe.
 *
 * WHY a GitHub link per row: an answer you cannot check is a claim. `HEAD` resolves to the
 * repository's default branch, so the link opens the file at the cited lines. A snippet
 * that has since moved is exactly the failure this UI is allowed to expose.
 */
function sourceLink(repoUrl: string, source: Source): string {
  return `${repoUrl.replace(/\/$/, '')}/blob/HEAD/${source.filePath.split('/').map(encodeURIComponent).join('/')}#L${String(source.startLine)}-L${String(source.endLine)}`;
}

/**
 * A ranked hit shows its similarity; a file the agent opened in full shows the word,
 * because it was never ranked against the question and a made-up number there would
 * look exactly like a score.
 */
function scoreLabel(score: number | undefined): string {
  return score === undefined ? 'read in full' : (Math.round(score * 100) / 100).toFixed(2);
}

function scoreTitle(score: number | undefined): string {
  return score === undefined
    ? 'The agent opened this file in full — it was not ranked against the question'
    : 'Vector similarity — a retrieval rank, not a correctness score';
}

export function Sources({ sources, repoUrl }: { sources: readonly Source[]; repoUrl: string }): JSX.Element | null {
  if (sources.length === 0) return null;

  return (
    <section aria-label="Cited sources" className="mt-s3 border-t border-rule pt-s3">
      <h3 className="eyebrow">Cited lines ({String(sources.length)})</h3>
      <ol className="mt-s2 grid grid-cols-1 gap-s2">
        {/* bg-paper, not bg-surface: the citation row sits *inside* the answer card, so it
            reads one step down from it. The snippet below is one step down again (`code`),
            which is what makes a quoted line look quoted rather than merely bordered. */}
        {sources.map((source, index) => (
          <li key={`${source.filePath}:${String(source.startLine)}-${String(source.endLine)}`} className="rounded-card border border-rule bg-paper shadow-card">
            <div className="flex flex-wrap items-center gap-s2 px-s3 pt-s2 text-sm">
              <span className="font-mono text-xs text-accent-deep" aria-hidden="true">
                [{String(index + 1)}]
              </span>
              <a
                href={sourceLink(repoUrl, source)}
                target="_blank"
                rel="noreferrer noopener"
                className="font-mono text-sm text-accent-deep underline decoration-rule underline-offset-4 hover:decoration-accent"
              >
                {source.filePath}:{String(source.startLine)}–{String(source.endLine)}
              </a>
              <span className="ml-auto shrink-0 font-mono text-xs text-muted" title={scoreTitle(source.score)}>
                {scoreLabel(source.score)}
              </span>
            </div>
            <pre className="mt-s2 overflow-x-auto border-t border-rule bg-code px-s3 py-s2 text-xs leading-relaxed text-ink">
              <code>{source.snippet}</code>
            </pre>
          </li>
        ))}
      </ol>
    </section>
  );
}
