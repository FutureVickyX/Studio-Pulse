import { useMemo, useState } from 'react';
import { formatDayLabel, formatDuration } from '@studio-pulse/time-engine';
import { Card, Disclosure, EmptyState, IconClock, Select, Skeleton, StackedAreaChart, Swatch } from '@studio-pulse/ui';
import type { StackedAreaDatum } from '@studio-pulse/ui';
import type { ToolHistoryState } from '../hooks/useToolHistory';
import { parseDayKeyUtc } from '../lib/days';
import { UI_LOCALE } from '../lib/format';
import { TOOL_RANGES, toolsOverTime } from '../lib/toolHistory';
import type { ToolRange, ToolsOverTime as ToolsOverTimeData } from '../lib/toolHistory';
import { ErrorBanner } from './common';

const short = (ms: number) => formatDuration(ms, 'compact');
/** `Dec 4` or `4 Dec`: a day key is a calendar date, so it is formatted in UTC. */
const axisDay = new Intl.DateTimeFormat(UI_LOCALE, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Plot and x-axis; the loading and empty states keep the same height. */
const CHART_HEIGHT = 250;
const X_AXIS_HEIGHT = 22;

/** Remembered while the window is open, so leaving and returning keeps the selection. */
let rememberedRange: ToolRange = 'last90';

/** Active time per day in the major tools, stacked. It has its own range, apart from the page's filters. */
export function ToolsOverTime({
  state,
  colors,
  hiddenIds,
  timeZone,
  anchorMs,
}: {
  state: ToolHistoryState;
  /** The page's colour map, so an application looks the same here as in the tables below. */
  colors: ReadonlyMap<string, string>;
  /** Applications left out: those excluded from reports, unless the page shows them. */
  hiddenIds: ReadonlySet<string>;
  timeZone: string;
  anchorMs: number;
}) {
  const [range, setRangeState] = useState<ToolRange>(rememberedRange);
  const setRange = (next: ToolRange) => {
    rememberedRange = next;
    setRangeState(next);
  };
  const { label, days: dayCount } = TOOL_RANGES.find((option) => option.value === range) ?? TOOL_RANGES[0]!;
  const period = label.toLowerCase();
  const { history, error } = state;

  const usage = useMemo(
    () => (history ? toolsOverTime(history, dayCount, colors, hiddenIds) : null),
    [history, dayCount, colors, hiddenIds],
  );
  const data = useMemo<StackedAreaDatum[]>(
    () =>
      (usage?.days ?? []).map(({ day, values }) => ({
        key: day,
        label: axisDay.format(parseDayKeyUtc(day) ?? 0),
        title: formatDayLabel(day, timeZone, anchorMs, UI_LOCALE),
        values,
      })),
    [usage, timeZone, anchorMs],
  );

  return (
    <Card
      className="app-tools"
      title="Tools over time"
      description={`Active time per day in your most used apps, ${period}`}
      actions={
        <Select
          className="app-tools__range"
          selectSize="sm"
          aria-label="Range for tools over time"
          options={TOOL_RANGES}
          value={range}
          onChange={setRange}
        />
      }
    >
      {error ? (
        <ErrorBanner title="Tools over time could not be loaded" error={error} onRetry={state.reload} retrying={state.loading} />
      ) : null}
      {usage ? (
        usage.totalMs > 0 ? (
          <div>
            <StackedAreaChart
              series={usage.series}
              data={data}
              formatValue={short}
              height={CHART_HEIGHT - X_AXIS_HEIGHT}
              stale={state.stale}
              aria-label={`Active time per day by app, ${period}`}
            />
            <Disclosure summary="Daily totals as a table" className="app-chart-table">
              <ToolsTable usage={usage} data={data} />
            </Disclosure>
          </div>
        ) : (
          <div className="app-tools__empty" style={{ minHeight: CHART_HEIGHT }}>
            <EmptyState icon={<IconClock size={18} />} title={`No active time in the ${period}`}>
              Time in your tracked apps appears here, day by day.
            </EmptyState>
          </div>
        )
      ) : !error ? (
        <div className="app-tools__loading" role="status" aria-label="Loading tools over time">
          <Skeleton height={CHART_HEIGHT} />
          <Skeleton className="app-tools__loading-legend" />
        </div>
      ) : null}
    </Card>
  );
}

/** Fixed columns: with several apps in a narrow window the table scrolls sideways instead of squeezing. */
const DAY_COLUMN = 112;
const NUMBER_COLUMN = 104;

/** Table twin of the chart: every value, readable without hovering. */
function ToolsTable({ usage, data }: { usage: ToolsOverTimeData; data: ReadonlyArray<StackedAreaDatum> }) {
  return (
    <div className="app-table-wrap" role="region" aria-label="Active time per day by app" tabIndex={0}>
      <table
        className="app-table app-table--compact app-tools-table"
        style={{ minWidth: DAY_COLUMN + NUMBER_COLUMN * (usage.series.length + 1) }}
      >
        <thead>
          <tr>
            <th scope="col">Day</th>
            {usage.series.map((series) => (
              <th key={series.id} scope="col" className="app-table__num" style={{ width: NUMBER_COLUMN }}>
                <Swatch color={series.color} shape="dot" />
                {series.label}
              </th>
            ))}
            <th scope="col" className="app-table__num" style={{ width: NUMBER_COLUMN }}>
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {usage.days
            .map((day, index) => (
              <tr key={day.day}>
                <th scope="row">{data[index]?.title}</th>
                {day.values.map((ms, column) => (
                  <td key={usage.series[column]?.id} className="app-table__num">
                    {short(ms)}
                  </td>
                ))}
                <td className="app-table__num app-table__strong">{short(day.totalMs)}</td>
              </tr>
            ))
            .reverse()}
        </tbody>
      </table>
    </div>
  );
}
