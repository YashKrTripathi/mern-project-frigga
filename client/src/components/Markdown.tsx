import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';

/**
 * Markdown rendering for an AI answer (R1, R12).
 *
 * react-markdown turns markdown into React elements. It does **not** render raw HTML
 * unless `rehype-raw` is added, and this app deliberately never adds it: the answer is
 * assembled from text that came out of a stranger's repository, and a repository file
 * that says `<img src=x onerror=...>` must render as those literal characters. There is
 * also no `dangerouslySetInnerHTML` and no `innerHTML` anywhere in `client/src` — the
 * README asks you to grep for both.
 */
const components: Components = {
  // Never fetch external images suggested by repository content or a model.
  img: ({ alt }) => <span>{alt ?? ''}</span>,
  a: ({ href, children }) => {
    // Links from an answer were written by a model about someone else's code, so they
    // open in a tab that cannot reach back to this one, and never as a tracking link.
    const safe = href !== undefined && /^https?:\/\//i.test(href);
    if (!safe) {
      return <span>{children}</span>;
    }
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  }
};

export function Markdown({ children }: { children: string }): JSX.Element {
  return (
    <div className="answer-body">
      <ReactMarkdown components={components}>{children}</ReactMarkdown>
    </div>
  );
}
