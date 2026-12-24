import { describe, expect, it } from 'vitest';
import { CLEAR_RANGES, clearBefore, mayClear } from '../../../apps/desktop/src/lib/clearHistory';

const NOW = Date.UTC(2026, 11, 24, 12);

describe('Settings › General › Clear history', () => {
  it('deletes what each choice says, the one that keeps the most first', () => {
    expect(CLEAR_RANGES.map(({ value, label }) => [label, clearBefore(value, NOW)])).toEqual([
      ['Older than 90 days', Date.UTC(2026, 8, 25, 12)],
      ['Older than 30 days', Date.UTC(2026, 10, 24, 12)],
      ['Everything', null],
    ]);
  });

  it('needs DELETE typed for everything, and only for that', () => {
    expect(mayClear('90', '')).toBe(true);
    expect(mayClear('30', '')).toBe(true);
    expect(mayClear('all', '')).toBe(false);
    expect(mayClear('all', 'delete')).toBe(false);
    expect(mayClear('all', ' DELETE ')).toBe(true);
  });
});
