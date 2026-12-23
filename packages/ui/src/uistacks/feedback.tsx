/**
 * UI Stacks Switch, Checkbox and Tabs, adapted for Studio Pulse's controlled inputs.
 * https://uistacks.dev/components/switch · /checkbox · /tabs (MIT, see LICENSE)
 */
import { useLayoutEffect, useState, type RefObject } from 'react';
import { motion, useMotionValue, useTransform } from 'motion/react';
import { useReduce } from './useReduce';

const spring = { type: 'spring', stiffness: 520, damping: 34 } as const;
// 32 × 18 track, 12px thumb with a 2px inset on both sides of the border.
const travel = 14;

export function SwitchThumb({ checked }: { checked: boolean }) {
  const reduce = useReduce();
  // The shape follows the actual position, including when a toggle is reversed mid-flight.
  const x = useMotionValue(checked ? travel : 0);
  const scaleX = useTransform(x, [0, travel * 0.4, travel * 0.6, travel], [1, 1.36, 1.36, 1]);
  const scaleY = useTransform(x, [0, travel / 2, travel], [1, 0.93, 1]);
  return (
    <motion.span
      aria-hidden
      className="sp-switch__thumb"
      initial={false}
      style={{ x, scaleX, scaleY }}
      animate={{ x: checked ? travel : 0 }}
      transition={reduce ? { duration: 0 } : spring}
    />
  );
}

const CHECK = 'M2.75 8.25 6.25 11.75 13.25 4.5';

const DASH = 'M3.75 8 8 8 12.25 8';

export function CheckMark({ checked }: { checked: boolean | 'mixed' }) {
  const reduce = useReduce();
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <motion.path
        d={checked === 'mixed' ? DASH : CHECK}
        initial={false}
        animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
        transition={reduce ? { duration: 0 } : {
          pathLength: { duration: checked ? 0.21 : 0.12, ease: [0.32, 0.72, 0.1, 1] },
          opacity: { duration: 0.08, delay: checked ? 0 : 0.035 },
        }}
      />
    </svg>
  );
}

interface Mark {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  glide: boolean;
}

/** Measure relative to the scrollable group, even when date presets wrap to another line. */
export function useSegmentIndicator({ group, value, itemKey }: {
  group: RefObject<HTMLDivElement | null>;
  value: string;
  itemKey: string;
}) {
  const reduce = useReduce();
  const [mark, setMark] = useState<Mark | null>(null);
  useLayoutEffect(() => {
    const list = group.current;
    if (!list) return;
    const place = () => {
      const item = list.querySelector<HTMLElement>('[aria-checked="true"], [aria-selected="true"]');
      if (!item || !item.offsetWidth) return setMark(null);
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = item;
      // Snap on initial placement, wrapping, label updates and font loads. Only glide on selection.
      setMark((prev) => {
        if (prev && prev.x === x && prev.y === y && prev.width === width && prev.height === height && prev.value === value) return prev;
        return { x, y, width, height, value, glide: prev !== null && prev.value !== value };
      });
    };
    place();
    if (list.getAttribute('role') === 'tablist') {
      const current = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (current && current.offsetLeft < list.scrollLeft) list.scrollLeft = current.offsetLeft;
      else if (current && current.offsetLeft + current.offsetWidth > list.scrollLeft + list.clientWidth)
        list.scrollLeft = current.offsetLeft + current.offsetWidth - list.clientWidth;
    }
    const observer = new ResizeObserver(place);
    observer.observe(list);
    list.querySelectorAll('button').forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [group, value, itemKey]);

  if (!mark) return null;
  return (
    <motion.span
      aria-hidden
      className="sp-seg__indicator"
      initial={false}
      animate={{ x: mark.x, y: mark.y, width: mark.width, height: mark.height }}
      transition={mark.glide && !reduce ? { type: 'spring', stiffness: 420, damping: 34 } : { duration: 0 }}
    />
  );
}
