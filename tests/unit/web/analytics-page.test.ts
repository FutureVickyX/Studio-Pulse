/// <reference types="vite/client" />

/** The Analytics page itself: which reports it draws from, with every answer already in the cache. */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StackedAreaChart } from '@studio-pulse/ui';

import { WorkspaceContext, keys } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import type { MySession, MySessionsQuery, ToolReports } from '../../../apps/web/src/lib/api';
import {
  ALL_PROJECTS,
  analyticsSummaryKey,
  newestSessionsKey,
  preferencesKey,
  resolveAnalyticsRange,
  resolveScope,
  summaryParams,
  toolReportsKey,
} from '../../../apps/web/src/lib/analytics';
import type { ProjectFilter, RangeChoice, ReportRow } from '../../../apps/web/src/lib/analytics';
import { TIME_ZONE } from '../../../apps/web/src/lib/format';
import { clearQueries, seedQueryData, useQuery } from '../../../apps/web/src/lib/store';
import { AnalyticsView } from '../../../apps/web/src/views/AnalyticsView';

// The real cache, with a note of every key the page asks for.
vi.mock(import('../../../apps/web/src/lib/store'), async (original) => {
  const store = await original();
  return { ...store, useQuery: vi.fn(store.useQuery) as typeof store.useQuery };
});
vi.mock(import('@studio-pulse/ui'), async (original) => {
  const ui = await original();
  return { ...ui, StackedAreaChart: vi.fn(ui.StackedAreaChart) };
});
/** The day with time on it, as the chart was given it. */
const drawn = () => vi.mocked(StackedAreaChart).mock.lastCall?.[0].data.find((point) => point.key === DAY)?.values;
const askedForTools = () => new Set(vi.mocked(useQuery).mock.calls.map(([key]) => key).filter((key) => key?.includes(':tools:')));

const H = 3_600_000;
const NOW = Date.UTC(2026, 10, 12, 12);
const DAY = '2026-11-11';

function row(dimension: ReportRow['dimension'], over: Partial<ReportRow>): ReportRow {
  return {
    dimension, bucketStart: null, userId: null, applicationId: null, applicationName: null, projectId: null, taskId: null, unattributed: null,
    activeMs: 0, idleMs: 0, entryCount: 0, overlapMs: 0, teammatesVisible: null, ...over,
  };
}
/** A report with all its time on one day, split between applications. */
const report = (apps: Record<string, number>, activeMs = Object.values(apps).reduce((sum, ms) => sum + ms, 0)): ReportRow[] => [
  row('total', { activeMs, entryCount: 1, teammatesVisible: false }),
  row('period', { bucketStart: DAY, activeMs, entryCount: 1 }),
  ...Object.entries(apps).map(([id, ms]) => row('application', { applicationId: id, applicationName: id.toUpperCase(), activeMs: ms, entryCount: 1 })),
];

function request(range: RangeChoice, projectFilter: ProjectFilter = ALL_PROJECTS) {
  const resolved = resolveAnalyticsRange(range, { now: NOW, timeZone: TIME_ZONE });
  if (!resolved.ok) throw new Error(resolved.message);
  const scope = resolveScope({ view: 'mine', me: 'u1', teammatesVisible: false });
  return summaryParams({ workspaceId: 'ws', range: resolved.range, bucket: 'day', scope, projectFilter, applicationId: null });
}

