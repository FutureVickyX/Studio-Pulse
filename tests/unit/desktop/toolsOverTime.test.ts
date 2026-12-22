/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ToolsOverTime } from '../../../apps/desktop/src/components/ToolsOverTime';
import type { ToolHistoryState } from '../../../apps/desktop/src/hooks/useToolHistory';
import { colorFor } from '../../../apps/desktop/src/lib/colors';
import { addDaysToKey } from '../../../apps/desktop/src/lib/days';
import { ApiError } from '../../../apps/desktop/src/lib/errors';
import { HISTORY_DAYS, pageApplicationColors } from '../../../apps/desktop/src/lib/toolHistory';
import type { ToolHistory } from '../../../apps/desktop/src/lib/toolHistory';

const HOUR = 3_600_000;
const TODAY = '2026-12-04';

function history(today: Record<string, number>): ToolHistory {
  return {
    days: Array.from({ length: HISTORY_DAYS }, (_, index) => ({
      day: addDaysToKey(TODAY, index + 1 - HISTORY_DAYS),
      activeByApplication: index === HISTORY_DAYS - 1 ? today : {},
    })),
    applications: Object.entries(today).map(([applicationId, activeMs]) => ({
      applicationId,
      name: applicationId.toUpperCase(),
      activeMs,
      foregroundMs: activeMs,
    })),
  };
}

const USED = history({ figma: 3 * HOUR, blender: 2 * HOUR });

function render(state: Partial<ToolHistoryState>, hiddenIds: ReadonlySet<string> = new Set()): string {
  const full: ToolHistoryState = { history: null, loading: false, stale: false, error: null, reload: () => {}, ...state };
  return renderToStaticMarkup(
    createElement(ToolsOverTime, {
      state: full,
      colors: pageApplicationColors(full.history, [], []),
      hiddenIds,
      timeZone: 'UTC',
      anchorMs: Date.UTC(2026, 11, 4, 12),
    }),
  );
}

const cells = (row: string) => [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((match) => match[1]!.replace(/<[^>]*>/g, ''));

describe('ToolsOverTime', () => {
  it('names the range and offers the three of them, last 3 months first', () => {
    const html = render({ history: USED });
    expect(html).toContain('Tools over time</h2>');
    expect(html).toContain('Active time per day in your most used apps, last 3 months');
    expect([...html.matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)</g)].map((match) => [match[1], match[2]!.trim(), match[3]])).toEqual([
      ['last90', 'selected=""', 'Last 3 months'],
      ['last30', '', 'Last 30 days'],
      ['last7', '', 'Last 7 days'],
    ]);
    expect(html).toContain('aria-label="Range for tools over time"');
  });

  it('keeps every value of the chart in a table, newest day first', () => {
    const html = render({ history: USED });
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((match) => cells(match[1]!));
    expect(rows).toHaveLength(1 + HISTORY_DAYS);
    expect(rows[0]).toEqual(['Day', 'FIGMA', 'BLENDER', 'Total']);
    expect(rows[1]).toEqual(['Today', '3h 00m', '2h 00m', '5h 00m']);
    expect(rows[2]).toEqual(['Yesterday', '0m', '0m', '0m']);
  });

  it('uses the page colours in the legend and the table head', () => {
    const html = render({ history: USED });
    const colors = pageApplicationColors(USED, [], []);
    for (const id of ['figma', 'blender']) {
      // Legend and table head.
      expect(html.split(`--c:${colorFor(colors, id)}"`)).toHaveLength(3);
    }
  });

  it('leaves out hidden applications', () => {
    const html = render({ history: USED }, new Set(['blender']));
    expect(html).toContain('FIGMA');
    expect(html).not.toContain('BLENDER');
  });

  it('holds the chart height while loading, and announces it once', () => {
    const html = render({ loading: true });
    expect(html).toContain('role="status" aria-label="Loading tools over time"');
    expect(html).toContain('height:250px');
    expect(html).not.toContain('sp-area');
    expect(html).not.toContain('role="alert"');
  });

  it('says so when nothing was active in the range', () => {
    const html = render({ history: history({}) });
    expect(html).toContain('No active time in the last 3 months');
    expect(html).toContain('min-height:250px');
    expect(html).not.toContain('sp-area');
    expect(html).not.toContain('<table');
  });

  it('offers a retry when the history fails, and keeps the last chart if it has one', () => {
    const error = new ApiError('storage', 'The database is locked.');
    const failed = render({ error });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('Tools over time could not be loaded');
    expect(failed).toContain('The database is locked.');
    expect(failed).toContain('Retry');
    expect(failed).not.toContain('role="status"');
    expect(failed).not.toContain('sp-area');

    const kept = render({ error, history: USED, stale: true });
    expect(kept).toContain('role="alert"');
    expect(kept).toContain('data-stale="true"');
  });
});
