/** What Settings › General › Clear history can delete. Deleted time can't be recovered. */

export type ClearRange = '90' | '30' | 'all';

/** The one that keeps the most history first, and chosen when the dialog opens. */
export const CLEAR_RANGES: ReadonlyArray<{ value: ClearRange; label: string }> = [
  { value: '90', label: 'Older than 90 days' },
  { value: '30', label: 'Older than 30 days' },
  { value: 'all', label: 'Everything' },
];

const DAY_MS = 86_400_000;

/** Intervals that ended before this moment are deleted; null deletes every one. */
export function clearBefore(range: ClearRange, now: number): number | null {
  return range === 'all' ? null : now - Number(range) * DAY_MS;
}

/** Deleting everything needs DELETE typed. */
export function mayClear(range: ClearRange, typed: string): boolean {
  return range !== 'all' || typed.trim() === 'DELETE';
}
