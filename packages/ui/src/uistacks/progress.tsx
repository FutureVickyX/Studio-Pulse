/** UI Stacks Progress (MIT, see LICENSE) · https://uistacks.dev/components/progress
 * Determinate bars and steps only. Use spans so a project row can remain a single button.
 */
import { motion } from 'motion/react';
import { useReduce } from './useReduce';

export interface ProgressProps {
  value: number;
  max: number;
  label: string;
  className?: string;
}

const spring = { type: 'spring', stiffness: 420, damping: 34 } as const;
// Fills are full width and revealed with a rounded clip, so they animate without re-laying out the bar.
const reveal = (share: number) => `inset(0 ${100 - share * 100}% 0 0 round 9999px)`;

export function Progress({ value, max, label, className = '' }: ProgressProps) {
  const reduce = useReduce();
  if (max <= 0 || !Number.isFinite(max) || !Number.isFinite(value)) return null;
  const done = Math.min(max, Math.max(0, value));
  // Individual steps stay legible even in the narrow project list. Longer lists use one bar.
  const segments = Number.isInteger(max) && max <= 10 ? max : 1;

  return (
    <span
      className={`sp-progress ${className}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${max}`}
    >
      {Array.from({ length: segments }, (_, i) => {
        const fill = segments === 1 ? done / max : Math.min(1, Math.max(0, done - i));
        return (
          <span key={i} className="sp-progress__track">
            <motion.span
              className="sp-progress__fill"
              initial={false}
              animate={{ clipPath: reveal(fill) }}
              transition={reduce ? { duration: 0 } : spring}
            />
          </span>
        );
      })}
    </span>
  );
}
