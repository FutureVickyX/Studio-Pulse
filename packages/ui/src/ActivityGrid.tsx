import type { ReactNode } from 'react';
import { Skeleton } from './layout';
import { SidebarTip, useSidebarCollapsed } from './sidebar';

const PERIOD = 'Last 7 days';

interface ActivityGridProps {
  label: string;
  empty: string;
  rows: readonly number[][] | null | undefined;
  days: readonly string[];
  timeZone: string;
  formatDay: (day: string) => string;
  formatDuration: (ms: number) => string;
  openTime: () => void;
  destination?: 'Time' | 'Activities';
  message?: ReactNode;
}

/** The last seven days, hour by hour: the same for local tracker history and synced workspace activity. */
export function ActivityGrid({
  label, empty, rows, days, timeZone, formatDay, formatDuration, openTime, message, destination = 'Time',
}: ActivityGridProps) {
  const collapsed = useSidebarCollapsed();
  const hours = rows?.flat();
  const total = hours?.reduce((sum, ms) => sum + ms, 0) ?? 0;
  const max = Math.max(1, ...(hours ?? []));
  const dayLabels = days.map((day) => formatDay(day));
  const summary = `${formatDuration(total)} active, ${PERIOD}`;

  if (collapsed) {
    const state = message ? 'Active time unavailable' : hours ? summary : 'Loading active time';
    const daily = (rows?.length ? rows : Array.from({ length: 7 }, () => [])).map((row) => row.reduce((sum, ms) => sum + ms, 0));
    const longest = Math.max(1, ...daily);
    return (
      <SidebarTip text={state}>
        <button type="button" className="web-side-square web-side-activity" aria-label={`${state}. Open ${destination}`} onClick={openTime}>
          <span aria-hidden="true">
            {daily.map((ms, index) => <i key={index} style={{ height: `${Math.max(12, ms / longest * 100)}%` }} />)}
          </span>
        </button>
      </SidebarTip>
    );
  }

  return (
    <section className="web-heat" aria-label={label}>
      <div className="web-heat__top">
        <span>Active time</span>
        <span>{PERIOD}</span>
      </div>
      {message ?? (hours ? (
        <button className="web-heat__body" type="button" onClick={openTime}
          aria-label={`${summary}, local time. Open ${destination}`}>
          <span className="web-heat__figure">
            <span className="web-heat__total">{formatDuration(total)}</span>
            {destination === 'Activities' ? <span>This device</span> : null}
          </span>
          <span aria-hidden="true" className="web-heat__grid">
            {hours.map((ms, index) => (
              <i key={index} data-level={ms ? Math.ceil(4 * ms / max) : 0}
                title={`${dayLabels[Math.floor(index / 24)]} · ${String(index % 24).padStart(2, '0')}:00 · ${formatDuration(ms)} active`} />
            ))}
          </span>
          <span className="web-heat__key">
            <span title={`Local time (${timeZone})`}>00:00 – 24:00</span>
            {total ? <span>Low {[1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)} High</span> : empty}
          </span>
        </button>
      ) : (
        <span className="web-heat__loading" role="status" aria-label="Loading activity">
          <Skeleton width="48%" height={24} />
          <Skeleton height="var(--side-heat-h)" delay={0.06} />
          <Skeleton height={10} delay={0.12} />
        </span>
      ))}
    </section>
  );
}
