import { useState, type ReactNode } from 'react';
import { IconChevronDown } from './icons';
import { Skeleton } from './layout';
import { Menu } from './overlay';
import { SidebarTip, useSidebarCollapsed } from './sidebar';

const ranges = { last7: 'Last 7 days', today: 'Today' } as const;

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

/** The same time display for local tracker history and synced workspace activity. */
export function ActivityGrid({
  label, empty, rows, days, timeZone, formatDay, formatDuration, openTime, message, destination = 'Time',
}: ActivityGridProps) {
  const collapsed = useSidebarCollapsed();
  const [period, setPeriod] = useState<keyof typeof ranges>('last7');
  const weekly = period === 'last7';
  const hours = (weekly ? rows : rows?.slice(-1))?.flat();
  const total = hours?.reduce((sum, ms) => sum + ms, 0) ?? 0;
  const max = Math.max(1, ...(hours ?? []));
  const dayLabels = (weekly ? days : days.slice(-1)).map((day) => formatDay(day));
  const summary = `${formatDuration(total)} active, ${ranges[period]}`;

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
        <Menu aria-label="Activity period" placement="bottom-end"
          trigger={(props) => <button {...props} type="button" aria-label={`Activity period: ${ranges[period]}`}>
            {ranges[period]} <IconChevronDown size={13} />
          </button>}
          items={(['last7', 'today'] as const).map((id) => ({ id, label: ranges[id], checked: id === period, onSelect: () => setPeriod(id) }))}
        />
      </div>
      {message ?? (hours ? (
        <button className="web-heat__body" type="button" onClick={openTime}
          aria-label={`${summary}, local time. Open ${destination}`}>
          <span className="web-heat__figure">
            <span className="web-heat__total">{formatDuration(total)}</span>
            {destination === 'Activities' ? <span>This device</span> : null}
          </span>
          <span aria-hidden="true" className={weekly ? 'web-heat__grid' : 'web-heat__bars'}>
            {hours.map((ms, index) => (
              <i key={index} data-level={ms ? Math.ceil(4 * ms / max) : 0}
                style={weekly ? undefined : { height: Math.max(4, ms / max * 100) + '%' }}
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
