/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { resolveRange, summarize } from '../../../packages/time-engine/src';
import { HomeView } from '../../../apps/desktop/src/views/HomeView';
import { TimeView } from '../../../apps/desktop/src/views/TimeView';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 12);

const fixture = vi.hoisted(() => ({
  pending: false,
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
  useTrackerStatus: () => ({ data: undefined }),
  useNow: () => NOW,
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({ useAccount: () => ({ data: undefined }) }));
// The page shows today, when only Blender ran.
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => {
    const range = resolveRange('today', { now: NOW, timeZone: 'UTC' });
    const summary = summarize([], { range, applications: fixture.applications });
    summary.byApplication = [
      { applicationId: 'blender', name: 'blender', category: 'other', activeMs: HOUR, idleMs: 0, foregroundMs: HOUR, activeShare: 1 },
    ];
    summary.timeline = [{ id: 'e1', applicationId: 'blender', kind: 'active', startMs: NOW - HOUR, endMs: NOW, open: false }];
    summary.totals = { activeMs: HOUR, idleMs: 0, foregroundMs: HOUR };
    return { range, summary, loading: false, stale: false, error: null, reload: () => {}, timeZone: 'UTC', anchorMs: NOW };
  },
}));
vi.mock('../../../apps/desktop/src/hooks/useToolHistory', () => ({
  useToolHistory: () => {
    const active = { figma: 3 * HOUR, blender: HOUR, secret: 5 * HOUR };
    return {
      pending: fixture.pending,
      history: fixture.pending ? null : {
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

  it('shades the chart by the stack, and gives an application one colour in the timeline and the tables', () => {
    const legends = [...html.matchAll(/<ul class="sp-legend"[^>]*>.*?<\/ul>/g)].map((match) => match[0]);
    // The chart: Figma has the most time in the 90 days, then Blender.
    expect(legends[0]).toMatch(/--c:var\(--sp-stack-1\)"[^>]*><\/span><span class="sp-truncate">figma</);
    expect(legends[0]).toMatch(/--c:var\(--sp-stack-2\)"[^>]*><\/span><span class="sp-truncate">blender</);
    // Below it: second in the 90 days' registry order, although it is alone in the page's own range.
    const swatch = '--c:var(--sp-series-2)';
    expect(legends[1]).toContain(swatch);
    const usage = /<span class="app-table__app">.*?<\/span><span[^>]*>blender</.exec(html)?.[0] ?? '';
    expect(usage).toContain(swatch);
  });

  it('has no list or table that repeats a chart', () => {
    expect(html).toContain('Timeline</h2>');
    expect(html).not.toMatch(/<details|as a (list|table)/);
  });

  it('leaves applications excluded from reports out of the chart', () => {
    expect(html).toContain('figma');
    expect(html).not.toContain('secret');
  });
});

describe('Colours of Home and Activities', () => {
  const page = (view: 'home' | 'activities') =>
    renderToStaticMarkup(view === 'home' ? createElement(HomeView, { onNavigate: () => {}, onSignIn: () => {} }) : createElement(TimeView));

  it('are the same for the same day', () => {
    for (const view of ['home', 'activities'] as const) {
      const colors = new Set([...page(view).matchAll(/--c:(var\(--sp-series-[^)]*\))/g)].map(([, color]) => color));
      expect([...colors], view).toEqual(['var(--sp-series-2)']);
    }
  });

  it('leaves the bars on Home one colour: each has its name beside it', () => {
    const bars = /<ul class="sp-barlist"[^>]*>.*?<\/ul>/.exec(page('home'))?.[0] ?? '';
    expect(new Set([...bars.matchAll(/--c:([^";]*)/g)].map((match) => match[1]))).toEqual(new Set(['var(--sp-accent)']));
  });

  it('are not shown before they are final', () => {
    fixture.pending = true;
    try {
      for (const view of ['home', 'activities'] as const) {
        const html = page(view);
        expect(html, view).toContain('sp-skeleton');
        expect(html, view).not.toMatch(/--sp-(series|stack)-/);
      }
    } finally {
      fixture.pending = false;
    }
  });
});
