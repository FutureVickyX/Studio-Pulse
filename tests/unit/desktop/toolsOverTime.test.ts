/// <reference types="vite/client" />
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ToolsOverTime } from '../../../apps/desktop/src/components/ToolsOverTime';
import type { ToolHistoryState } from '../../../apps/desktop/src/hooks/useToolHistory';
import { STACK_SHADES } from '../../../apps/desktop/src/lib/colors';
import { addDaysToKey } from '../../../apps/desktop/src/lib/days';
import { ApiError } from '../../../apps/desktop/src/lib/errors';
import { HISTORY_DAYS } from '../../../apps/desktop/src/lib/toolHistory';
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
  const full: ToolHistoryState = { history: null, pending: false, loading: false, stale: false, error: null, reload: () => {}, ...state };
  return renderToStaticMarkup(
    createElement(ToolsOverTime, {
      state: full,
      hiddenIds,
      timeZone: 'UTC',
      anchorMs: Date.UTC(2026, 11, 4, 12),
    }),
  );
}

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

  it('shows the chart without a table of daily totals', () => {
    const html = render({ history: USED });
    expect(html).toContain('sp-area');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('<details');
  });

  it('uses the shades of one colour in the legend, the most used application first', () => {
    const legend = /<ul class="sp-legend"[^>]*>.*?<\/ul>/.exec(render({ history: USED }))?.[0] ?? '';
    expect([...legend.matchAll(/--c:([^"]*)"[^>]*><\/span><span class="sp-truncate">([^<]*)</g)].map((match) => [match[1], match[2]])).toEqual([
      [STACK_SHADES[0], 'FIGMA'],
      [STACK_SHADES[1], 'BLENDER'],
    ]);
  });

  it('has six shades in the dark theme, and in the light one the top three and a shared one', () => {
    const css = (file: string) => readFileSync(new URL(`../../../packages/ui/src/${file}`, import.meta.url), 'utf8');
    const shades = (text: string) => [...text.matchAll(/--sp-stack-(\d): ([^;]*);/g)].map((match) => [match[1], match[2]]);
    const dark = shades(css('tokens.css'));
    expect(dark.map(([step]) => step)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(new Set(dark.map(([, color]) => color)).size).toBe(6);
    const light = shades(css('theme-light.css'));
    expect(light.map(([step]) => step)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(new Set(light.slice(0, 4).map(([, color]) => color)).size).toBe(4);
    expect(light.slice(4).map(([, color]) => color)).toEqual(['var(--sp-stack-4)', 'var(--sp-stack-4)']);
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
