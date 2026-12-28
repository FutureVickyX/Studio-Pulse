/**
 * The Analytics cards that show recorded time: tiles, activity, applications, projects, tasks and
 * members. Plain view-model props (from `lib/analytics.ts` and `./models`), no data fetching.
 * Figures are neutral: no scores, no ranking of people, no signed changes.
 */

import { memo, useMemo } from 'react';
import {
  BAR_COLOR,
  BarList,
  Button,
  Card,
  IconApps,
  IconChart,
  IconClock,
  InfoTip,
  Legend,
  Select,
  StackedAreaChart,
  StatGrid,
  StatTile,
  TOTAL_COLOR,
  TimelineStrip,
} from '@studio-pulse/ui';
import type { BarListRow, LegendItem } from '@studio-pulse/ui';

import { MEASUREMENTS, scopedLabel } from '../../lib/analytics';
import type {
  ApplicationItem,
  BucketChoice,
  MemberItem,
  ProjectItem,
  ReportBucket,
  TaskItem,
  TimeFigures,
  ToolsOverTime,
} from '../../lib/analytics';
import { formatDuration } from '../../lib/format';
import { UI_LOCALE } from '../../lib/locale';

import type { DayTimeline, SourceState } from './models';
import { CardBody, DataTable } from './shared';
import type { TableColumn } from './shared';

const DASH = '—';
const SESSIONS_NOTE = 'A session spanning two days counts in each';

const ACTIVE_IDLE_LEGEND: ReadonlyArray<LegendItem> = [
  { id: 'active', label: 'Active', color: BAR_COLOR, variant: 'solid' },
  { id: 'idle', label: 'Idle', color: BAR_COLOR, variant: 'hatched' },
];

// ---------------------------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------------------------

/** The neutral reference line under Active: the previous period's total, never a change. */
export type PreviousReference =
  | { readonly status: 'hidden' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; /** `previousReferenceShort(...)` */ readonly text: string; /** `previousReferenceText(...)`, with its dates */ readonly detail: string }
  | { readonly status: 'error'; readonly onRetry?: (() => void) | undefined };

export interface SummaryTilesProps {
  /** Whose time this is when it is not the viewer's own (`whoseTime`), else null. */
  who: string | null;
  loading: boolean;
  stale?: boolean;
  /** The report's totals, or null while there is none. */
  totals: TimeFigures | null;
  /** Time with no project and no task (`unattributedTime`). */
  unattributed: TimeFigures | null;
  /** A project filter is set: the third tile shows Idle instead of Unattributed. */
  projectFiltered: boolean;
  previous: PreviousReference;
}

function PreviousLine({ previous }: { previous: PreviousReference }) {
  switch (previous.status) {
    case 'hidden':
      return null;
    case 'loading':
      return <span className="web-analytics-ref">Previous period: loading…</span>;
    case 'ready':
      return <span className="web-analytics-ref">{previous.text}</span>;
    case 'error':
      return (
        <span className="web-analytics-ref">
          Previous period unavailable.{' '}
          {previous.onRetry ? (
            <Button variant="link" onClick={previous.onRetry}>
              Retry
            </Button>
          ) : null}
        </span>
      );
  }
}

/**
 * A tile's label, with its definition behind an "i" so the four tiles stay short and alike. Whose
 * time it is stands in the filter and the note above the tiles: here it is only read out.
 */
function TileLabel({ who, label, text }: { who: string | null; label: string; text?: string }) {
  return (
    <>
      <span>
        {who ? <span className="sp-visually-hidden">{`${who} · `}</span> : null}
        {label}
      </span>
      {text ? <InfoTip text={text} /> : null}
    </>
  );
}

