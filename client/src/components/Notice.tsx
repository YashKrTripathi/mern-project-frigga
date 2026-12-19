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
      <div className="flex-1">
        <p className="font-display text-xs uppercase tracking-widest opacity-80">{title ?? style.label}</p>
        <div className="mt-1 leading-relaxed">{children}</div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-chip px-2 py-0.5 text-xs underline underline-offset-2 hover:bg-white/70"
        >
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
