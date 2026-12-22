import { cx } from './cx';

export interface SeparatorProps {
  /** A vertical one is as tall as the row it stands in. */
  orientation?: 'horizontal' | 'vertical';
  /** A short upright line between small items on one row (buttons, filters). */
  inline?: boolean;
  className?: string;
}

/**
 * A thin line between two groups of content. Rows of a list or table draw their own lines in CSS,
 * so a screen reader doesn't stop at each one.
 */
export function Separator({ orientation = 'horizontal', inline = false, className }: SeparatorProps) {
  return (
    <div role="separator" aria-orientation={inline ? 'vertical' : orientation}
      className={cx('sp-separator', inline && 'sp-separator--inline', className)} />
  );
}