export const SummaryTiles = memo(function SummaryTiles({
  who,
  loading,
  stale = false,
  totals,
  unattributed,
  projectFiltered,
  previous,
}: SummaryTilesProps) {
  const time = (ms: number | undefined) => (ms === undefined ? DASH : formatDuration(ms));
  return (
    <StatGrid className="web-analytics-tiles">
      <StatTile
        label={<TileLabel who={who} label="Active" text={previous.status === 'ready' ? `${MEASUREMENTS.activeTime} ${previous.detail}.` : MEASUREMENTS.activeTime} />}
        value={time(totals?.activeMs)}
        loading={loading}
        stale={stale}
        meta={previous.status === 'hidden' ? 'With keyboard or mouse input' : <PreviousLine previous={previous} />}
      />
      <StatTile
        label={<TileLabel who={who} label="In foreground" text={MEASUREMENTS.inForeground} />}
        value={time(totals?.foregroundMs)}
        loading={loading}
        stale={stale}
        meta={totals ? `${formatDuration(totals.idleMs)} idle` : 'Active + idle'}
      />
      {projectFiltered ? (
        <StatTile
          label={<TileLabel who={who} label="Idle" text={MEASUREMENTS.idleTime} />}
          value={time(totals?.idleMs)}
          loading={loading}
          stale={stale}
          meta="No keyboard or mouse input"
        />
      ) : (
        <StatTile
          label={<TileLabel who={who} label="Unattributed" />}
          value={time(unattributed?.activeMs)}
          loading={loading}
          stale={stale}
          meta="Active, no project or task"
        />
      )}
      <StatTile
        label={<TileLabel who={who} label="Sessions" text={SESSIONS_NOTE} />}
        value={totals ? totals.sessions.toLocaleString(UI_LOCALE) : DASH}
        loading={loading}
        stale={stale}
        meta="Synced in this range"
      />
    </StatGrid>
  );
});

// ---------------------------------------------------------------------------------------------
// Tools over time
// ---------------------------------------------------------------------------------------------

const BUCKET_NOUN: Readonly<Record<ReportBucket, string>> = { day: 'day', week: 'week', month: 'month' };
const BUCKET_LABEL: Readonly<Record<ReportBucket, string>> = { day: 'Day', week: 'Week', month: 'Month' };

/** The viewer's single day, drawn as a timeline instead of the area chart (My work only). */
export interface ActivityTimelineState extends SourceState {
  /** `dayTimeline(...)`, or null while loading. */
  timeline: DayTimeline | null;
  /** More sessions that day than were loaded (the cap). */
  truncated?: boolean;
}

/** The chart's own source: the report of each application it names. */
export interface ToolsOverTimeState extends SourceState {
  chart: ToolsOverTime | null;
  /** What `chart` was read for: an earlier choice while the new one loads (`stale`). */
  bucket?: ReportBucket | undefined;
  rangeLabel?: string | undefined;
  stale?: boolean;
}

export interface ActivityCardProps {
  who: string | null;
  loading: boolean;
  stale?: boolean;
  /** The report has recorded time in this range. */
  hasTime: boolean;
  /** `toolsOverTime(...)`: time per bucket and application. It loads after the report. */
  tools: ToolsOverTimeState;
  /** The bucket the report uses (`resolveBucket`). */
  bucket: ReportBucket;
  bucketChoice: BucketChoice;
  /** `allowedBuckets(range.days)`. */
  bucketOptions: ReadonlyArray<ReportBucket>;
  onBucketChange: (choice: BucketChoice) => void;
  /** "3–9 Nov" / "Last 7 days": named in the chart's accessible name. */
  rangeLabel: string;
  /** Set for a single-day range in My work: the day's timeline replaces the chart. */
  timeline?: ActivityTimelineState | null;
}

