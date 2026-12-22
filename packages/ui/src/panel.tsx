import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { IconButton } from './Button';
import { cx } from './cx';
import { IconCheck, IconCopy } from './icons';

/** One card in two parts: what can be changed, and beside it what that looks like or belongs to. */
export function SplitPanel({ children, side, footer, className, 'aria-label': label }: {
  children: ReactNode;
  side: ReactNode;
  /** Across the full width, under a line. */
  footer?: ReactNode;
  className?: string;
  'aria-label': string;
}) {
  return (
    <section className={cx('sp-card sp-split', className)} aria-label={label}>
      <div className="sp-split__main">{children}</div>
      <div className="sp-split__side">{side}</div>
      {footer ? <div className="sp-split__footer">{footer}</div> : null}
    </section>
  );
}

/** A line of facts or actions inside a panel: words on the left, one control or value on the right. */
export function PanelRow({ title, badge, note, children }: {
  title: ReactNode;
  badge?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="sp-panel-row">
      <div className="sp-panel-row__text">
        <p className="sp-panel-row__title">{title}{badge}</p>
        {note ? <p className="sp-panel-row__note">{note}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** Text to take elsewhere (an ID, a code), with a copy button that says what happened. */
export function CopyText({ value, label }: { value: string; /** What is copied, e.g. "workspace ID". */ label: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return (
    <span className="sp-copy">
      <code className="sp-mono">{value}</code>
      <IconButton size="sm" label={`Copy ${label}`} icon={result === 'copied' ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={() => void copy()} />
      <span className={result === 'failed' ? 'sp-copy__failed' : 'sp-visually-hidden'} role="status">
        {result === 'copied' ? 'Copied' : result === 'failed' ? 'Couldn’t copy. Select the text instead.' : ''}
      </span>
    </span>
  );
}