function render(range: RangeChoice, projectFilter: ProjectFilter = ALL_PROJECTS): string {
  const saved = JSON.stringify({ version: 1, range, projectFilter });
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => (key === preferencesKey('u1', 'ws') ? saved : null), setItem: () => {} } });
  const value = {
    client: {}, members: [], workspaces: [], workspace: { id: 'ws', name: 'Northwind', role: 'owner', timeEntryVisibility: 'private' },
    user: { id: 'u1', email: null, displayName: 'Ana Member' }, nav: { location: {}, navigate: () => {}, openTask: () => {} }, memberName: String,
    reloadWorkspaces: async () => {},
  } as unknown as WorkspaceContextValue;
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, createElement(AnalyticsView)));
}
const legend = (html: string) => [...html.matchAll(/<li class="sp-legend__item">.*?<span class="sp-truncate">(.*?)<\/span>/gs)].map((match) => match[1]);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  seedQueryData(keys.projects('ws'), []);
  seedQueryData(keys.tasks('ws'), []);
});
afterEach(() => {
  clearQueries();
  vi.mocked(useQuery).mockClear();
  vi.mocked(StackedAreaChart).mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Analytics: Recent sessions', () => {
  const last7 = resolveAnalyticsRange({ preset: 'last7' }, { now: NOW, timeZone: TIME_ZONE });
  if (!last7.ok) throw new Error(last7.message);
  const query: MySessionsQuery = {
    workspaceId: 'ws', userId: 'u1', startIso: new Date(last7.range.startMs).toISOString(), endIso: new Date(last7.range.endMs).toISOString(),
  };
  const session = (id: string, app: string, startMs: number): MySession => ({
    id, application_id: app, application_name: app.toUpperCase(), kind: 'active', active_ms: H / 2, idle_ms: 0, project_id: null, task_id: null,
    started_at: new Date(startMs).toISOString(), ended_at: new Date(startMs + H / 2).toISOString(),
  });
  const card = (html: string) => html.slice(html.indexOf('Recent sessions'));
  const asked = () => new Set(vi.mocked(useQuery).mock.calls.map(([key]) => key).filter((key) => key?.includes(':newest:')));

  it('stacks each application’s sessions, the one used last first, from the page’s own report', () => {
    const reports = report({ blender: 5 * H, figma: 2 * H });
    seedQueryData(analyticsSummaryKey(request({ preset: 'last7' })), reports.map((line) => (line.applicationId === 'blender' ? { ...line, entryCount: 30 } : line)));
    seedQueryData(newestSessionsKey(query, ['blender', 'figma']), new Map([
      ['blender', Array.from({ length: 11 }, (_, index) => session(`b${index}`, 'blender', NOW - (index + 5) * H))],
      ['figma', [session('f1', 'figma', NOW - H)]],
    ]));
    const html = card(render({ preset: 'last7' }));
    expect(html.indexOf('FIGMA')).toBeGreaterThan(0);
    expect(html.indexOf('FIGMA')).toBeLessThan(html.indexOf('BLENDER'));
    expect(html).toContain('30 sessions');
    expect(html).toContain('5h 00m');
    // One report for the page and this card: nothing else is added up.
    expect(new Set(vi.mocked(useQuery).mock.calls.map(([key]) => key).filter((key) => key?.includes(':summary:') && !key.includes(':tools:'))).size).toBe(2);
  });

  it('waits for the sessions before it lists anything, also when the report has no time', () => {
    seedQueryData(analyticsSummaryKey(request({ preset: 'last7' })), report({ figma: 2 * H }));
    expect(card(render({ preset: 'last7' }))).toContain('Loading sessions');
    expect(asked()).toEqual(new Set([newestSessionsKey(query, ['figma'])]));

    vi.mocked(useQuery).mockClear();
    seedQueryData(analyticsSummaryKey(request({ preset: 'last7' })), report({}));
    expect(card(render({ preset: 'last7' }))).toContain('Loading sessions');
    expect(asked()).toEqual(new Set([newestSessionsKey(query, [])]));
    seedQueryData(newestSessionsKey(query, []), new Map());
    expect(card(render({ preset: 'last7' }))).toContain('No sessions in this range');
    // Another device covered all of its time.
    seedQueryData(newestSessionsKey(query, []), new Map([['figma', [session('f1', 'figma', NOW - H)]]]));
    expect(card(render({ preset: 'last7' }))).toContain('FIGMA');
  });

  it('follows the Unattributed filter, in the count and in the sessions', () => {
    const unattributed = { kind: 'unattributed' } as const;
    seedQueryData(analyticsSummaryKey(request({ preset: 'last7' }, unattributed)), report({ figma: 2 * H }));
    render({ preset: 'last7' }, unattributed);
    expect(asked()).toEqual(new Set([newestSessionsKey({ ...query, unattributedOnly: true }, ['figma'])]));
  });
});

describe('Analytics: Tools over time', () => {
  const week = request({ preset: 'last7' });

  it('waits for the reports of the applications, with the totals already readable', () => {
    seedQueryData(analyticsSummaryKey(week), report({ figma: 2 * H, blender: H }));
    const html = render({ preset: 'last7' });
    expect(askedForTools()).toEqual(new Set([toolReportsKey(week, ['blender', 'figma'])]));
    expect(html).toContain('Loading tools over time');
    expect(html).not.toContain('class="sp-area"');
    expect(html).toContain('3h 00m');
  });

  it('draws them once they are read, most active first', () => {
    seedQueryData(analyticsSummaryKey(week), report({ blender: H, figma: 2 * H }));
    seedQueryData<ToolReports>(toolReportsKey(week, ['blender', 'figma']), {
      total: report({ figma: 2 * H, blender: H }),
      byApplication: new Map([['blender', report({ blender: H })], ['figma', report({ figma: 2 * H })]]),
    });
    const html = render({ preset: 'last7' });
    expect(html).toContain('class="sp-area"');
    expect(legend(html).slice(0, 2)).toEqual(['FIGMA', 'BLENDER']);
    expect(drawn()).toEqual([2 * H, H]);
    expect(html).not.toContain('Other apps');
  });

  it('never mixes two readings: time that is newer than the chart does not turn up under "Other apps"', () => {
    const named = { a: 7 * H, b: 6 * H, c: 5 * H, d: 4 * H, e: 3 * H };
    const all = { ...named, f: H, g: H };
    // Three more hours in the first application since the chart's reports were read.
    seedQueryData(analyticsSummaryKey(week), report({ ...all, a: 10 * H }));
    seedQueryData<ToolReports>(toolReportsKey(week, Object.keys(named)), {
      total: report(all),
      byApplication: new Map(Object.entries(named).map(([id, ms]) => [id, report({ [id]: ms })])),
    });
    const html = render({ preset: 'last7' });
    expect(html).toContain('30h 00m');
    expect(drawn()).toEqual([7 * H, 6 * H, 5 * H, 4 * H, 3 * H, 2 * H]);
  });

  it('needs no further report for one application', () => {
    seedQueryData(analyticsSummaryKey(week), report({ figma: 2 * H }));
    const html = render({ preset: 'last7' });
    expect(askedForTools().size).toBe(0);
    expect(html).toContain('class="sp-area"');
    expect(legend(html)[0]).toBe('FIGMA');
    expect(drawn()).toEqual([2 * H]);
  });

  it('asks for none on a single day of one’s own, which is a timeline', () => {
    const day = request({ preset: 'yesterday' });
    seedQueryData(analyticsSummaryKey(day), report({ figma: 2 * H, blender: H }));
    const html = render({ preset: 'yesterday' });
    expect(html).toContain('Activity through the day');
    expect(askedForTools().size).toBe(0);
  });

  it('says once that a range has no time: no empty time cards under the chart', () => {
    seedQueryData(analyticsSummaryKey(week), report({}));
    const html = render({ preset: 'last7' });
    expect(html).toContain('No recorded time in this range');
    expect(html).not.toContain('No application time in this range');
    expect(html).toContain('My tasks');
  });
});