export const ActivityCard = memo(function ActivityCard({
  who,
  loading,
  stale = false,
  hasTime,
  tools,
  bucket,
  bucketChoice,
  bucketOptions,
  onBucketChange,
  rangeLabel,
  timeline = null,
}: ActivityCardProps) {
  const chartNoun = BUCKET_NOUN[tools.bucket ?? bucket];
  const options = [
    { value: 'auto' as BucketChoice, label: bucketChoice === 'auto' ? `Auto (${BUCKET_NOUN[bucket]})` : 'Auto' },
    ...bucketOptions.map((option) => ({ value: option as BucketChoice, label: BUCKET_LABEL[option] })),
  ];

  return (
    <Card
      title={timeline ? 'Activity through the day' : scopedLabel(who, 'Tools over time')}
      description={timeline ? 'Your sessions in order. Idle is hatched.' : `Active time per ${chartNoun} in the most used apps.`}
      headingLevel={2}
      actions={
        timeline ? null : <Select aria-label="Bucket" selectSize="sm" value={bucketChoice} onChange={onBucketChange} options={options} />
      }
    >
      {timeline ? (
        <CardBody
          loading={timeline.loading}
          loadingLabel="Loading the day’s sessions"
          skeletonLines={3}
          problem={timeline.problem}
          onRetry={timeline.onRetry}
          empty={timeline.timeline === null || timeline.timeline.items.length === 0}
          emptyTitle="No sessions on this day"
          emptyText="Sessions appear here after they end and sync from the desktop app."
          emptyIcon={<IconClock size={20} />}
        >
          {timeline.timeline ? (
            <>
              <TimelineStrip
                startMs={timeline.timeline.startMs}
                endMs={timeline.timeline.endMs}
                items={timeline.timeline.items}
                ticks={timeline.timeline.ticks}
                nowMs={timeline.timeline.nowMs}
                stale={stale}
                aria-label={`Your sessions, ${rangeLabel}`}
              />
              <Legend
                items={[
                  ...timeline.timeline.applications.map((application) => ({
                    id: application.id,
                    label: application.label,
                    color: application.color,
                  })),
                  { id: 'idle', label: 'Idle', color: TOTAL_COLOR, variant: 'hatched' as const },
                ]}
              />
              {timeline.truncated ? (
                <p className="web-footnote">This day has more sessions than the timeline loads; the totals above count all of them.</p>
              ) : null}
            </>
          ) : null}
        </CardBody>
      ) : (
        <CardBody
          loading={loading || (hasTime && tools.loading)}
          loadingLabel="Loading tools over time"
          skeletonLines={9}
          problem={tools.problem}
          onRetry={tools.onRetry}
          problemTitle="Couldn’t load the time per app"
          empty={!hasTime}
          emptyTitle="No recorded time in this range"
          emptyText="Try a longer range or other filters. Sessions appear after they end and sync."
          emptyIcon={<IconChart size={20} />}
        >
          {tools.chart ? (
            <StackedAreaChart
              series={tools.chart.series}
              data={tools.chart.data}
              formatValue={formatDuration}
              stale={stale || (tools.stale ?? false)}
              aria-label={`${scopedLabel(who, 'Active time')} per ${chartNoun} by app, ${tools.rangeLabel ?? rangeLabel}`}
            />
          ) : null}
        </CardBody>
      )}
    </Card>
  );
});

// ---------------------------------------------------------------------------------------------
// Applications
// ---------------------------------------------------------------------------------------------

export interface ApplicationsCardProps {
  who: string | null;
  loading: boolean;
  stale?: boolean;
  /** `applicationItems(...)`, by active time. */
  items: ReadonlyArray<ApplicationItem>;
  headingLevel?: 2 | 3;
}

