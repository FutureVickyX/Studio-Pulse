/**
 * The last 90 local days of tool use, for the "Tools over time" chart: finished days joined with
 * yesterday and today, one colour map for Home and Activities, and the major tools of a chosen range.
 * Pure, unit-tested (tests/unit/desktop/toolHistory.test.ts).
 */

import type { ApplicationDefinition } from '@studio-pulse/shared-types';
import type { DayUsage, UsageSummary } from '@studio-pulse/time-engine';
import { assignApplicationColors, colorFor, OTHER_COLOR, SERIES_COLORS, SERIES_SLOT_COUNT } from './colors';
import type { ColorCandidate } from './colors';
import { addDaysToKey } from './days';
import type { FinishedDays } from './finishedDays';

/** Days of history, including today: the longest range. */
export const HISTORY_DAYS = 90;

/** Applications drawn by name; the rest are one neutral series. */
export const MAJOR_TOOLS = 5;

export const OTHER_TOOLS_ID = 'other-apps';

export type ToolRange = 'last90' | 'last30' | 'last7';

export const TOOL_RANGES: ReadonlyArray<{ value: ToolRange; label: string; days: number }> = [
  { value: 'last90', label: 'Last 3 months', days: HISTORY_DAYS },
  { value: 'last30', label: 'Last 30 days', days: 30 },
  { value: 'last7', label: 'Last 7 days', days: 7 },
];

export interface ToolUsage extends ColorCandidate {
  name: string;
}

export interface ToolHistory {
  /** One entry per local day, oldest first, today last. */
  days: ReadonlyArray<Pick<DayUsage, 'day' | 'activeByApplication'>>;
  /** Every application seen in those days, including those excluded from reports. */
  applications: readonly ToolUsage[];
}

/**
 * The finished days and the recent ones (yesterday and today) as one history. Null when they don't
 * meet: one of them still belongs to the previous day or time zone, around midnight or after
 * travelling.
 */
export function joinToolHistory(
  finished: FinishedDays,
  recent: UsageSummary,
  applications: readonly ApplicationDefinition[],
): ToolHistory | null {
  const lastFinished = finished.range.days[finished.range.days.length - 1];
  const [firstRecent] = recent.range.days;
  if (!lastFinished || !firstRecent || addDaysToKey(lastFinished, 1) !== firstRecent) return null;
  if (finished.range.timeZone !== recent.range.timeZone) return null;

  const names = new Map(applications.map((app) => [app.id, app.displayName]));
  const used = new Map<string, ToolUsage>();
  // The recent days last: for a deleted application the most recent name wins.
  for (const usage of [...finished.byApplication, ...recent.byApplication]) {
    const earlier = used.get(usage.applicationId);
    used.set(usage.applicationId, {
      applicationId: usage.applicationId,
      name: names.get(usage.applicationId) ?? usage.name,
      activeMs: usage.activeMs + (earlier?.activeMs ?? 0),
      foregroundMs: usage.foregroundMs + (earlier?.foregroundMs ?? 0),
    });
  }
  return { days: [...finished.byDay, ...recent.byDay], applications: [...used.values()] };
}

/** Ids of applications marked "not in reports". */
export function excludedApplicationIds(applications: readonly ApplicationDefinition[]): Set<string> {
  return new Set(applications.filter((app) => !app.includeInReports).map((app) => app.id));
}

const byId = (a: { applicationId: string }, b: { applicationId: string }) =>
  a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0;
const byUse = (a: ColorCandidate, b: ColorCandidate) =>
  b.activeMs - a.activeMs || b.foregroundMs - a.foregroundMs || byId(a, b);

/**
 * One colour per application, the same on Home and Activities. The eight most active applications of
 * the 90 days have the slots. Beyond eight, the least used of them give theirs up: first to the major
 * tools of every range of the chart, then to those in the page's own usage. So the chart's range never
 * repaints an application, and the page's range only moves slots the chart does not need. Without a
 * history the page's own usage decides.
 */
export function pageApplicationColors(
  history: ToolHistory | null,
  pageUsage: readonly ColorCandidate[],
  applications: readonly ApplicationDefinition[],
  /** Applications the chart leaves out. */
  hiddenIds: ReadonlySet<string> = excludedApplicationIds(applications),
): Map<string, string> {
  const order = new Map(applications.map((app, index) => [app.id, app.sortOrder * 10_000 + index]));
  if (!history) return assignApplicationColors(pageUsage, order);

  const excluded = excludedApplicationIds(applications);
  const ranked = [...history.applications].sort(byUse);
  const all = ranked.map((usage) => usage.applicationId);
  const colors = assignApplicationColors(
    ranked.filter((usage) => !excluded.has(usage.applicationId)).slice(0, SERIES_SLOT_COUNT),
    order,
  );

  const place = new Map(all.map((id, index) => [id, index]));
  const placeOf = (id: string) => place.get(id) ?? all.length;
  const orderOf = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  /** Gives the first of `ids` the free slots, then those of the least used applications outside `keep`. */
  const claim = (ids: readonly string[], keep: ReadonlySet<string>) => {
    const missing = ids.filter((id) => !colors.has(id));
    const taken = new Set(colors.values());
    const spare = [...colors.keys()].filter((id) => !keep.has(id)).sort((a, b) => placeOf(b) - placeOf(a));
    const given = spare.slice(0, Math.max(0, missing.length - (SERIES_SLOT_COUNT - taken.size)));
    for (const id of given) {
      taken.delete(colors.get(id)!);
      colors.delete(id);
    }
    const slots = SERIES_COLORS.filter((color) => !taken.has(color));
    // Registry order, like the other slots: a change in the ranking alone never swaps colours.
    missing
      .slice(0, slots.length)
      .sort((a, b) => orderOf(a) - orderOf(b) || (a < b ? -1 : 1))
      .forEach((id, index) => colors.set(id, slots[index]!));
  };

  // The excluded applications: into free slots only, so that showing them repaints nothing.
  claim(all, new Set(all));
  const charted = new Set(chartedTools(history, hiddenIds).slice(0, SERIES_SLOT_COUNT));
  claim([...charted], charted);
  const shown = [...pageUsage].sort(byUse).map((usage) => usage.applicationId);
  claim(shown, new Set([...charted, ...shown]));
  return colors;
}

