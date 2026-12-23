/** Analytics in US English: months before days and a 12-hour clock, as the desktop app writes them. */

import { describe, expect, it, vi } from 'vitest';

import { formatDayRange, periodLabel, periodTitle } from '../../../apps/web/src/lib/analytics';
import { clockText, timeRange } from '../../../apps/web/src/views/analytics/models';

vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-US' }));

const TODAY = '2026-11-13';
const AT = Date.parse('2026-11-12T14:05:00Z');
/** Newer browsers put a narrow no-break space before "PM". */
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('dates and times in US English', () => {
  it('writes a range the short way within a month, and with years outside the current one', () => {
    expect(plain(formatDayRange('2026-11-12', '2026-11-12', TODAY))).toBe('Nov 12');
    expect(plain(formatDayRange('2026-11-03', '2026-11-09', TODAY))).toBe('Nov 3–9');
    expect(plain(formatDayRange('2026-10-31', '2026-11-06', TODAY))).toBe('Oct 31 – Nov 6');
    expect(plain(formatDayRange('2025-12-28', '2026-01-03', TODAY))).toBe('Dec 28, 2025 – Jan 3, 2026');
  });

  it('labels the chart’s days, weeks and months', () => {
    expect(periodLabel('2026-11-08', 'day', TODAY)).toBe('Nov 8');
    expect(periodLabel('2026-11-01', 'month', TODAY)).toBe('Nov');
    expect(periodLabel('2025-11-01', 'month', TODAY)).toBe('Nov 2025');
    expect(periodTitle('2026-11-08', 'day', TODAY)).toBe('Sun, Nov 8');
    expect(periodTitle('2026-11-09', 'week', TODAY)).toBe('Week of Nov 9');
    expect(periodTitle('2026-11-01', 'month', TODAY)).toBe('November 2026');
  });

  it('falls back to the default for a language the browser’s own Intl refuses', async () => {
    vi.stubGlobal('navigator', { language: 'en-US@posix' });
    vi.resetModules();
    const { UI_LOCALE } = await import('../../../apps/web/src/lib/locale');
    expect(UI_LOCALE).toBeUndefined();
    vi.stubGlobal('navigator', { language: 'en-US' });
  });

  it('names the months of the report where the viewer’s own calendar has others', async () => {
    vi.stubGlobal('navigator', { language: 'fa-IR' });
    vi.resetModules();
    const persian = await import('../../../apps/web/src/lib/analytics');
    const november = new Intl.DateTimeFormat('fa-IR-u-ca-gregory', { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2026, 10, 1));
    expect(persian.periodTitle('2026-11-01', 'month', TODAY)).toContain(november);
    vi.stubGlobal('navigator', { language: 'en-US' });
  });

  it('writes session times on a 12-hour clock', () => {
    expect(plain(clockText(AT, 'UTC'))).toBe('2:05 PM');
    expect(plain(timeRange(AT, AT + 42 * 60_000, 'UTC'))).toBe('2:05 PM – 2:47 PM');
  });
});
