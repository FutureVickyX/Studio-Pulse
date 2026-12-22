/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { resolveRange, summarize } from '../../../packages/time-engine/src';
import { TimeView } from '../../../apps/desktop/src/views/TimeView';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 12);

const fixture = vi.hoisted(() => ({
  applications: ['figma', 'photoshop', 'blender', 'secret'].map((id, sortOrder) => ({
    id,
    displayName: id,
    category: 'other' as const,
    matchers: [],
    enabled: true,
    includeInReports: id !== 'secret',
    builtIn: true,
    sortOrder,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  })),
}));

vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useToday: () => ({ dayKey: '2026-12-04', anchorMs: NOW, timeZone: 'UTC' }),
  useSettings: () => ({ data: undefined }),
  useApplications: () => ({ data: fixture.applications }),
  useNow: () => NOW,
}));
// The page shows today, when only Blender ran.
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => {
    const range = resolveRange('today', { now: NOW, timeZone: 'UTC' });
    const summary = summarize([], { range, applications: fixture.applications });
    summary.byApplication = [
      { applicationId: 'blender', name: 'blender', category: 'other', activeMs: HOUR, idleMs: 0, foregroundMs: HOUR, activeShare: 1 },
    ];
    summary.totals = { activeMs: HOUR, idleMs: 0, foregroundMs: HOUR };
    return { range, summary, loading: false, stale: false, error: null, reload: () => {} };
  },
}));
vi.mock('../../../apps/desktop/src/hooks/useToolHistory', () => ({
  useToolHistory: () => {
    const active = { figma: 3 * HOUR, blender: HOUR, secret: 5 * HOUR };
    return {
      history: {
        days: [{ day: '2026-12-04', activeByApplication: active }],
        applications: Object.entries(active).map(([id, ms]) => ({ applicationId: id, name: id, activeMs: ms, foregroundMs: ms })),
      },
      loading: false,
      stale: false,
      error: null,
      reload: () => {},
    };
  },
}));

describe('Activities', () => {
  const html = renderToStaticMarkup(createElement(TimeView));

  it('opens with the tools chart, above the filters that do not apply to it', () => {
    const order = ['Activities</h1>', 'Tools over time</h2>', 'aria-label="Report filters"'].map((text) => html.indexOf(text));
    expect(order[0]).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('says where the time comes from, not which range the filters below have', () => {
    expect(html).toContain('Activities</h1><p class="app-page__subtitle">Recorded on this device</p>');
  });

  it('gives an application one colour in the chart and in the tables', () => {
    // Second in the 90 days' registry order, although it is alone in the page's own range.
    const swatch = '--c:var(--sp-series-2)';
    const legend = /<ul class="sp-legend"[^>]*>.*?<\/ul>/.exec(html)?.[0] ?? '';
    expect(legend).toMatch(new RegExp(`${swatch.replace(/[()]/g, '\\$&')}"[^>]*></span><span class="sp-truncate">blender<`));
    const usage = /<span class="app-table__app">.*?<\/span><span[^>]*>blender</.exec(html)?.[0] ?? '';
    expect(usage).toContain(swatch);
  });

  it('leaves applications excluded from reports out of the chart', () => {
    expect(html).toContain('figma');
    expect(html).not.toContain('secret');
  });
});
