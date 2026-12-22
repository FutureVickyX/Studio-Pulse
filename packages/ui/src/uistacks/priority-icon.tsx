// UI Stacks Priority icon (MIT, see LICENSE), adapted to Studio Pulse's task priorities.
import { motion } from 'motion/react';
import { useReduce } from './useReduce';

type Priority = 'low' | 'normal' | 'high' | 'urgent';

const GRID = {
  16: { x: [2, 6.5, 11], w: 3, mid: 7.5, h: [6, 9, 12], base: 14, r: 1.5, c: 8, disc: 7, stem: { x: 7, y: 3.5, h: 5.5 }, dot: 11.5 },
  14: { x: [1.5, 5.5, 9.5], w: 2.5, mid: 6.5, h: [5, 8, 11], base: 12.5, r: 1.25, c: 7, disc: 6, stem: { x: 6, y: 3, h: 4.5 }, dot: 10 },
} as const;

const LEVEL: Record<Priority, number> = { low: 1, normal: 2, high: 3, urgent: 0 };
const spring = { type: 'spring', stiffness: 520, damping: 34 } as const;
const pop = { type: 'spring', stiffness: 520, damping: 24 } as const;

const n = (v: number) => Math.round(v * 1000) / 1000;
/** A rounded rectangle as a path with a fixed shape, so a dash can grow into a bar. */
function rounded(x: number, y: number, w: number, h: number, r: number) {
  const k = Math.min(r, w / 2, h / 2);
  return [
    `M${n(x + k)} ${n(y)}H${n(x + w - k)}`,
    `A${n(k)} ${n(k)} 0 0 1 ${n(x + w)} ${n(y + k)}V${n(y + h - k)}`,
    `A${n(k)} ${n(k)} 0 0 1 ${n(x + w - k)} ${n(y + h)}H${n(x + k)}`,
    `A${n(k)} ${n(k)} 0 0 1 ${n(x)} ${n(y + h - k)}V${n(y + k)}`,
    `A${n(k)} ${n(k)} 0 0 1 ${n(x + k)} ${n(y)}Z`,
  ].join("");
}

/** The adjacent label or native select announces the priority. */
export function PriorityIcon({ priority, size = 16 }: { priority: Priority; size?: 14 | 16 }) {
  const reduce = useReduce();
  const g = GRID[size];
  const urgent = priority === 'urgent';
  const level = LEVEL[priority];

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true" data-priority={priority} className="sp-priority-icon">
      <motion.g initial={false} animate={{ opacity: urgent ? 0 : 1 }} transition={{ duration: reduce ? 0 : 0.16 }}>
        {g.x.map((x, i) => {
          const height = g.h[i]!;
          const d = urgent ? rounded(x, g.mid, g.w, 1.5, 0.75) : rounded(x, g.base - height, g.w, height, g.r);
          return (
            <motion.path
              key={x}
              initial={false}
              animate={{ d }}
              transition={reduce ? { duration: 0 } : { ...spring, delay: i * 0.035 }}
              // The fill eases with CSS (token colours resolve per mode), one slot after another.
              style={{ transitionDelay: reduce ? undefined : `${i * 35}ms` }}
              fill={i < level ? 'currentColor' : 'var(--sp-border-strong)'}
            />
          );
        })}
      </motion.g>
      <motion.g
        initial={false}
        animate={{ opacity: urgent ? 1 : 0, scale: urgent || reduce ? 1 : 0.4 }}
        transition={reduce ? { duration: 0 } : urgent ? pop : { duration: 0.14 }}
        style={{ transformBox: "fill-box", transformOrigin: "center" }}
      >
        <circle cx={g.c} cy={g.c} r={g.disc} fill="var(--sp-status-danger)" />
        <motion.rect
          x={g.stem.x}
          y={g.stem.y}
          width={2}
          height={g.stem.h}
          rx={1}
          fill="var(--sp-bg)"
          initial={false}
          animate={{ scaleY: urgent || reduce ? 1 : 0 }}
          transition={reduce ? { duration: 0 } : { ...pop, delay: urgent ? 0.06 : 0 }}
          style={{ transformBox: "fill-box", transformOrigin: "50% 0%" }}
        />
        <circle cx={g.c} cy={g.dot} r={1} fill="var(--sp-bg)" />
      </motion.g>
    </svg>
  );
}