export const ApplicationsCard = memo(function ApplicationsCard({ who, loading, stale = false, items, headingLevel = 2 }: ApplicationsCardProps) {
  const rows = useMemo<BarListRow[]>(
    () =>
      items.map((item) => ({
        id: item.key,
        label: item.label,
        color: BAR_COLOR,
        segments: [
          { value: item.activeMs, variant: 'solid' },
          { value: item.idleMs, variant: 'hatched' },
        ],
        primary: formatDuration(item.activeMs),
        secondary: item.idleMs > 0 ? `+ ${formatDuration(item.idleMs)} idle` : null,
        tooltip: {
          title: item.label,
          ...(who ? { subtitle: who } : {}),
          rows: [
            { id: 'active', label: 'Active', value: formatDuration(item.activeMs), color: BAR_COLOR, variant: 'solid' },
            { id: 'idle', label: 'Idle', value: formatDuration(item.idleMs), color: BAR_COLOR, variant: 'hatched' },
            { id: 'foreground', label: 'In foreground', value: formatDuration(item.foregroundMs) },
            { id: 'sessions', label: 'Sessions', value: item.sessions },
          ],
        },
        ariaLabel: `${item.label}: ${formatDuration(item.activeMs)} active, ${formatDuration(item.idleMs)} idle`,
      })),
    [items, who],
  );
  return (
    <Card title={scopedLabel(who, 'Applications')} description="Active time per application. Idle is hatched." headingLevel={headingLevel}>
      <CardBody
        loading={loading}
        loadingLabel="Loading applications"
        empty={items.length === 0}
        emptyTitle="No application time in this range"
        emptyText="Applications appear once a tracked application has synced sessions here."
        emptyIcon={<IconApps size={20} />}
      >
        <BarList className="web-analytics-bars" rows={rows} stale={stale} aria-label={`${scopedLabel(who, 'Time')} per application`} />
        <Legend items={ACTIVE_IDLE_LEGEND} />
      </CardBody>
    </Card>
  );
});

// ---------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------

export interface ProjectsCardProps {
  who: string | null;
  loading: boolean;
  stale?: boolean;
  /** `projectItems(...)`: projects by active time, "No project (task time)", then "Unattributed" last. */
  items: ReadonlyArray<ProjectItem>;
  /** `#/time`, or null to leave the link out (time that is not the viewer's own). */
  attributeHref?: string | null;
}

export const ProjectsCard = memo(function ProjectsCard({
  who,
  loading,
  stale = false,
  items,
  attributeHref = null,
}: ProjectsCardProps) {
  const rows = useMemo<BarListRow[]>(
    () =>
      items.map((item) => ({
        id: item.key,
        label: item.label,
        color: BAR_COLOR,
        segments: [{ value: item.activeMs, variant: 'solid' }],
        primary: formatDuration(item.activeMs),
        tooltip: {
          title: item.label,
          ...(who ? { subtitle: who } : {}),
          rows: [
            { id: 'active', label: 'Active', value: formatDuration(item.activeMs) },
            { id: 'foreground', label: 'In foreground', value: formatDuration(item.foregroundMs) },
            { id: 'sessions', label: 'Sessions', value: item.sessions },
          ],
        },
        ariaLabel: `${item.label}: ${formatDuration(item.activeMs)} active`,
      })),
    [items, who],
  );
  return (
    <Card title={scopedLabel(who, 'Projects')} description="Active time per project." headingLevel={2}>
      <CardBody
        loading={loading}
        loadingLabel="Loading projects"
        empty={items.length === 0}
        emptyTitle="No time in this range"
        emptyText="Time shows under a project once sessions are attributed to it or to one of its tasks."
        emptyIcon={<IconClock size={20} />}
      >
        <BarList className="web-analytics-bars" rows={rows} stale={stale} aria-label={`${scopedLabel(who, 'Active time')} per project`} />
      </CardBody>
      {attributeHref ? (
        <p className="web-analytics-card-link">
          <a className="web-link" href={attributeHref} title="The Time page uses its own fixed ranges, not this report’s range">
            Attribute on the Time page →
          </a>
        </p>
      ) : null}
    </Card>
  );
});

// ---------------------------------------------------------------------------------------------
// Time by task
// ---------------------------------------------------------------------------------------------

export const TOP_TASKS = 10;

function estimateText(minutes: number | null): string {
  return minutes === null ? DASH : formatDuration(minutes * 60_000);
}

export interface TimeByTaskCardProps {
  who: string | null;
  loading: boolean;
  stale?: boolean;
  /** `taskItems(...)`: tasks by active time. Time without a task is not shown here. */
  items: ReadonlyArray<TaskItem>;
  /** Leave the project's name out (Project Insights: every row is this project's). */
  hideProject?: boolean;
  headingLevel?: 2 | 3;
}