/** The major tools of every range, the most important first: all of the 90 days', then the leaders of the others. */
function chartedTools(history: ToolHistory, hiddenIds: ReadonlySet<string>): string[] {
  const [longest = [], ...others] = TOOL_RANGES.map(({ days }) => {
    const { ranked } = rankTools(history, days, hiddenIds);
    return ranked.slice(0, majorCount(ranked.length)).map((usage) => usage.applicationId);
  });
  const leaders = Array.from({ length: MAJOR_TOOLS + 1 }, (_, place) => others.flatMap((ids) => ids[place] ?? []));
  return [...new Set([...longest, ...leaders.flat()])];
}

/** Folding one application alone would hide its name and save nothing. */
const majorCount = (tools: number) => (tools === MAJOR_TOOLS + 1 ? tools : MAJOR_TOOLS);

/** The last `dayCount` days without the hidden applications, and who was active in them, most active first. */
function rankTools(history: ToolHistory, dayCount: number, hiddenIds: ReadonlySet<string>) {
  const days = history.days.slice(-dayCount).map(({ day, activeByApplication }) => ({
    day,
    active: new Map(Object.entries(activeByApplication).filter(([id, ms]) => ms > 0 && !hiddenIds.has(id))),
  }));
  const activeInRange = new Map<string, number>();
  for (const { active } of days) {
    for (const [id, ms] of active) activeInRange.set(id, (activeInRange.get(id) ?? 0) + ms);
  }
  // Stable sorts: equal time in the range keeps the 90-day order.
  const stacked = history.applications.filter((usage) => activeInRange.has(usage.applicationId)).sort(byUse);
  const ranked = [...stacked].sort((a, b) => activeInRange.get(b.applicationId)! - activeInRange.get(a.applicationId)!);
  return { days, stacked, ranked };
}

export interface ToolSeries {
  id: string;
  label: string;
  color: string;
}

export interface ToolDay {
  day: string;
  /** Active ms per series, in the order of `series`. */
  values: number[];
  totalMs: number;
}

export interface ToolsOverTime {
  /** Bottom of the stack first. */
  series: ToolSeries[];
  /** Oldest first. */
  days: ToolDay[];
  totalMs: number;
}

/**
 * The major tools of the last `dayCount` days: the most active ones by name and the rest as one
 * neutral series on top, named "Other apps" unless it is a single application. An application
 * without a colour of its own always goes there: beside it, it would look the same. The stack follows
 * the 90-day usage, largest at the bottom, so changing the range never reorders it.
 */
export function toolsOverTime(
  history: ToolHistory,
  dayCount: number,
  colors: ReadonlyMap<string, string>,
  hiddenIds: ReadonlySet<string>,
): ToolsOverTime {
  const { days, stacked, ranked } = rankTools(history, dayCount, hiddenIds);
  const nameable = ranked.filter((usage) => colorFor(colors, usage.applicationId) !== OTHER_COLOR);
  const major = new Set(nameable.slice(0, majorCount(ranked.length)));
  const named = stacked.filter((usage) => major.has(usage));
  const folded = stacked.filter((usage) => !major.has(usage));

  const series: ToolSeries[] = named.map((usage) => ({
    id: usage.applicationId,
    label: usage.name,
    color: colorFor(colors, usage.applicationId),
  }));
  const [single] = folded;
  if (single) {
    series.push(folded.length === 1
      ? { id: single.applicationId, label: single.name, color: OTHER_COLOR }
      : { id: OTHER_TOOLS_ID, label: 'Other apps', color: OTHER_COLOR });
  }

  const toolDays = days.map<ToolDay>(({ day, active }) => {
    const values = named.map((usage) => active.get(usage.applicationId) ?? 0);
    if (folded.length > 0) values.push(folded.reduce((sum, usage) => sum + (active.get(usage.applicationId) ?? 0), 0));
    return { day, values, totalMs: values.reduce((sum, ms) => sum + ms, 0) };
  });
  return { series, days: toolDays, totalMs: toolDays.reduce((sum, day) => sum + day.totalMs, 0) };
}
