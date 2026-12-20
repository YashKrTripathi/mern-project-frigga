import type { ReactNode } from 'react';

/**
 * The three kinds of message a user needs to see in full width: something broke,
 * something is limited, something worked. Colour is not the only signal — each tone
 * carries its own word, so the meaning survives a colour-blind or monochrome screen.
 */
type Tone = 'error' | 'warn' | 'info';

const TONES: Record<Tone, { box: string; label: string; role: 'alert' | 'status' }> = {
  error: { box: 'border-danger/30 bg-[#FBF0EE] text-danger', label: 'Error', role: 'alert' },
  warn: { box: 'border-accent/30 bg-accent-soft text-accent-deep', label: 'Slow down', role: 'alert' },
  info: { box: 'border-rule bg-white text-ink', label: 'Note', role: 'status' }
};

interface NoticeProps {
  readonly tone: Tone;
  readonly title?: string;
  readonly children: ReactNode;
  readonly onDismiss?: () => void;
}

export function Notice({ tone, title, children, onDismiss }: NoticeProps): JSX.Element {
  const style = TONES[tone];
  return (
    <div
      role={style.role}
      className={`flex items-start gap-s2 rounded-card border px-s3 py-s2 text-sm ${style.box}`}
    >
      {/* min-w-0 + break-words: a server error can carry a long unbroken URL, and a flex
          item that may not shrink would push this box wider than the page. */}
      <div className="min-w-0 flex-1 break-words">
        <p className="font-display text-xs uppercase tracking-widest opacity-80">{title ?? style.label}</p>
        <div className="mt-1 leading-relaxed">{children}</div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex min-h-6 shrink-0 items-center rounded-chip px-2 py-0.5 text-xs underline underline-offset-2 hover:bg-white/70"
        >
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
