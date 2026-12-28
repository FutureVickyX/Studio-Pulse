/// <reference types="vite/client" />
// The presentational components import the '@studio-pulse/ui' entry, which loads an SVG asset; the
// reference above gives the root type check the asset module types the web app's tsconfig has.

/**
 * The presentational Analytics components (`apps/web/src/views/analytics`), rendered to static
 * markup with fixture view models. The view models are built by the real `lib/analytics.ts`
 * functions from fixture report rows, so what is rendered here is what the container renders.
 */

import { createElement } from 'react';
import type { FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  ALL,
  EVERYONE,
  allowedBuckets,
  analyticsFootnote,
  applicationColors,
  applicationItems,
  applicationOptions,
  assignedProjects,
  createReportLabels,
  encodeProjectFilter,
  memberItems,
  periodSeries,
  majorTools,
  previousReferenceShort,
  previousReferenceText,
  privacyNote,
  projectFilterOptions,
  projectItems,
  projectProgressRows,
  reportTotals,
  resolveAnalyticsRange,
  splitReport,
  summarizeTaskProgress,
  taskItems,
  timeOfOptions,
  toolsOverTime,
  unattributedTime,
  upcomingDeadlines,
} from '../../../apps/web/src/lib/analytics';
import type { MemberItem, ReportRange, ReportRow } from '../../../apps/web/src/lib/analytics';
import type { MySession } from '../../../apps/web/src/lib/api';
import type { Problem } from '../../../apps/web/src/lib/errors';
import type { Project, Task } from '../../../apps/web/src/lib/model';
import {
  ActivityCard,
  AnalyticsFootnote,
  AnalyticsHeaderActions,
  AnalyticsToolbar,
  ApplicationsCard,
  AssignedProjectsCard,
  CardBody,
  LiveRegion,
  MembersCard,
  MyTasksCard,
  PrivacyNote,
  ProjectInsights,
  ProjectsCard,
  RecentSessionsCard,
  SessionPageRows,
  SummaryTiles,
  TaskProgressCard,
  TimeByTaskCard,
  TimeZoneNotice,
  WorkspacePrivatePanel,
  dayTimeline,
  focusAfterDelete,
  sessionGroups,
  sessionPage,
  sessionRows,
  sessionsDescription,
  taskListItems,
} from '../../../apps/web/src/views/analytics';
import type {
  ActivityCardProps,
  AnalyticsToolbarProps,
  ProjectInsightsProps,
  ProjectsCardProps,
  RecentSessionsCardProps,
  SummaryTilesProps,
  WorkspacePrivatePanelProps,
} from '../../../apps/web/src/views/analytics';

// Dates and times follow the browser's language: British here, so days come before months.
vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));

// ---------------------------------------------------------------------------------------------
// Rendering and markup helpers
// ---------------------------------------------------------------------------------------------

/** Every markup rendered by this file: the wording and structure checks at the end read it all. */
const RENDERED: string[] = [];

function render<P extends object>(component: FunctionComponent<P>, props: P): string {
  const html = renderToStaticMarkup(createElement(component, props));
  RENDERED.push(html);
  return html;
}

const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" };
const decode = (value: string) => value.replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => ENTITIES[entity] ?? entity);
/** The text a reader gets: tags dropped (with a space, so neighbouring cells stay apart). */
const text = (html: string) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
/** Every element of one tag as its opening tag's text. */
const tags = (html: string, tag: string) => html.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? [];
const attribute = (tag: string, name: string) => {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return value === undefined ? null : decode(value);
};
/** The text of every `<tag ...attr...>…</tag>` whose opening tag contains `marker`. */
function inner(html: string, tag: string, marker = ''): string[] {
  const found: string[] = [];
  for (const match of html.matchAll(new RegExp(`<${tag}\\b([^>]*)>(.*?)</${tag}>`, 'gs'))) {
    if ((match[1] ?? '').includes(marker)) found.push(text(match[2] ?? ''));
  }
  return found;
}
const columnHeaders = (html: string) => inner(html, 'th', 'scope="col"');
const rowHeaders = (html: string) => inner(html, 'th', 'scope="row"');
const captions = (html: string) => inner(html, 'caption');
/** The `aria-label` of every loading placeholder (`SkeletonLines`). */
const loadingLabels = (html: string) =>
  tags(html, 'div')
    .filter((tag) => attribute(tag, 'role') === 'status' && attribute(tag, 'aria-label') !== null)
    .map((tag) => attribute(tag, 'aria-label'));
const emptyTitles = (html: string) => inner(html, 'p', 'sp-empty__title');
const ariaLabels = (html: string, tag: string, className: string) =>
  tags(html, tag)
    .filter((candidate) => (attribute(candidate, 'class') ?? '').split(' ').includes(className))
    .map((candidate) => attribute(candidate, 'aria-label'));

/** A duration as `formatDuration` writes it: "3h 05m", "45m", "30s". */
const DURATION = /\b\d+h \d{2}m\b|\b\d+m\b|\b\d+s\b/;

// ---------------------------------------------------------------------------------------------
// Fixtures: one workspace, three people, a week of recorded time
// ---------------------------------------------------------------------------------------------

const H = 3_600_000;
const M = 60_000;
const WS = 'ws-1';
const ME = 'u-mira';
const ANA = 'u-ana';
const ZOE = 'u-zoe';
const ZONE = 'UTC';
const NOW = Date.parse('2026-11-12T15:00:00Z');
const TODAY = '2026-11-12';
const noop = () => {};

const MEMBERS = [
  { userId: ZOE, displayName: 'Zoe' },
  { userId: ME, displayName: 'Mira' },
  { userId: ANA, displayName: 'Ana' },
];

function project(overrides: Partial<Project> & Pick<Project, 'id' | 'name'>): Project {
  return {
    workspace_id: WS,
    description: '',
    status: 'active',
    created_by: ME,
    created_at: '2026-10-01T09:00:00Z',
    updated_at: '2026-10-01T09:00:00Z',
    lead_id: null,
    start_date: null,
    due_date: null,
    version: 1,
    ...overrides,
  };
}

