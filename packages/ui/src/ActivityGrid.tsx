import { useState, type ReactNode } from 'react';
import { IconChevronDown, IconPulse } from './icons';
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
    return (
      <SidebarTip text={state}>
        <button type="button" className="web-side-square web-side-activity" aria-label={`${state}. Open ${destination}`} onClick={openTime}>
          <IconPulse size={18} />
        </button>
      </SidebarTip>
    );
  }

  return (
    <section className="web-activity" aria-label={label}>
      <div className="web-activity__top">
        <span><IconPulse size={16} /> Active time</span>
        <Menu aria-label="Activity period" placement="bottom-end"
          trigger={(props) => <button {...props} type="button" aria-label={`Activity period: ${ranges[period]}`}>
            {ranges[period]} <IconChevronDown size={13} />
          </button>}
          items={(['last7', 'today'] as const).map((id) => ({ id, label: ranges[id], onSelect: () => setPeriod(id) }))}
        />
      </div>
      {message ?? (hours ? (
        <button className="web-activity__body" type="button" onClick={openTime}
          aria-label={`${summary}, local time. Open ${destination}`}>
          <span className="web-activity__total">{formatDuration(total)}</span>
          <span aria-hidden="true" className={weekly ? 'web-activity__grid' : 'web-activity__bars'}>
            {hours.map((ms, index) => (
              <i key={index} data-level={ms ? Math.ceil(4 * ms / max) : 0}
                style={weekly ? undefined : { height: Math.max(4, ms / max * 100) + '%' }}
                title={`${dayLabels[Math.floor(index / 24)]} · ${String(index % 24).padStart(2, '0')}:00 · ${formatDuration(ms)} active`} />
            ))}
          </span>
          <span className="web-activity__axis" aria-hidden="true">
            {['00', '06', '12', '18', '23'].map((tick) => <span key={tick}>{tick}</span>)}
          </span>
          <span className="web-activity__key">
            <span title={timeZone}>{destination === 'Activities' ? 'This device' : 'Local time'}</span>
            {total ? <span>Low {[1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)} High</span> : empty}
          </span>
        </button>
      ) : (
        <span className="web-activity__loading" role="status" aria-label="Loading activity">
          <Skeleton width="48%" height={26} />
          <Skeleton height={58} delay={0.06} />
          <Skeleton height={10} delay={0.12} />
        </span>
      ))}
    </section>
  );
}
