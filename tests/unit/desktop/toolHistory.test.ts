import { describe, expect, it } from 'vitest';

import type { ApplicationDefinition, TrackingEvent } from '../../../packages/shared-types/src';
import { resolveRange, startOfLocalDay, summarize } from '../../../packages/time-engine/src';
import type { UsageSummary } from '../../../packages/time-engine/src';
import { colorFor, OTHER_COLOR, SERIES_COLORS } from '../../../apps/desktop/src/lib/colors';
import { addDaysToKey } from '../../../apps/desktop/src/lib/days';
import {
  excludedApplicationIds,
  HISTORY_DAYS,
  joinToolHistory,
  OTHER_TOOLS_ID,
  pageApplicationColors,
  toolsOverTime,
} from '../../../apps/desktop/src/lib/toolHistory';
import type { ToolHistory } from '../../../apps/desktop/src/lib/toolHistory';

const HOUR = 3_600_000;
const TODAY = '2026-12-04';
const NONE: ReadonlySet<string> = new Set();

const app = (id: string, sortOrder: number, includeInReports = true): ApplicationDefinition => ({
  id,
  displayName: id.toUpperCase(),
  category: 'other',
  matchers: [],
  enabled: true,
  includeInReports,
  builtIn: true,
  sortOrder,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

/** A history from hours per application, one record per day, ending today; missing days are empty. */
function historyOf(...lastDays: Array<Record<string, number>>): ToolHistory {
  const days = Array.from({ length: HISTORY_DAYS }, (_, index) => {
    const hours = lastDays[index - (HISTORY_DAYS - lastDays.length)] ?? {};
    return {
      day: addDaysToKey(TODAY, index + 1 - HISTORY_DAYS),
      activeByApplication: Object.fromEntries(Object.entries(hours).map(([id, value]) => [id, value * HOUR])),
    };
  });
  const totals = new Map<string, number>();
  for (const { activeByApplication } of days) {
    for (const [id, ms] of Object.entries(activeByApplication)) totals.set(id, (totals.get(id) ?? 0) + ms);
  }
  return {
    days,
    applications: [...totals].map(([applicationId, activeMs]) => ({ applicationId, name: applicationId, activeMs, foregroundMs: activeMs })),
  };
}

const colorsOf = (history: ToolHistory) => pageApplicationColors(history, [], []);
const pick = (history: ToolHistory, dayCount = 90, hidden = NONE) => toolsOverTime(history, dayCount, colorsOf(history), hidden);
const ids = (result: { series: ReadonlyArray<{ id: string }> }) => result.series.map((series) => series.id);

/** Every day's series add up to that day's visible active time. */
function expectReconciled(history: ToolHistory, dayCount: number, hidden = NONE) {
  const result = pick(history, dayCount, hidden);
  expect(result.days).toHaveLength(dayCount);
  result.days.forEach((day, index) => {
    const source = history.days[history.days.length - dayCount + index]!;
    const expected = Object.entries(source.activeByApplication).reduce((sum, [id, ms]) => sum + (hidden.has(id) ? 0 : ms), 0);
    expect(day.day).toBe(source.day);
    expect(day.values).toHaveLength(result.series.length);
    expect(day.values.reduce((sum, ms) => sum + ms, 0)).toBe(expected);
    expect(day.totalMs).toBe(expected);
  });
  expect(result.totalMs).toBe(result.days.reduce((sum, day) => sum + day.totalMs, 0));
}

describe('toolsOverTime: which applications are named', () => {
  it('has no series and only empty days without any time', () => {
    const result = pick(historyOf());
    expect(result.series).toEqual([]);
    expect(result.totalMs).toBe(0);
    expect(result.days).toHaveLength(90);
    expect(result.days.every((day) => day.totalMs === 0 && day.values.length === 0)).toBe(true);
  });

  it('names one application, or five, without an "Other apps"', () => {
    expect(ids(pick(historyOf({ a: 1 })))).toEqual(['a']);
    expect(ids(pick(historyOf({ a: 5, b: 4, c: 3, d: 2, e: 1 })))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('names a sixth application too: folding one alone would only hide its name', () => {
    expect(ids(pick(historyOf({ a: 6, b: 5, c: 4, d: 3, e: 2, f: 1 })))).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('folds two or more into one neutral "Other apps" on top', () => {
    const history = historyOf({ a: 7, b: 6, c: 5, d: 4, e: 3, f: 2, g: 1 });
    const result = pick(history);
    expect(ids(result)).toEqual(['a', 'b', 'c', 'd', 'e', OTHER_TOOLS_ID]);
    expect(result.series[5]).toEqual({ id: OTHER_TOOLS_ID, label: 'Other apps', color: OTHER_COLOR });
    expect(result.days[89]!.values[5]).toBe(3 * HOUR);
    expectReconciled(history, 90);
  });

  /** Seven applications long ago, then only `week` on the last day. */
  const long = { a: 90, b: 80, c: 70, d: 60, e: 50, f: 40, g: 30 };
  const lately = (week: Record<string, number>, before: Record<string, number> = long) =>
    historyOf(before, ...Array.from({ length: 40 }, () => ({})), week);

  it('names the leaders of a short range, although nine applications share eight colours', () => {
    const history = lately({ x: 9, y: 8, a: 1, b: 1 });
    expect(ids(pick(history))).toEqual(['a', 'b', 'c', 'd', 'e', OTHER_TOOLS_ID]);
    const week = pick(history, 7);
    expect(ids(week)).toEqual(['a', 'b', 'x', 'y']);
    expect(week.series.map((series) => series.color)).not.toContain(OTHER_COLOR);
    expect(new Set(week.series.map((series) => series.color)).size).toBe(4);
    expectReconciled(history, 7);
  });

  it('names a tool adopted this week that is used more than everything else', () => {
    const before = { ...long, h: 20 };
    const history = historyOf(before, ...Array.from({ length: 40 }, () => ({})), ...Array.from({ length: 7 }, () => ({ fresh: 2, a: 0.5 })));
    expect(ids(pick(history, 7))).toEqual(['a', 'fresh']);
  });

  it('gives a single leftover its name, in the neutral colour when it has none of its own', () => {
    const history = historyOf({ a: 6, b: 5, c: 4 });
    const colors = new Map([['a', SERIES_COLORS[0]!], ['b', SERIES_COLORS[1]!]]);
    expect(toolsOverTime(history, 90, colors, NONE).series[2]).toEqual({ id: 'c', label: 'c', color: OTHER_COLOR });
  });

  it('names the top of every range first when the ranges lead with more than eight applications', () => {
    // 90 days: a–e. 30 days: p–t. This week: u–y.
    const month = { p: 9, q: 8, r: 7, s: 6, t: 5 };
    const history = historyOf(long, ...Array.from({ length: 40 }, () => ({})), month, ...Array.from({ length: 20 }, () => ({})), { u: 4.4, v: 4.3, w: 4.2, x: 4.1, y: 4 });
    expect(ids(pick(history))).toEqual(['a', 'b', 'c', 'd', 'e', OTHER_TOOLS_ID]);
    expect(ids(pick(history, 30))).toContain('p');
    expect(ids(pick(history, 7))).toContain('u');
    // The rest would look like "Other apps" beside it, so it is part of it.
    for (const dayCount of [90, 30, 7]) {
      expect(pick(history, dayCount).series.filter((series) => series.color === OTHER_COLOR).map((series) => series.id)).toEqual([OTHER_TOOLS_ID]);
      expectReconciled(history, dayCount);
    }
  });

  it('breaks ties the same way every time: by 90-day time, then by id', () => {
    const equal = { g: 1, f: 1, e: 1, d: 1, c: 1, b: 1, a: 1 };
    expect(ids(pick(historyOf(equal)))).toEqual(['a', 'b', 'c', 'd', 'e', OTHER_TOOLS_ID]);
    const history = historyOf({ g: 5 }, ...Array.from({ length: 10 }, () => ({})), equal);
    expect(ids(pick(history, 7))).toEqual(['g', 'a', 'b', 'c', 'd', OTHER_TOOLS_ID]);
  });
});

describe('toolsOverTime: ranges', () => {
  // Over 90 days a > b > c; this week the other way round.
  const history = historyOf({ a: 30, b: 20, c: 10 }, ...Array.from({ length: 29 }, () => ({})), { a: 1, b: 2, c: 3 }, {}, { b: 1 });

  it('slices the same history to the last days, today last', () => {
    for (const dayCount of [90, 30, 7]) {
      const { days } = pick(history, dayCount);
      expect(days).toHaveLength(dayCount);
      expect(days[0]!.day).toBe(addDaysToKey(TODAY, 1 - dayCount));
      expect(days[dayCount - 1]!.day).toBe(TODAY);
    }
  });

  it('keeps the stacking order and the colours of the 90 days in every range', () => {
    const quarter = pick(history, 90);
    expect(ids(quarter)).toEqual(['a', 'b', 'c']);
    expect(pick(history, 30).series).toEqual(quarter.series);
    expect(pick(history, 7).series).toEqual(quarter.series);
  });

  it('adds up to every day total in every range', () => {
    for (const dayCount of [90, 30, 7]) expectReconciled(history, dayCount);
  });

  it('leaves hidden applications out of the series and the totals', () => {
    const hidden = new Set(['b']);
    expect(ids(pick(history, 90, hidden))).toEqual(['a', 'c']);
    expect(pick(history, 7, hidden).days[6]!.totalMs).toBe(0);
    expectReconciled(history, 90, hidden);
  });
});

describe('pageApplicationColors', () => {
  const applications = ['a', 'b', 'c', 'd', 'old', 'secret'].map((id, index) => app(id, index, id !== 'secret'));
  const usage = (...names: string[]) => names.map((applicationId) => ({ applicationId, activeMs: HOUR, foregroundMs: HOUR }));

  it("uses the page's own usage until there is a history", () => {
    expect([...pageApplicationColors(null, usage('c', 'b'), applications)]).toEqual([
      ['b', SERIES_COLORS[0]],
      ['c', SERIES_COLORS[1]],
    ]);
  });

  it("is decided by the 90 days, whatever the page's own range shows", () => {
    const history = historyOf({ b: 1, d: 4 }, { c: 2 });
    const colors = pageApplicationColors(history, [], applications);
    expect([colorFor(colors, 'b'), colorFor(colors, 'c'), colorFor(colors, 'd')]).toEqual(SERIES_COLORS.slice(0, 3));
    for (const page of [usage('d'), usage('c', 'd'), usage('a', 'b'), usage('old', 'a')]) {
      const next = pageApplicationColors(history, page, applications);
      for (const [id, color] of colors) expect(next.get(id)).toBe(color);
      // An application only in the page's range gets a slot nobody else has.
      const used = page.map((item) => colorFor(next, item.applicationId));
      expect(used).not.toContain(OTHER_COLOR);
      expect(new Set(next.values()).size).toBe(next.size);
    }
  });

  it('gives excluded applications free slots, so showing them repaints nothing', () => {
    const history = historyOf({ secret: 9, a: 2, d: 1 });
    const colors = pageApplicationColors(history, [], applications);
    expect(colorFor(colors, 'a')).toBe(SERIES_COLORS[0]);
    expect(colorFor(colors, 'd')).toBe(SERIES_COLORS[1]);
    expect(colorFor(colors, 'secret')).toBe(SERIES_COLORS[2]);
    expect(excludedApplicationIds(applications)).toEqual(new Set(['secret']));
  });

  const nine = historyOf({ a: 9, b: 8, c: 7, d: 6, e: 5, f: 4, g: 3, h: 2, i: 1 });
  const slots = (colors: ReadonlyMap<string, string>, names: string) => [...names].map((id) => colorFor(colors, id));

  it('uses all eight slots before it folds', () => {
    const colors = pageApplicationColors(nine, [], applications);
    expect(new Set(slots(colors, 'abcdefgh'))).toEqual(new Set(SERIES_COLORS));
    expect(colorFor(colors, 'i')).toBe(OTHER_COLOR);
  });

  it("lets the page's applications take the slots of those neither it nor the chart shows", () => {
    const without = pageApplicationColors(nine, [], applications);
    const colors = pageApplicationColors(nine, usage('i', 'h', 'a'), applications);
    expect(colorFor(colors, 'i')).toBe(colorFor(without, 'g'));
    expect(colorFor(colors, 'g')).toBe(OTHER_COLOR);
    expect(slots(colors, 'abcdefh')).toEqual(slots(without, 'abcdefh'));
    // The chart keeps its own, even when the page shows none of them.
    const crowded = pageApplicationColors(nine, usage('f', 'g', 'h', 'i', 'j'), applications);
    expect(slots(crowded, 'abcde')).toEqual(slots(without, 'abcde'));
    expect(slots(crowded, 'fghij').filter((color) => color === OTHER_COLOR)).toHaveLength(2);
  });

  it('never swaps colours when only the ranking on the page changes', () => {
    const page = (busy: string) => usage('h', 'i', 'j', 'k').map((item) => ({ ...item, activeMs: item.applicationId === busy ? 9 : 1 }));
    const [before, after] = ['i', 'j'].map((busy) => pageApplicationColors(historyOf({ a: 9, b: 8, c: 7, d: 6, e: 5, f: 4, g: 3 }), page(busy).slice(0, 3), applications));
    expect(slots(after!, 'hij')).toEqual(slots(before!, 'hij'));
    expect(slots(before!, 'hij')).not.toContain(OTHER_COLOR);
  });

  it('colours the leaders of the chart even when they are excluded applications the page shows', () => {
    const history = historyOf({ a: 9, b: 8, c: 7, d: 6, e: 5, f: 4, g: 3, h: 2, secret: 20 });
    expect(colorFor(pageApplicationColors(history, [], applications), 'secret')).toBe(OTHER_COLOR);
    expect(colorFor(pageApplicationColors(history, [], applications, NONE), 'secret')).not.toBe(OTHER_COLOR);
  });

  it('gives the chart and the tables the same colours', () => {
    const history = historyOf({ a: 3, b: 2, c: 1 }, { d: 4 });
    const colors = pageApplicationColors(history, usage('b', 'd'), applications);
    for (const series of toolsOverTime(history, 90, colors, NONE).series) expect(series.color).toBe(colorFor(colors, series.id));
  });
});

describe('joinToolHistory', () => {
  // Clocks go back in New York on 1 November 2026: that local day is 25 hours long.
  const timeZone = 'America/New_York';
  const day = '2026-11-03';
  const now = startOfLocalDay(day, timeZone) + 12 * HOUR;
  const applications = [app('figma', 0), app('blender', 1), app('secret', 2, false)];

  let nextId = 0;
  const event = (applicationId: string, startMs: number, hours: number): TrackingEvent => ({
    id: `event-${(nextId += 1)}`,
    userId: null,
    deviceId: 'device',
    applicationId,
    applicationName: applicationId,
    kind: 'active',
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(startMs + hours * HOUR).toISOString(),
    durationSeconds: hours * 3600,
    activeSeconds: hours * 3600,
    idleSeconds: 0,
    projectId: null,
    taskId: null,
    source: 'foreground' as TrackingEvent['source'],
    syncStatus: 'pending' as TrackingEvent['syncStatus'],
    state: 'closed' as TrackingEvent['state'],
    endReason: null,
    revision: 1,
  });

  const midnight = startOfLocalDay(day, timeZone);
  const events = [
    event('figma', startOfLocalDay('2026-10-20', timeZone) + 9 * HOUR, 3),
    // The whole 25-hour day.
    event('blender', startOfLocalDay('2026-11-01', timeZone), 25),
    // Across midnight into today: one hour on each side.
    event('secret', midnight - HOUR, 2),
    event('figma', midnight + 2 * HOUR, 4),
  ];
  const report = (from: number, to: number, zone = timeZone): UsageSummary =>
    summarize(events, {
      range: resolveRange('custom', {
        now,
        timeZone: zone,
        customStart: addDaysToKey(day, from),
        customEnd: addDaysToKey(day, to),
      }),
      applications,
      includeExcluded: true,
    });
  const finished = report(1 - HISTORY_DAYS, -2);
  const recent = report(-1, 0);

  it('joins the finished and the recent days into 90 local days, across a clock change', () => {
    const history = joinToolHistory(finished, recent, applications)!;
    expect(history.days).toHaveLength(HISTORY_DAYS);
    expect(history.days[0]!.day).toBe(addDaysToKey(day, 1 - HISTORY_DAYS));
    expect(history.days[HISTORY_DAYS - 1]!.day).toBe(day);
    expect(history.days.find((item) => item.day === '2026-11-01')!.activeByApplication).toEqual({ blender: 25 * HOUR });

    const active = Object.fromEntries(history.applications.map((usage) => [usage.applicationId, usage.activeMs / HOUR]));
    expect(active).toEqual({ figma: 7, blender: 25, secret: 2 });

    // The chart's day totals are the reports' day totals.
    const shown = toolsOverTime(history, HISTORY_DAYS, pageApplicationColors(history, [], applications), NONE);
    expect(shown.days.map((item) => item.totalMs)).toEqual([...finished.byDay, ...recent.byDay].map((item) => item.activeMs));
    expect(shown.totalMs).toBe(finished.totals.activeMs + recent.totals.activeMs);
  });

  it('is null while the two parts belong to different days or time zones', () => {
    expect(joinToolHistory(finished, report(0, 1), applications)).toBeNull();
    expect(joinToolHistory(finished, report(-1, 0, 'America/Toronto'), applications)).toBeNull();
  });

  it('names applications as the registry does now, and deleted ones as last recorded', () => {
    const named = joinToolHistory(finished, recent, [{ ...app('figma', 0), displayName: 'Figma 2' }])!;
    expect(named.applications.map((usage) => usage.name).sort()).toEqual(['BLENDER', 'Figma 2', 'SECRET']);
  });
});