function task(overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task {
  return {
    workspace_id: WS,
    project_id: null,
    description: '',
    status: 'todo',
    priority: 'normal',
    assignee_id: null,
    created_by: ME,
    due_date: null,
    start_date: null,
    estimated_minutes: null,
    completed_at: null,
    created_at: '2026-10-01T09:00:00Z',
    updated_at: '2026-10-01T09:00:00Z',
    version: 1,
    ...overrides,
  };
}

const PROJECTS: readonly Project[] = [
  project({ id: 'p1', name: 'Brand refresh', lead_id: ME }),
  project({ id: 'p2', name: 'Annual report' }),
];

const TASKS: readonly Task[] = [
  task({ id: 't1', title: 'Logo set', project_id: 'p1', status: 'in_progress', assignee_id: ME, due_date: '2026-11-10', estimated_minutes: 180 }),
  task({ id: 't2', title: 'Colour tokens', project_id: 'p1', status: 'in_review', assignee_id: ME, due_date: '2026-11-14' }),
  task({ id: 't3', title: 'Cover layout', project_id: 'p2', status: 'done', assignee_id: ANA, completed_at: '2026-11-09T10:00:00Z' }),
  task({ id: 't4', title: 'Font licences', status: 'todo', assignee_id: ME }),
];

const LABELS = createReportLabels({ projects: PROJECTS, tasks: TASKS, members: MEMBERS });

function row(dimension: ReportRow['dimension'], overrides: Partial<ReportRow>): ReportRow {
  return {
    dimension,
    bucketStart: null,
    userId: null,
    applicationId: null,
    applicationName: null,
    projectId: null,
    taskId: null,
    unattributed: null,
    activeMs: 0,
    idleMs: 0,
    entryCount: 0,
    overlapMs: 0,
    teammatesVisible: null,
    ...overrides,
  };
}

/** Rows shared by both reports; the Workspace report adds member rows and its own total. */
const BREAKDOWN: readonly ReportRow[] = [
  row('period', { bucketStart: '2026-11-10', activeMs: 2 * H, idleMs: 20 * M, entryCount: 4 }),
  row('period', { bucketStart: '2026-11-11', activeMs: 90 * M, idleMs: 10 * M, entryCount: 3 }),
  row('period', { bucketStart: '2026-11-12', activeMs: 90 * M, idleMs: 30 * M, entryCount: 3 }),
  row('project', { projectId: null, unattributed: true, activeMs: 30 * M, idleMs: 20 * M, entryCount: 1 }),
  row('project', { projectId: null, unattributed: false, activeMs: 30 * M, entryCount: 1 }),
  row('project', { projectId: 'p2', unattributed: false, activeMs: 1 * H, idleMs: 10 * M, entryCount: 2 }),
  row('project', { projectId: 'p1', unattributed: false, activeMs: 3 * H, idleMs: 30 * M, entryCount: 5 }),
  row('task', { taskId: 't1', projectId: 'p1', activeMs: 2 * H, idleMs: 20 * M, entryCount: 3 }),
  row('task', { taskId: 't2', projectId: 'p1', activeMs: 1 * H, idleMs: 10 * M, entryCount: 2 }),
  row('task', { taskId: 't3', projectId: 'p2', activeMs: 1 * H, idleMs: 10 * M, entryCount: 2 }),
  row('task', { taskId: 't4', projectId: null, activeMs: 30 * M, entryCount: 1 }),
  row('task', { taskId: null, projectId: null, activeMs: 30 * M, idleMs: 20 * M, entryCount: 1 }),
  row('application', { applicationId: 'figma', applicationName: 'Figma', activeMs: 3 * H, idleMs: 40 * M, entryCount: 5 }),
  row('application', { applicationId: 'adobe-photoshop', applicationName: 'Adobe Photoshop', activeMs: 2 * H, idleMs: 20 * M, entryCount: 4 }),
];

const MINE = splitReport([row('total', { activeMs: 5 * H, idleMs: 1 * H, entryCount: 9, overlapMs: 10 * M, teammatesVisible: false }), ...BREAKDOWN]);

/** Zoe, last in the alphabet, has by far the most time; Ana, first, the least. */
const TEAM = splitReport([
  row('total', { activeMs: 15 * H, idleMs: 2 * H, entryCount: 30, teammatesVisible: true }),
  row('member', { userId: ZOE, activeMs: 9 * H, idleMs: 30 * M, entryCount: 14 }),
  row('member', { userId: ME, activeMs: 5 * H, idleMs: 1 * H, entryCount: 9 }),
  row('member', { userId: ANA, activeMs: 1 * H, idleMs: 30 * M, entryCount: 7 }),
  ...BREAKDOWN,
]);

function rangeOf(preset: 'today' | 'yesterday' | 'last7'): ReportRange {
  const result = resolveAnalyticsRange({ preset }, { now: NOW, timeZone: ZONE });
  if (!result.ok) throw new Error(result.message);
  return result.range;
}

const WEEK = rangeOf('last7');
const COLORS = applicationColors(MINE.applications);
const APPLICATIONS = applicationItems(MINE.applications);
const PROJECT_ITEMS = projectItems(MINE.projects, LABELS);
const TASK_ITEMS = taskItems(MINE.tasks, LABELS);
const MY_SELECTION = { projectFilter: { kind: 'all' as const }, assigneeId: ME };
const ALL_SELECTION = { projectFilter: { kind: 'all' as const }, assigneeId: null };

const NETWORK: Problem = { kind: 'network', message: 'You appear to be offline. Check the connection and try again.' };
const READY = { loading: false, problem: null };
const LOADING = { loading: true, problem: null };
const FAILED = { loading: false, problem: NETWORK, onRetry: noop };

const SESSIONS: readonly MySession[] = [
  {
    id: 's2',
    started_at: '2026-11-12T09:05:00Z',
    ended_at: '2026-11-12T10:35:00Z',
    application_id: 'figma',
    application_name: 'Figma',
    kind: 'active',
    active_ms: 90 * M,
    idle_ms: 0,
    project_id: 'p1',
    task_id: 't1',
  },
  {
    id: 's1',
    started_at: '2026-11-11T23:50:00Z',
    ended_at: '2026-11-12T00:20:00Z',
    application_id: 'adobe-photoshop',
    application_name: 'Adobe Photoshop',
    kind: 'idle',
    active_ms: 0,
    idle_ms: 30 * M,
    project_id: null,
    task_id: null,
  },
];

// ---------------------------------------------------------------------------------------------
// Card frame
// ---------------------------------------------------------------------------------------------

describe('CardBody', () => {
  const base = { loadingLabel: 'Loading things', emptyTitle: 'Nothing here', emptyText: 'Add something.', children: createElement('p', null, 'The data') };

  it('shows a labelled skeleton while loading and nothing else', () => {
    const html = render(CardBody, { ...base, loading: true, empty: false });
    expect(loadingLabels(html)).toEqual(['Loading things']);
    expect(text(html)).toBe('');
  });

  it('shows the specific empty message, or the data', () => {
    const empty = render(CardBody, { ...base, loading: false, empty: true });
    expect(emptyTitles(empty)).toEqual(['Nothing here']);
    expect(text(empty)).toBe('Nothing here Add something.');
    expect(text(render(CardBody, { ...base, loading: false, empty: false }))).toBe('The data');
  });

  it('shows a failed read as a banner with Retry, above the data it still has', () => {
    const html = render(CardBody, { ...base, loading: false, empty: false, problem: NETWORK, onRetry: noop, problemTitle: 'Couldn’t load the tasks' });
    expect(text(html)).toContain('Couldn’t load the tasks');
    expect(text(html)).toContain(NETWORK.message);
    expect(inner(html, 'button')).toEqual(['Retry']);
    expect(text(html)).toContain('The data');
    // A failure with nothing loaded shows the banner, not the empty message or a skeleton.
    const nothing = render(CardBody, { ...base, loading: true, empty: true, problem: NETWORK });
    expect(text(nothing)).toContain(NETWORK.message);
    expect(loadingLabels(nothing)).toEqual([]);
    expect(emptyTitles(nothing)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------------------------

describe('SummaryTiles', () => {
  const base: SummaryTilesProps = {
    who: null,
    loading: false,
    totals: reportTotals(MINE.total),
    unattributed: unattributedTime(MINE.projects),
    projectFiltered: false,
    previous: { status: 'hidden' },
  };
  /** Each tile's label as it is read out: whose time, the name, without the "i" button after it. */
  const tileLabels = (html: string) =>
    [...html.matchAll(/<span class="sp-stat__label">(.*?)<\/span>(?=<button|<\/span><span)/gs)].map((match) => text(match[1] ?? ''));
  const reference = (html: string) => [...html.matchAll(/<span class="web-analytics-ref">(.*?)<\/span>/gs)].map((match) => text(match[1] ?? ''));
  const ready = (range: ReportRange, ms: number) => ({
    status: 'ready' as const,
    text: previousReferenceShort(range, ms),
    detail: previousReferenceText(range, ms),
  });
  const tileValues = (html: string) => inner(html, 'span', 'sp-stat__value');

  it('shows Active, In foreground, Unattributed and Sessions', () => {
    const html = render(SummaryTiles, base);
    expect(tileLabels(html)).toEqual(['Active', 'In foreground', 'Unattributed', 'Sessions']);
    expect(tileValues(html)).toEqual(['5h 00m', '6h 00m', '30m', '9']);
    expect(inner(html, 'span', 'sp-stat__meta')).toEqual(['With keyboard or mouse input', '1h 00m idle', 'Active, no project or task', 'Synced in this range']);
  });

  it('keeps the definitions behind an "i" that names itself', () => {
    const tips = ariaLabels(render(SummaryTiles, base), 'button', 'sp-info');
    expect(tips).toHaveLength(3);
    expect(tips[0]).toBe('An enabled application was in the foreground with input within the idle threshold.');
    for (const tip of tips) expect((tip ?? '').length).toBeGreaterThan(20);
  });

  it('shows no previous-period line when told not to', () => {
    const html = render(SummaryTiles, base);
    expect(html).not.toContain('web-analytics-ref');
    expect(text(html)).not.toMatch(/previous/i);
  });

  it('keeps the previous period’s dates, and "(today still in progress)" when the range includes today, in the "i"', () => {
    expect(WEEK.includesToday).toBe(true);
    const withToday = render(SummaryTiles, { ...base, previous: ready(WEEK, 31 * H + 10 * M) });
    expect(reference(withToday)).toEqual(['Previous 7 days: 31h 10m']);
    expect(ariaLabels(withToday, 'button', 'sp-info')[0]).toMatch(/ Previous 7 days \(.+\): 31h 10m \(today still in progress\)\.$/);

    const yesterday = rangeOf('yesterday');
    expect(yesterday.includesToday).toBe(false);
    const closed = render(SummaryTiles, { ...base, previous: ready(yesterday, 4 * H) });
    expect(reference(closed)).toEqual(['Previous day: 4h 00m']);
    expect(closed).not.toContain('still in progress');
  });

  it('states the previous total as a plain figure: no change, no arrow, no percentage', () => {
    const html = render(SummaryTiles, { ...base, previous: ready(WEEK, 2 * H) });
    expect(text(html)).not.toMatch(/[↑↓▲▼▴▾%]|[+−]\s?\d|-\d/);
    expect(text(html)).not.toMatch(/\b(up|down|more|less|increase|decrease)\b/i);
  });

  it('has its own loading and failed states for the previous period', () => {
    expect(reference(render(SummaryTiles, { ...base, previous: { status: 'loading' } }))).toEqual(['Previous period: loading…']);
    const failed = render(SummaryTiles, { ...base, previous: { status: 'error', onRetry: noop } });
    expect(reference(failed)).toEqual(['Previous period unavailable. Retry']);
  });

  it('marks every tile busy and shows no figures while loading', () => {
    const html = render(SummaryTiles, { ...base, loading: true, totals: null, unattributed: null });
    const tiles = tags(html, 'div').filter((tag) => attribute(tag, 'class') === 'sp-stat');
    expect(tiles).toHaveLength(4);
    expect(tiles.every((tag) => attribute(tag, 'aria-busy') === 'true')).toBe(true);
    expect(tileValues(html)).toEqual([]);
    expect(text(html)).not.toMatch(DURATION);
  });

  it('replaces Unattributed with Idle under a project filter', () => {
    const html = render(SummaryTiles, { ...base, projectFiltered: true });
    expect(tileLabels(html)).toEqual(['Active', 'In foreground', 'Idle', 'Sessions']);
    expect(tileValues(html)).toEqual(['5h 00m', '6h 00m', '1h 00m', '9']);
  });

  it('reads out whose time it is when it is not the viewer’s own, without repeating it on screen', () => {
    const html = render(SummaryTiles, { ...base, who: 'Everyone you can see', totals: reportTotals(TEAM.total) });
    expect(tileLabels(html)).toEqual([
      'Everyone you can see · Active',
      'Everyone you can see · In foreground',
      'Everyone you can see · Unattributed',
      'Everyone you can see · Sessions',
    ]);
    expect(html.match(/<span class="sp-visually-hidden">Everyone you can see · <\/span>/g)).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------------------------
// Tools over time
// ---------------------------------------------------------------------------------------------

describe('ActivityCard', () => {
  /** Each application's own report has the same buckets as the total: here the week's last three days. */
  const periodsOf = (active: readonly number[]) =>
    ['2026-11-10', '2026-11-11', '2026-11-12'].map((bucketStart, index) => row('period', { bucketStart, activeMs: active[index] ?? 0 }));
  const chart = toolsOverTime({
    tools: majorTools(MINE.applications),
    reports: {
      total: MINE.periods,
      byApplication: new Map([['figma', periodsOf([1 * H, 1 * H, 1 * H])], ['adobe-photoshop', periodsOf([1 * H, 30 * M, 30 * M])]]),
    },
    range: { fromDay: WEEK.fromDay, toDay: WEEK.toDay, bucket: 'day' },
    today: TODAY,
  });
  const base: ActivityCardProps = {
    who: null,
    loading: false,
    hasTime: true,
    tools: { ...READY, chart },
    bucket: 'day',
    bucketChoice: 'auto',
    bucketOptions: allowedBuckets(WEEK.days),
    onBucketChange: noop,
    rangeLabel: WEEK.label,
  };

  it('stacks the applications with an accessible name and a legend, and no table under it', () => {
    const html = render(ActivityCard, base);
    expect(inner(html, 'h2')).toEqual(['Tools over time']);
    expect(ariaLabels(html, 'div', 'sp-area')).toEqual([`Active time per day by app, ${WEEK.label}. Use the arrow keys to step through the points.`]);
    expect(inner(html, 'li', 'sp-legend__item')).toEqual(['Figma', 'Adobe Photoshop']);
    expect(html).not.toMatch(/<details|<table/);
    expect(tags(html, 'select').map((tag) => attribute(tag, 'aria-label'))).toEqual(['Bucket']);
    expect(loadingLabels(html)).toEqual([]);
    expect(emptyTitles(html)).toEqual([]);
  });

  it('shows a skeleton while loading, and no chart', () => {
    const html = render(ActivityCard, { ...base, loading: true, hasTime: false, tools: { ...LOADING, chart: null } });
    expect(loadingLabels(html)).toEqual(['Loading tools over time']);
    expect(html).not.toContain('sp-area');
  });

  it('describes the chart it shows, also while that is still the one of the last choice', () => {
    const html = render(ActivityCard, { ...base, bucket: 'week', rangeLabel: 'Last 90 days', tools: { ...READY, chart, bucket: 'day', rangeLabel: WEEK.label, stale: true } });
    expect(ariaLabels(html, 'div', 'sp-area')[0]).toContain(`Active time per day by app, ${WEEK.label}`);
    expect(text(html)).toContain('Active time per day in the most used apps.');
  });

  it('has its own loading and failed states for the time per application', () => {
    expect(loadingLabels(render(ActivityCard, { ...base, tools: { ...LOADING, chart: null } }))).toEqual(['Loading tools over time']);
    const failed = render(ActivityCard, { ...base, tools: { ...FAILED, chart: null } });
    expect(text(failed)).toContain('Couldn’t load the time per app');
    expect(inner(failed, 'button')).toEqual(['Retry']);
    expect(failed).not.toContain('sp-area');
  });

  it('says so when the range has no recorded time', () => {
    const html = render(ActivityCard, { ...base, hasTime: false });
    expect(emptyTitles(html)).toEqual(['No recorded time in this range']);
    expect(html).not.toContain('sp-area');
  });

  it('names the group in the title and the chart when the time is not the viewer’s', () => {
    const html = render(ActivityCard, { ...base, who: 'Everyone you can see' });
    expect(inner(html, 'h2')).toEqual(['Everyone you can see · Tools over time']);
    expect(ariaLabels(html, 'div', 'sp-area')[0]).toContain('Everyone you can see · Active time per day by app');
  });

  describe('single day (the viewer’s timeline)', () => {
    const dayStartMs = Date.parse('2026-11-12T00:00:00Z');
    const timeline = dayTimeline(SESSIONS, { dayStartMs, dayEndMs: dayStartMs + 24 * H, timeZone: ZONE, nowMs: NOW, colors: COLORS });
    const day = { ...base, rangeLabel: '12 Nov' };

    it('draws the day’s sessions as a labelled timeline instead of the chart', () => {
      const html = render(ActivityCard, { ...day, timeline: { ...READY, timeline } });
      expect(timeline.items).toHaveLength(2);
      expect(html).not.toContain('sp-area');
      const groups = tags(html, 'div').filter((tag) => attribute(tag, 'role') === 'group');
      expect(groups.map((tag) => attribute(tag, 'aria-label'))).toEqual(['Your sessions, 12 Nov. Use the arrow keys to step through intervals.']);
      expect(tags(html, 'select')).toEqual([]);
      expect(text(html)).toContain('Figma');
      expect(text(html)).toContain('Idle');
    });

    it('has loading, failed and empty states of its own', () => {
      expect(loadingLabels(render(ActivityCard, { ...day, timeline: { ...LOADING, timeline: null } }))).toEqual(['Loading the day’s sessions']);
      const failed = render(ActivityCard, { ...day, timeline: { ...FAILED, timeline: null } });
      expect(text(failed)).toContain(NETWORK.message);
      expect(inner(failed, 'button')).toContain('Retry');
      const none = dayTimeline([], { dayStartMs, dayEndMs: dayStartMs + 24 * H, timeZone: ZONE, nowMs: NOW, colors: COLORS });
      expect(emptyTitles(render(ActivityCard, { ...day, timeline: { ...READY, timeline: none } }))).toEqual(['No sessions on this day']);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Applications, projects, tasks
// ---------------------------------------------------------------------------------------------

describe('ApplicationsCard', () => {
  it('lists applications as labelled bars with idle named separately', () => {
    const html = render(ApplicationsCard, { who: null, loading: false, items: APPLICATIONS });
    expect(ariaLabels(html, 'ul', 'sp-barlist')).toEqual(['Time per application']);
    expect(html).toContain('aria-label="Figma: 3h 00m active, 40m idle"');
    expect(html).toContain('aria-label="Adobe Photoshop: 2h 00m active, 20m idle"');
    expect(text(html)).toContain('+ 40m idle');
  });

  it('has loading and empty states', () => {
    const loading = render(ApplicationsCard, { who: null, loading: true, items: [] });
    expect(loadingLabels(loading)).toEqual(['Loading applications']);
    expect(loading).not.toContain('sp-barlist');
    const empty = render(ApplicationsCard, { who: null, loading: false, items: [] });
    expect(emptyTitles(empty)).toEqual(['No application time in this range']);
    expect(empty).not.toContain('sp-barlist');
  });
});

describe('ProjectsCard', () => {
  const base: ProjectsCardProps = { who: null, loading: false, items: PROJECT_ITEMS, attributeHref: '#/time' };

  it('lists projects by active time with "No project (task time)" then "Unattributed" last', () => {
    const html = render(ProjectsCard, base);
    expect(PROJECT_ITEMS.map((item) => item.label)).toEqual(['Brand refresh', 'Annual report', 'No project (task time)', 'Unattributed']);
    expect(ariaLabels(html, 'ul', 'sp-barlist')).toEqual(['Active time per project']);
    const order = PROJECT_ITEMS.map((item) => html.indexOf(`aria-label="${item.label}: `));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('links to the Time page and says its ranges differ', () => {
    const html = render(ProjectsCard, base);
    const links = tags(html, 'a');
    expect(links).toHaveLength(1);
    expect(attribute(links[0] ?? '', 'href')).toBe('#/time');
    expect(attribute(links[0] ?? '', 'title')).toBe('The Time page uses its own fixed ranges, not this report’s range');
    expect(inner(html, 'a')).toEqual(['Attribute on the Time page →']);
    // Not offered for time that is not the viewer's own.
    expect(tags(render(ProjectsCard, { ...base, who: 'Everyone you can see', attributeHref: null }), 'a')).toEqual([]);
  });

  it('keeps each project’s foreground time and sessions a hover away, and shows no table', () => {
    const html = render(ProjectsCard, base);
    expect(html).toContain('aria-label="Brand refresh: 3h 00m active"');
    expect(html).not.toMatch(/<details|<table/);
  });

  it('has loading and empty states', () => {
    expect(loadingLabels(render(ProjectsCard, { ...base, loading: true, items: [] }))).toEqual(['Loading projects']);
    expect(emptyTitles(render(ProjectsCard, { ...base, items: [] }))).toEqual(['No time in this range']);
  });
});

describe('TimeByTaskCard', () => {
  it('lists tasks by active time, and only tasks', () => {
    const html = render(TimeByTaskCard, { who: null, loading: false, items: TASK_ITEMS });
    expect(ariaLabels(html, 'ul', 'sp-barlist')).toEqual(['Active time per task']);
    expect(html).toContain('aria-label="Logo set: 2h 00m active"');
    expect(html).not.toContain('Unattributed');
    expect(text(html)).toContain('Active time per task.');
    expect(html).not.toMatch(/<details|<table/);
  });

  it('says how many tasks there are when it shows the first ten', () => {
    const one = TASK_ITEMS[0]!;
    const items = Array.from({ length: 14 }, (_, index) => ({ ...one, key: `t${index}`, label: `Task ${index}` }));
    const html = render(TimeByTaskCard, { who: null, loading: false, items });
    expect(html.match(/aria-label="Task \d+: /g)).toHaveLength(10);
    expect(text(html)).toContain('The 10 of 14 tasks with the most active time.');
  });

  it('has loading and empty states', () => {
    expect(loadingLabels(render(TimeByTaskCard, { who: null, loading: true, items: [] }))).toEqual(['Loading time by task']);
    expect(emptyTitles(render(TimeByTaskCard, { who: null, loading: false, items: [] }))).toEqual(['No time on tasks in this range']);
  });
});

// ---------------------------------------------------------------------------------------------
// Members: alphabetical, never ordered by time
// ---------------------------------------------------------------------------------------------

describe('MembersCard', () => {
  const items = memberItems(TEAM.members, LABELS);
  const base = { loading: false, items, rangeLabel: WEEK.label };

  it('keeps the alphabetical order it is given, even when a later member has more time', () => {
    expect(items.map((item) => item.name)).toEqual(['Ana', 'Mira', 'Zoe']);
    expect(items.map((item) => item.activeMs)).toEqual([1 * H, 5 * H, 9 * H]);
    const html = render(MembersCard, base);
    expect(rowHeaders(html)).toEqual(['Ana', 'Mira', 'Zoe']);
    expect(text(html)).toContain('in alphabetical order');
  });

  it('never reorders by itself: the rows are shown exactly as given', () => {
    const given: MemberItem[] = [
      { userId: 'u-1', name: 'Bea', former: false, activeMs: 10 * M, idleMs: 0, foregroundMs: 10 * M, sessions: 1 },
      { userId: 'u-2', name: 'Cy', former: false, activeMs: 8 * H, idleMs: 0, foregroundMs: 8 * H, sessions: 6 },
      { userId: 'u-3', name: 'Dee', former: false, activeMs: 2 * H, idleMs: 0, foregroundMs: 2 * H, sessions: 2 },
    ];
    expect(rowHeaders(render(MembersCard, { ...base, items: given }))).toEqual(['Bea', 'Cy', 'Dee']);
  });

  it('has no sort buttons and no change or trend column', () => {
    const html = render(MembersCard, base);
    expect(columnHeaders(html)).toEqual(['Member', 'Active', 'Idle', 'In foreground', 'Sessions']);
    expect(tags(html, 'button')).toEqual([]);
    expect(html).not.toContain('aria-sort');
    expect(tags(html, 'th').every((tag) => attribute(tag, 'role') === null && attribute(tag, 'tabindex') === null)).toBe(true);
    expect(text(html)).not.toMatch(/change|trend|vs\.?\s|previous|%|[↑↓▲▼]/i);
    expect(captions(html)).toEqual([`Recorded time per member, ${WEEK.label}`]);
  });

  it('has loading and empty states', () => {
    expect(loadingLabels(render(MembersCard, { ...base, loading: true, items: [] }))).toEqual(['Loading members']);
    const empty = render(MembersCard, { ...base, items: [] });
    expect(emptyTitles(empty)).toEqual(['No recorded time in this range']);
    expect(empty).not.toContain('<table');
  });
});

// ---------------------------------------------------------------------------------------------
// Recent sessions
// ---------------------------------------------------------------------------------------------

describe('recent sessions: one row per application', () => {
  const item = (applicationId: string, label: string, sessions: number, foregroundMs: number) => ({
    key: applicationId, applicationId, label, sessions, activeMs: foregroundMs, idleMs: 0, foregroundMs,
  });
  /** `count` sessions of half an hour, an hour apart, the newest at `from`. */
  const sessionsOf = (applicationId: string, count: number, from: string): MySession[] =>
    Array.from({ length: count }, (_, index) => {
      const startMs = Date.parse(from) - index * H;
      return {
        ...SESSIONS[0]!, id: `${applicationId}-${index}`, application_id: applicationId, application_name: applicationId,
        started_at: new Date(startMs).toISOString(), ended_at: new Date(startMs + 30 * M).toISOString(), active_ms: 30 * M,
      };
    });
  const zone = { timeZone: ZONE, today: TODAY };
  const PHOTOSHOP = SESSIONS[1]!;
  const GROUPS = sessionGroups(
    [item('adobe-photoshop', 'Adobe Photoshop', 1, 30 * M), item('figma', 'Figma', 24, 12 * H)],
    new Map([['figma', sessionsOf('figma', 11, '2026-11-12T14:00:00Z')], ['adobe-photoshop', [PHOTOSHOP]]]),
    LABELS,
    zone,
  );
  const base: RecentSessionsCardProps = {
    ...READY,
    groups: GROUPS,
    page: 0,
    onPageChange: noop,
    open: [],
    onToggle: noop,
    renderSessions: () => null,
    timeZone: ZONE,
    onlyUnattributed: false,
    onOnlyUnattributedChange: noop,
  };
  const many = (count: number) =>
    sessionGroups(
      Array.from({ length: count }, (_, index) => item(`app-${index}`, `App ${index}`, 1, 30 * M)),
      new Map(Array.from({ length: count }, (_, index) => [`app-${index}`, sessionsOf(`app-${index}`, 1, new Date(NOW - index * H).toISOString())])),
      LABELS,
      zone,
    );
  const buttons = (html: string) => tags(html, 'button').map((tag) => [attribute(tag, 'aria-label'), / disabled=""/.test(tag)]);

  describe('sessionGroups', () => {
    it('lists each application once, the one used last first, with the report’s count and total', () => {
      expect(GROUPS.map((group) => [group.application, group.sessions, group.totalMs, group.latest.id])).toEqual([
        ['Figma', 24, 12 * H, 'figma-0'],
        ['Adobe Photoshop', 1, 30 * M, 's1'],
      ]);
    });

    it('counts the sessions themselves when all of them were read: two devices’ overlapping ones are listed too', () => {
      const groups = sessionGroups([item('figma', 'Figma', 1, H)], new Map([['figma', sessionsOf('figma', 2, '2026-11-12T14:00:00Z')]]), LABELS, zone);
      expect(groups[0]?.sessions).toBe(2);
    });

    it('lists an application the report has no time for: another device covered all of it', () => {
      const covered = sessionsOf('figma', 2, '2026-11-12T14:00:00Z');
      const groups = sessionGroups([], new Map([['figma', covered]]), LABELS, zone);
      expect(groups).toMatchObject([{ applicationId: 'figma', application: covered[0]!.application_name, sessions: 2 }]);
      expect(groups[0]?.totalMs).toBe(covered.reduce((sum, session) => sum + session.active_ms + session.idle_ms, 0));
    });

    it('leaves out an application whose sessions were not read', () => {
      expect(sessionGroups([item('figma', 'Figma', 3, H)], new Map(), LABELS, zone)).toEqual([]);
      expect(sessionGroups([item('figma', 'Figma', 3, H)], new Map([['figma', []]]), LABELS, zone)).toEqual([]);
    });
  });

  describe('sessionPage', () => {
    const eleven = sessionsOf('figma', 11, '2026-11-12T14:00:00Z');
    it('shows ten and knows from the eleventh that there are more', () => {
      const { sessions, ...range } = sessionPage(eleven, 0, 24);
      expect(sessions).toHaveLength(10);
      expect(range).toEqual({ first: 1, last: 10, total: 24, hasNext: true });
      expect(sessionPage(eleven, 1, 24)).toMatchObject({ first: 11, last: 20, total: 24, hasNext: true });
    });
    it('ends where the sessions end, whatever the report counted', () => {
      expect(sessionPage(eleven.slice(0, 4), 2, 24)).toMatchObject({ first: 21, last: 24, total: 24, hasNext: false });
      expect(sessionPage(eleven.slice(0, 5), 2, 24)).toMatchObject({ first: 21, last: 25, total: 25, hasNext: false });
      expect(sessionPage(eleven, 2, 24)).toMatchObject({ first: 21, last: 30, total: 31, hasNext: true });
    });
  });

  it('stacks an application’s sessions into one row that opens, and leaves a single session plain', () => {
    const html = render(RecentSessionsCard, base);
    expect(text(html)).toContain('Your own sessions in this range, one row per app, latest first. Times are in UTC.');
    expect(captions(html)).toEqual(['Your sessions, one row per app, latest first']);
    expect(columnHeaders(html)).toEqual(['Application', 'Kind', 'Day', 'Start–end', 'Duration', 'Project / task']);
    expect(rowHeaders(html)).toEqual(['Figma 24 sessions', 'Adobe Photoshop']);
    // The stacked row: its latest time and its total. Its button is the only one.
    expect(inner(html, 'button')).toEqual(['Figma 24 sessions']);
    expect(attribute(tags(html, 'button')[0] ?? '', 'aria-expanded')).toBe('false');
    expect(text(html)).toContain('12 Nov Latest 14:00 12h 00m');
    // The single session: today's columns.
    expect(text(html)).toContain('Adobe Photoshop Idle 11 Nov 23:50 – 00:20 (12 Nov) 30m Unattributed');
    expect(text(html)).toContain('Only unattributed');
  });

  it('opens a stacked row over its own sessions', () => {
    const html = render(RecentSessionsCard, {
      ...base,
      open: ['figma', 'adobe-photoshop'],
      renderSessions: (group, id) => createElement('tbody', { id }, createElement('tr', null, createElement('td', null, `The sessions of ${group.application}`))),
    });
    const toggle = tags(html, 'button')[0] ?? '';
    expect(attribute(toggle, 'aria-expanded')).toBe('true');
    expect(tags(html, 'tbody').map((tag) => attribute(tag, 'id'))).toContain(attribute(toggle, 'aria-controls'));
    // A single session has nothing to open.
    expect(text(html)).toContain('The sessions of Figma');
    expect(text(html)).not.toContain('The sessions of Adobe Photoshop');
  });

  it('shows ten applications at a time, with arrows that stop at the ends', () => {
    const first = render(RecentSessionsCard, { ...base, groups: many(14) });
    expect(rowHeaders(first)).toEqual(Array.from({ length: 10 }, (_, index) => `App ${index}`));
    expect(text(first)).toContain('1–10 of 14');
    expect(buttons(first)).toEqual([['Previous apps', true], ['Next apps', false]]);

    const second = render(RecentSessionsCard, { ...base, groups: many(14), page: 1 });
    expect(rowHeaders(second)).toEqual(['App 10', 'App 11', 'App 12', 'App 13']);
    expect(text(second)).toContain('11–14 of 14');
    expect(buttons(second)).toEqual([['Previous apps', false], ['Next apps', true]]);

    // Fewer applications than when the page was turned: the last page there is.
    expect(text(render(RecentSessionsCard, { ...base, groups: many(12), page: 5 }))).toContain('11–12 of 12');
    // Ten fit on one page: nothing to turn.
    expect(buttons(render(RecentSessionsCard, { ...base, groups: many(10) }))).toEqual([]);
  });

  it('lists an opened application’s sessions under the same columns, with arrows of their own', () => {
    const rows = sessionRows(SESSIONS, LABELS, zone);
    const page = { first: 11, last: 12, total: 12, hasNext: false };
    const props = { ...READY, id: 'open', application: 'Figma', rows, page, onPrevious: noop, onNext: noop };
    const html = render(SessionPageRows, props);
    expect(attribute(tags(html, 'tbody')[0] ?? '', 'id')).toBe('open');
    expect(rowHeaders(html)).toEqual(['Figma', 'Figma']);
    expect(text(html)).toContain('Active 12 Nov 09:05 – 10:35 1h 30m Brand refresh › Logo set');
    expect(text(html)).toContain('11–12 of 12');
    expect(buttons(html)).toEqual([['Previous Figma sessions', false], ['Next Figma sessions', true]]);
    // One page: no arrows.
    expect(buttons(render(SessionPageRows, { ...props, page: { first: 1, last: 2, total: 2, hasNext: false } }))).toEqual([]);
    // The next page failed: this one stays, with Retry.
    const failed = render(SessionPageRows, { ...props, ...FAILED });
    expect(text(failed)).toContain('Couldn’t load these sessions');
    expect(inner(failed, 'button')).toContain('Retry');
    expect(rowHeaders(failed)).toHaveLength(2);
  });

  it('has loading, failed and empty states', () => {
    const loading = render(RecentSessionsCard, { ...base, ...LOADING, groups: [] });
    expect(loadingLabels(loading)).toEqual(['Loading sessions']);
    expect(loading).not.toContain('<table');
    const failed = render(RecentSessionsCard, { ...base, ...FAILED, groups: [] });
    expect(text(failed)).toContain('Couldn’t load your sessions');
    expect(inner(failed, 'button')).toEqual(['Retry']);
    expect(emptyTitles(render(RecentSessionsCard, { ...base, groups: [] }))).toEqual(['No sessions in this range']);
    const filtered = render(RecentSessionsCard, { ...base, groups: [], onlyUnattributed: true });
    expect(emptyTitles(filtered)).toEqual(['No unattributed sessions in this range']);
  });

  it('follows the page’s Project and Application filters, and says so', () => {
    const filtered = render(RecentSessionsCard, {
      ...base,
      projectName: 'Brand refresh',
      applicationName: 'Adobe Photoshop',
      showUnattributedToggle: false,
    });
    expect(text(filtered)).toContain('Your own sessions in this range on Brand refresh in Adobe Photoshop, one row per app, latest first. Times are in UTC.');
    // Under a project filter "Only unattributed" could only empty the list: it is not offered.
    expect(text(filtered)).not.toContain('Only unattributed');
    // The page's Unattributed filter.
    const unattributed = render(RecentSessionsCard, { ...base, onlyUnattributed: true, applicationName: 'Figma', showUnattributedToggle: false });
    expect(text(unattributed)).toContain('Your own unattributed sessions in this range in Figma, one row per app, latest first.');
    expect(captions(unattributed)).toEqual(['Your sessions, one row per app, latest first, unattributed only']);
    expect(
      sessionsDescription({ timeZone: 'Europe/London', onlyUnattributed: false, projectName: null, applicationName: null }),
    ).toBe('Your own sessions in this range, one row per app, latest first. Times are in Europe/London.');
  });
});

// ---------------------------------------------------------------------------------------------
// Task cards (current state)
// ---------------------------------------------------------------------------------------------

describe('TaskProgressCard', () => {
  const summary = summarizeTaskProgress(TASKS, { ...MY_SELECTION, today: TODAY });

  it('shows the status breakdown, overdue and due soon, with the definition', () => {
    const html = render(TaskProgressCard, { ...READY, title: 'My task progress', summary });
    expect(inner(html, 'h2')).toEqual(['My task progress']);
    expect(inner(html, 'dt')).toEqual(['Inbox', 'To do', 'In progress', 'In review', 'Done', 'Overdue', 'Due in the next 7 days']);
    expect(inner(html, 'dd')).toEqual(['0', '1', '1', '1', '0', '1', '1']);
    expect(text(html)).toContain('Current status — not limited by dates or application.');
  });

  it('has loading, failed and empty states', () => {
    expect(loadingLabels(render(TaskProgressCard, { ...LOADING, title: 'Task progress', summary: null }))).toEqual(['Loading task progress']);
    const failed = render(TaskProgressCard, { ...FAILED, title: 'Task progress', summary: null });
    expect(text(failed)).toContain('Couldn’t load the tasks');
    expect(inner(failed, 'button')).toEqual(['Retry']);
    const none = summarizeTaskProgress([], { ...ALL_SELECTION, today: TODAY });
    expect(emptyTitles(render(TaskProgressCard, { ...READY, title: 'Task progress', summary: none }))).toEqual(['No tasks for this selection']);
  });
});

describe('MyTasksCard', () => {
  const summary = summarizeTaskProgress(TASKS, { ...MY_SELECTION, today: TODAY });
  const deadlines = taskListItems(upcomingDeadlines(TASKS, { ...MY_SELECTION, today: TODAY }), PROJECTS, { name: 'analytics' });

  it('counts the viewer’s tasks by status, then lists the open ones overdue or due soon as links', () => {
    const html = render(MyTasksCard, { ...READY, summary, deadlines, today: TODAY });
    expect(inner(html, 'h2')).toEqual(['My tasks']);
    expect(inner(html, 'dt')).toEqual(['Inbox', 'To do', 'In progress', 'In review', 'Done', 'Overdue', 'Due in the next 7 days']);
    expect(inner(html, 'a')).toEqual(['Logo set', 'Colour tokens']);
    expect(tags(html, 'a').map((tag) => attribute(tag, 'href'))).toEqual(['#/analytics?task=t1', '#/analytics?task=t2']);
    expect(ariaLabels(html, 'ul', 'web-rows')).toEqual(['Overdue or due in the next 7 days']);
    expect(text(html)).toContain('Brand refresh');
  });

  it('leaves the list out when nothing is due', () => {
    const html = render(MyTasksCard, { ...READY, summary, deadlines: [], today: TODAY });
    expect(html).not.toContain('web-rows');
    expect(emptyTitles(html)).toEqual([]);
  });

  it('has loading, failed and empty states', () => {
    expect(loadingLabels(render(MyTasksCard, { ...LOADING, summary: null, deadlines: [], today: TODAY }))).toEqual(['Loading your tasks']);
    expect(text(render(MyTasksCard, { ...FAILED, summary: null, deadlines: [], today: TODAY }))).toContain('Couldn’t load the tasks');
    const none = summarizeTaskProgress([], { ...MY_SELECTION, today: TODAY });
    expect(emptyTitles(render(MyTasksCard, { ...READY, summary: none, deadlines: [], today: TODAY }))).toEqual(['No tasks for this selection']);
  });
});

describe('ReportSettingsDialog: focus after deleting a saved view', () => {
  it('goes to the next view, else the previous one, else "Save current view…" (null)', () => {
    expect(focusAfterDelete(['v1', 'v2', 'v3'], 'v1')).toBe('v2');
    expect(focusAfterDelete(['v1', 'v2', 'v3'], 'v2')).toBe('v3');
    expect(focusAfterDelete(['v1', 'v2', 'v3'], 'v3')).toBe('v2');
    expect(focusAfterDelete(['v1'], 'v1')).toBeNull();
    expect(focusAfterDelete(['v1'], 'missing')).toBeNull();
  });
});

describe('AssignedProjectsCard', () => {
  const items = assignedProjects({ projects: PROJECTS, tasks: TASKS, me: ME, projectRows: MINE.projects, projectFilter: { kind: 'all' } });

  it('lists the projects the viewer leads or has open tasks in, with their active time', () => {
    const html = render(AssignedProjectsCard, { ...READY, items });
    expect(inner(html, 'a')).toEqual(['Brand refresh']);
    expect(attribute(tags(html, 'a')[0] ?? '', 'href')).toBe('#/projects/p1');
    expect(text(html)).toContain('Lead');
    expect(text(html)).toContain('2 open tasks');
    expect(text(html)).toContain('3h 00m active');
    // While the viewer's time loads, the rows show without it.
    expect(text(render(AssignedProjectsCard, { ...READY, items, timeLoading: true }))).not.toMatch(DURATION);
  });

  it('names the application filter: the time shown is in that application only', () => {
    const html = render(AssignedProjectsCard, { ...READY, items, applicationName: 'Figma' });
    expect(text(html)).toContain('Projects you lead or have open tasks in, with your active time in Figma in this range.');
    expect(text(html)).toContain('3h 00m active in Figma');
    expect(text(render(AssignedProjectsCard, { ...READY, items }))).toContain('with your active time in this range.');
  });

  it('shows no figure under the Unattributed filter (no project has time there)', () => {
    const unattributed = assignedProjects({ projects: PROJECTS, tasks: TASKS, me: ME, projectRows: MINE.projects, projectFilter: { kind: 'unattributed' } });
    const html = render(AssignedProjectsCard, { ...READY, items: unattributed });
    expect(inner(html, 'a')).toEqual(['Brand refresh']);
    expect(text(html)).not.toMatch(DURATION);
  });

  it('has loading, failed and empty states', () => {
    expect(loadingLabels(render(AssignedProjectsCard, { ...LOADING, items: [] }))).toEqual(['Loading projects']);
    expect(text(render(AssignedProjectsCard, { ...FAILED, items: [] }))).toContain('Couldn’t load the projects');
    expect(emptyTitles(render(AssignedProjectsCard, { ...READY, items: [] }))).toEqual(['No assigned projects']);
  });

  it('under a project filter that is not one of the viewer’s projects, says the filter hides them', () => {
    const none = assignedProjects({ projects: PROJECTS, tasks: TASKS, me: ME, projectRows: MINE.projects, projectFilter: { kind: 'project', id: 'p2' } });
    expect(none).toEqual([]);
    const html = render(AssignedProjectsCard, { ...READY, items: none, projectFiltered: true });
    expect(emptyTitles(html)).toEqual(['Not one of your assigned projects']);
    expect(text(html)).toContain('You don’t lead the selected project or have an open task in it. Choose All projects to see yours.');
  });
});

// ---------------------------------------------------------------------------------------------
// Privacy
// ---------------------------------------------------------------------------------------------

describe('PrivacyNote', () => {
  it('renders the three variants: private, visible to admins (as a member), visible to admins (as owner or admin)', () => {
    const variants = [
      [{ role: 'member', timeEntryVisibility: 'private' }, 'Time in this workspace is private to each person. You see only your own. Only the workspace owner can change this.'],
      [{ role: 'member', timeEntryVisibility: 'admins' }, 'Owners and admins can see members’ time in this workspace, including yours. You see only your own.'],
      [{ role: 'admin', timeEntryVisibility: 'admins' }, 'Includes the time of everyone in this workspace, including former members.'],
    ] as const;
    for (const [workspace, expected] of variants) {
      const html = render(PrivacyNote, { text: privacyNote(workspace) });
      expect(text(html)).toBe(expected);
      expect(attribute(tags(html, 'p')[0] ?? '', 'class')).toBe('web-analytics-note');
    }
    // An owner whose workspace is private sees the private note; the old "owner can share it" copy is gone.
    expect(privacyNote({ role: 'owner', timeEntryVisibility: 'private' })).toBe(variants[0][1]);
    expect(privacyNote({ role: 'owner', timeEntryVisibility: 'admins' })).toBe(variants[2][1]);
    expect(RENDERED.join('')).not.toMatch(/can share/i);
  });
});

describe('WorkspacePrivatePanel (teammates’ time not visible)', () => {
  const base: WorkspacePrivatePanelProps = {
    note: privacyNote({ role: 'member', timeEntryVisibility: 'private' }),
    tasks: READY,
    progress: summarizeTaskProgress(TASKS, { ...ALL_SELECTION, today: TODAY }),
    projectRows: projectProgressRows({ projects: PROJECTS, tasks: TASKS, selection: ALL_SELECTION, projectRows: null, labels: LABELS, today: TODAY }),
    onShowMyWork: noop,
  };

  it('renders no time figures: no tiles, no charts, no time columns, no durations', () => {
    const html = render(WorkspacePrivatePanel, base);
    expect(html).not.toContain('sp-stat');
    expect(html).not.toContain('sp-area');
    expect(html).not.toContain('sp-barlist');
    expect(html).not.toContain('sp-timeline');
    expect(html).not.toContain('<svg class="sp-');
    expect(columnHeaders(html)).toEqual(['Project', 'Tasks done', 'In review', 'Overdue']);
    expect(text(html)).not.toMatch(DURATION);
    expect(text(html)).not.toMatch(/\bActive\b|\bIdle\b|In foreground|Sessions/);
  });

  it('shows the privacy note, task progress, the tasks-only project table and the way to My work', () => {
    const html = render(WorkspacePrivatePanel, base);
    expect(text(html)).toContain('Time in this workspace is private to each person. You see only your own.');
    expect(inner(html, 'button')).toEqual(['See your own time in My work']);
    expect(inner(html, 'h2')).toEqual(['Task progress', 'Projects: progress']);
    expect(captions(html)).toEqual(['Projects: task progress']);
    // By name; tasks without a project are just "No project": there is no "task time" in this view.
    expect(rowHeaders(html)).toEqual(['Annual report', 'Brand refresh', 'No project']);
    expect(inner(html, 'dd').slice(0, 5)).toEqual(['0', '1', '1', '1', '1']);
    expect(text(html)).toContain('No time is shown in this view.');
  });

  it('has loading, failed and empty states, still without any time', () => {
    const loading = render(WorkspacePrivatePanel, { ...base, tasks: LOADING, progress: null, projectRows: [] });
    expect(loadingLabels(loading)).toEqual(['Loading task progress', 'Loading project progress']);
    const failed = render(WorkspacePrivatePanel, { ...base, tasks: FAILED, progress: null, projectRows: [] });
    expect(text(failed)).toContain('Couldn’t load the tasks');
    const empty = render(WorkspacePrivatePanel, { ...base, progress: summarizeTaskProgress([], { ...ALL_SELECTION, today: TODAY }), projectRows: [] });
    expect(emptyTitles(empty)).toEqual(['No tasks for this selection', 'No projects with tasks']);
    for (const html of [loading, failed, empty]) {
      expect(text(html)).not.toMatch(DURATION);
      expect(html).not.toContain('sp-stat');
      expect(text(html)).toContain('See your own time in My work');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Project Insights
// ---------------------------------------------------------------------------------------------

describe('ProjectInsights', () => {
  const report = splitReport([
    row('total', { activeMs: 3 * H, idleMs: 30 * M, entryCount: 5, teammatesVisible: false }),
    row('period', { bucketStart: '2026-10-01', activeMs: 1 * H, idleMs: 10 * M, entryCount: 2 }),
    row('period', { bucketStart: '2026-11-01', activeMs: 2 * H, idleMs: 20 * M, entryCount: 3 }),
    row('task', { taskId: 't1', projectId: 'p1', activeMs: 2 * H, idleMs: 20 * M, entryCount: 3 }),
    row('task', { taskId: 't2', projectId: 'p1', activeMs: 1 * H, idleMs: 10 * M, entryCount: 2 }),
    row('application', { applicationId: 'figma', applicationName: 'Figma', activeMs: 3 * H, idleMs: 30 * M, entryCount: 5 }),
  ]);
  const projectTasks = TASKS.filter((candidate) => candidate.project_id === 'p1');
  const route = { name: 'project', id: 'p1' } as const;
  const base: ProjectInsightsProps = {
    range: 'all',
    onRangeChange: noop,
    teammatesVisible: false,
    loading: false,
    totals: reportTotals(report.total),
    points: periodSeries(report.periods, { fromDay: null, toDay: TODAY, bucket: 'month' }),
    bucket: 'month',
    today: TODAY,
    applications: applicationItems(report.applications),
    taskTime: taskItems(report.tasks, LABELS),
    tasks: READY,
    tasksDone: projectTasks.filter((candidate) => candidate.status === 'done').length,
    tasksTotal: projectTasks.length,
    awaitingReview: taskListItems(projectTasks.filter((candidate) => candidate.status === 'in_review'), null, route),
    overdue: taskListItems(projectTasks.filter((candidate) => candidate.id === 't1'), null, route),
    footnote: 'Only your own time is included.',
  };
  const tiles = (html: string) => {
    const labels = inner(html, 'span', 'sp-stat__label');
    const values = inner(html, 'span', 'sp-stat__value');
    return labels.map((label, index) => `${label}: ${values[index] ?? ''}`);
  };

  it('labels whose time it is from the report’s visibility', () => {
    const own = render(ProjectInsights, base);
    expect(inner(own, 'h2')).toEqual(['Insights']);
    expect(text(own)).toContain('Your time on this project');
    expect(text(own)).not.toContain('Time you can see on this project');
    const visible = render(ProjectInsights, { ...base, teammatesVisible: true });
    expect(text(visible)).toContain('Time you can see on this project');
    expect(text(visible)).not.toContain('Your time on this project');
  });

  it('shows Active, In foreground, Sessions and "Tasks done: X of Y"', () => {
    const html = render(ProjectInsights, base);
    expect(tiles(html)).toEqual(['Active: 3h 00m', 'In foreground: 3h 30m', 'Sessions: 5', 'Tasks done: 0 of 2']);
    expect(tiles(render(ProjectInsights, { ...base, tasksDone: 3, tasksTotal: 7 }))[3]).toBe('Tasks done: 3 of 7');
  });

  it('shows activity, applications, time by task, awaiting review and overdue', () => {
    const html = render(ProjectInsights, base);
    expect(inner(html, 'h3')).toEqual(['Activity over time', 'Applications', 'Time by task', 'Awaiting review', 'Overdue']);
    expect(ariaLabels(html, 'div', 'sp-area')).toEqual(['Active time on this project per month, all time. Use the arrow keys to step through the points.']);
    expect(ariaLabels(html, 'ul', 'sp-barlist')).toEqual(['Time per application', 'Active time per task']);
    expect(html).not.toContain('<table');
    expect(ariaLabels(html, 'ul', 'web-rows')).toEqual(['Tasks awaiting review', 'Overdue tasks']);
    expect(inner(html, 'a')).toEqual(['Colour tokens', 'Logo set']);
    expect(tags(html, 'select').map((tag) => attribute(tag, 'aria-label'))).toEqual(['Insights range']);
    expect(inner(html, 'option')).toEqual(['All time', 'Last 90 days', 'Last 30 days']);
    expect(text(html)).toContain('Only your own time is included. Recorded application time — not billable. Manual time entries aren’t available yet.');
  });

  it('has loading, failed and empty states', () => {
    const loading = render(ProjectInsights, { ...base, loading: true, totals: null, points: [], applications: [], taskTime: [], tasks: LOADING, awaitingReview: [], overdue: [] });
    expect(loadingLabels(loading)).toEqual(['Loading activity', 'Loading applications', 'Loading time by task', 'Loading tasks', 'Loading tasks']);
    expect(tags(loading, 'div').filter((tag) => attribute(tag, 'aria-busy') === 'true')).toHaveLength(4);
    expect(text(loading)).not.toMatch(DURATION);

    // A failed first read: the banner with Retry, no charts, the task lists still there.
    const failed = render(ProjectInsights, { ...base, problem: NETWORK, onRetry: noop, totals: null, points: [], applications: [], taskTime: [] });
    expect(text(failed)).toContain('Couldn’t load the recorded time');
    expect(inner(failed, 'button')).toContain('Retry');
    expect(failed).not.toContain('sp-area');
    expect(inner(failed, 'h3')).toEqual(['Awaiting review', 'Overdue']);
    expect(tiles(failed)).toEqual(['Active: —', 'In foreground: —', 'Sessions: —', 'Tasks done: 0 of 2']);

    // The task list failing leaves the time alone and shows no made-up count.
    const tasksFailed = render(ProjectInsights, { ...base, tasks: FAILED, tasksDone: 0, tasksTotal: 0, awaitingReview: [], overdue: [] });
    expect(tiles(tasksFailed)[3]).toBe('Tasks done: —');
    expect(text(tasksFailed)).toContain('Couldn’t load the tasks');
    expect(tasksFailed).toContain('sp-area');

    const empty = render(ProjectInsights, { ...base, totals: reportTotals(splitReport([]).total), points: [], applications: [], taskTime: [], tasksDone: 0, tasksTotal: 0, awaitingReview: [], overdue: [] });
    expect(emptyTitles(empty)).toEqual([
      'No time attributed yet',
      'No application time in this range',
      'No time on tasks in this range',
      'No tasks awaiting review',
      'No overdue tasks',
    ]);
    expect(tiles(empty)).toEqual(['Active: 0m', 'In foreground: 0m', 'Sessions: 0', 'Tasks done: 0 of 0']);
  });
});

// ---------------------------------------------------------------------------------------------
// Header, toolbar and notes
// ---------------------------------------------------------------------------------------------

describe('AnalyticsHeaderActions and AnalyticsToolbar', () => {
  const toolbar: AnalyticsToolbarProps = {
    view: 'mine',
    onViewChange: noop,
    range: { preset: 'last7' },
    onRangeChange: noop,
    resolvedDays: { fromDay: WEEK.fromDay, toDay: WEEK.toDay },
    rangeText: WEEK.label,
    projectValue: ALL,
    projectOptions: projectFilterOptions(PROJECTS),
    onProjectChange: noop,
    applicationValue: ALL,
    applicationOptions: applicationOptions(MINE.applications, null),
    onApplicationChange: noop,
    timeZone: ZONE,
    onOpenSettings: noop,
  };
  const selects = (html: string) => tags(html, 'select').map((tag) => attribute(tag, 'aria-label'));

  it('shows when the report was read, in the reporting zone, with Refresh and Export', () => {
    const html = render(AnalyticsHeaderActions, { updatedAt: NOW, timeZone: ZONE, refreshing: false, onRefresh: noop, exportKinds: ['summary-csv', 'summary-json'], onExport: noop });
    expect(text(html)).toContain('Updated 15:00');
    expect(html).toContain('aria-label="Refresh"');
    expect(text(html)).toContain('Export');
    const before = render(AnalyticsHeaderActions, { updatedAt: null, timeZone: ZONE, refreshing: false, onRefresh: noop, exportKinds: [], onExport: noop });
    expect(text(before)).not.toContain('Updated');
    expect(text(before)).not.toContain('Export');
  });

  it('offers project and application filters, and "Time of" only when it is given', () => {
    const mine = render(AnalyticsToolbar, toolbar);
    expect(selects(mine)).toEqual(['Project', 'Application']);
    expect(mine).not.toContain('web-filter--active');
    expect(text(mine)).toContain('Report settings');
    expect(text(mine)).toContain(ZONE);

    const timeOf = { value: EVERYONE, options: timeOfOptions(MEMBERS, TEAM.members, LABELS), onChange: noop };
    const workspace = render(AnalyticsToolbar, { ...toolbar, view: 'workspace', timeOf });
    expect(selects(workspace)).toEqual(['Project', 'Application', 'Time of']);
    // People are offered alphabetically after "Everyone you can see", never by time.
    const options = inner(workspace, 'option');
    expect(options.slice(options.indexOf('Everyone you can see'))).toEqual(['Everyone you can see', 'Ana', 'Mira', 'Zoe']);
  });

  it('marks active filters, and hides the range and application where no time is shown', () => {
    const filtered = render(AnalyticsToolbar, { ...toolbar, projectValue: encodeProjectFilter({ kind: 'project', id: 'p1' }), applicationValue: 'figma' });
    expect(filtered.match(/web-filter--active/g)).toHaveLength(2);
    const hidden = render(AnalyticsToolbar, { ...toolbar, view: 'workspace', timeHidden: true, timeOf: { value: EVERYONE, options: [], onChange: noop } });
    expect(selects(hidden)).toEqual(['Project']);
    expect(hidden).not.toContain('aria-label="Range"');
    expect(text(hidden)).not.toContain('Last 7 days');
  });
});

describe('notes', () => {
  it('announces politely, names the unknown time zone, and states what the figures are', () => {
    const live = render(LiveRegion, { message: 'Analytics updated' });
    expect(attribute(tags(live, 'div')[0] ?? '', 'aria-live')).toBe('polite');
    expect(attribute(tags(live, 'div')[0] ?? '', 'role')).toBe('status');
    expect(text(live)).toBe('Analytics updated');
    expect(text(render(TimeZoneNotice, { zone: 'Mars/Olympus' }))).toContain('The reporting time zone “Mars/Olympus” isn’t available, so this report uses UTC.');
    const footnote = text(render(AnalyticsFootnote, { overlapMs: 10 * M }));
    expect(footnote).toBe(analyticsFootnote(10 * M));
    expect(footnote).toContain('Recorded application time — not billable.');
    expect(footnote).toContain('(10m overlapped)');
    expect(text(render(AnalyticsFootnote, { overlapMs: 0 }))).not.toContain('overlapped');
  });
});

// ---------------------------------------------------------------------------------------------
// Everything rendered above: wording and structure
// ---------------------------------------------------------------------------------------------

describe('everything rendered', () => {
  it('covers a meaningful amount of markup', () => {
    expect(RENDERED.length).toBeGreaterThan(60);
  });

  it('never judges: no "better", "worse", "rank", "score" or "productiv" anywhere in the markup', () => {
    for (const html of RENDERED) expect(html).not.toMatch(/better|worse|rank|score|productiv/i);
  });

  it('gives every table a caption, scoped headers and an overflow wrapper it is labelled by', () => {
    const all = RENDERED.join('\n');
    const tables = [...all.matchAll(/<div class="web-table-wrap[^"]*"([^>]*)><table\b[^>]*>(.*?)<\/table>/gs)];
    expect(tables.length).toBeGreaterThan(10);
    expect(tables).toHaveLength(tags(all, 'table').length);
    for (const [, wrapper = '', body = ''] of tables) {
      const caption = /^<caption id="([^"]*)"[^>]*>(.+?)<\/caption>/s.exec(body);
      expect(caption?.[2]).toBeTruthy();
      expect(wrapper).toContain(`aria-labelledby="${caption?.[1] ?? ''}"`);
      const headers = tags(body, 'th');
      expect(headers.length).toBeGreaterThan(0);
      expect(headers.every((tag) => ['col', 'row'].includes(attribute(tag, 'scope') ?? ''))).toBe(true);
    }
  });

  it('gives every chart an accessible name', () => {
    const all = RENDERED.join('\n');
    const areas = ariaLabels(all, 'div', 'sp-area');
    const bars = ariaLabels(all, 'ul', 'sp-barlist');
    const groups = tags(all, 'div').filter((tag) => attribute(tag, 'role') === 'group');
    expect(areas.length).toBeGreaterThan(5);
    expect(bars.length).toBeGreaterThan(10);
    for (const label of [...areas, ...bars, ...groups.map((tag) => attribute(tag, 'aria-label'))]) {
      expect(label).toBeTruthy();
      expect((label ?? '').length).toBeGreaterThan(8);
    }
  });
});