export const TimeByTaskCard = memo(function TimeByTaskCard({
  who,
  loading,
  stale = false,
  items,
  hideProject = false,
  headingLevel = 2,
}: TimeByTaskCardProps) {
  const tasks = useMemo(() => items.filter((item) => item.kind === 'task'), [items]);
  const rows = useMemo<BarListRow[]>(
    () =>
      tasks.slice(0, TOP_TASKS).map((item) => ({
        id: item.key,
        label: item.label,
        color: BAR_COLOR,
        segments: [{ value: item.activeMs, variant: 'solid' }],
        primary: formatDuration(item.activeMs),
        secondary: hideProject ? null : item.projectLabel,
        tooltip: {
          title: item.label,
          subtitle: [who, hideProject ? null : item.projectLabel].filter(Boolean).join(' · ') || undefined,
          rows: [
            { id: 'active', label: 'Active', value: formatDuration(item.activeMs) },
            { id: 'foreground', label: 'In foreground', value: formatDuration(item.foregroundMs) },
            ...(item.estimateMinutes !== null ? [{ id: 'estimate', label: 'Estimate (task)', value: estimateText(item.estimateMinutes) }] : []),
          ],
        },
        ariaLabel: `${item.label}: ${formatDuration(item.activeMs)} active`,
      })),
    [tasks, who, hideProject],
  );
  return (
    <Card
      title={scopedLabel(who, 'Time by task')}
      description={tasks.length > TOP_TASKS ? `The ${TOP_TASKS} of ${tasks.length} tasks with the most active time.` : 'Active time per task.'}
      headingLevel={headingLevel}
    >
      <CardBody
        loading={loading}
        loadingLabel="Loading time by task"
        empty={tasks.length === 0}
        emptyTitle="No time on tasks in this range"
        emptyText="Attribute sessions to a task on the Time page to see them here."
        emptyIcon={<IconClock size={20} />}
      >
        <BarList className="web-analytics-bars" rows={rows} stale={stale} aria-label={`${scopedLabel(who, 'Active time')} per task`} />
      </CardBody>
    </Card>
  );
});

// ---------------------------------------------------------------------------------------------
// Members (alphabetical; no sorting by time, no change column)
// ---------------------------------------------------------------------------------------------

const MEMBER_COLUMNS: ReadonlyArray<TableColumn<MemberItem>> = [
  { id: 'member', header: 'Member', rowHeader: true, cell: (item) => item.name },
  { id: 'active', header: 'Active', align: 'end', cell: (item) => formatDuration(item.activeMs) },
  { id: 'idle', header: 'Idle', align: 'end', cell: (item) => formatDuration(item.idleMs) },
  { id: 'foreground', header: 'In foreground', align: 'end', cell: (item) => formatDuration(item.foregroundMs) },
  { id: 'sessions', header: 'Sessions', title: SESSIONS_NOTE, align: 'end', cell: (item) => item.sessions },
];

export interface MembersCardProps {
  loading: boolean;
  stale?: boolean;
  /** `memberItems(...)`: alphabetical, former members last. Shown in the order given. */
  items: ReadonlyArray<MemberItem>;
  /** "3–9 Nov": named in the table's caption. */
  rangeLabel: string;
}

export const MembersCard = memo(function MembersCard({ loading, stale = false, items, rangeLabel }: MembersCardProps) {
  return (
    <Card title="Members" description="Recorded time per person, in alphabetical order." headingLevel={2}>
      <CardBody
        loading={loading}
        loadingLabel="Loading members"
        empty={items.length === 0}
        emptyTitle="No recorded time in this range"
        emptyText="People appear here once their sessions in this range have synced."
        emptyIcon={<IconClock size={20} />}
      >
        <DataTable
          caption={`Recorded time per member, ${rangeLabel}`}
          captionHidden
          columns={MEMBER_COLUMNS}
          rows={items}
          rowKey={(item) => item.userId}
          stale={stale}
        />
      </CardBody>
    </Card>
  );
});
