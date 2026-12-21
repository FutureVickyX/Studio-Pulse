import { useEffect, useMemo, useState } from 'react';
import { resolveRange } from '@studio-pulse/time-engine';
import { IconChevronDown, IconPulse, Menu } from '@studio-pulse/ui';
import { listAllMySessions } from '../lib/api';
import { TIME_ZONE, formatDay, formatDuration } from '../lib/format';
import { hourlyActivity } from '../lib/hourlyActivity';
import { useQuery } from '../lib/store';
import { useWorkspace } from './workspace';
import { useToday } from './useToday';

const ranges = { last7: 'Last 7 days', today: 'Today' } as const;

export function SidebarActivity() {
  const { workspace, user, client, nav } = useWorkspace();
  const [period, setPeriod] = useState<keyof typeof ranges>('last7');
  const today = useToday();
  const range = useMemo(() => resolveRange('last7', { now: Date.now(), timeZone: TIME_ZONE }), [today]);
  // Attribution edits never change active time. Keep this outside time:* so every
  // task update doesn't trigger another week-long read.
  const { data, problem, reload } = useQuery(
    `ws:${workspace.id}:activity:${user.id}:${today}`,
    async () => {
      const { sessions, truncated } = await listAllMySessions(client, {
        workspaceId: workspace.id, userId: user.id,
        startIso: new Date(range.startMs).toISOString(), endIso: new Date(range.endMs).toISOString(),
      }, 5000);
      return truncated ? null : hourlyActivity(sessions, user.id, range);
    },
  );
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void reload();
    }, 300_000);
    return () => clearInterval(timer);
  }, [reload]);

  const weekly = period === 'last7';
  const hours = (weekly ? data : data?.slice(-1))?.flat();
  const total = hours?.reduce((sum, ms) => sum + ms, 0) ?? 0;
  const max = Math.max(1, ...(hours ?? []));
  const days = weekly ? range.days : [today];
  const dayLabels = days.map((day) => formatDay(day));

  return (
    <section className="web-activity" aria-label="Your synced active time">
      <div className="web-activity__top">
        <span><IconPulse size={16} /> Active time</span>
        <Menu aria-label="Activity period" placement="bottom-end"
          trigger={(props) => <button {...props} type="button" aria-label={`Activity period: ${ranges[period]}`}>
            {ranges[period]} <IconChevronDown size={13} />
          </button>}
          items={(['last7', 'today'] as const).map((id) => ({ id, label: ranges[id], onSelect: () => setPeriod(id) }))}
        />
      </div>
      {problem ? (
        <button type="button" className="web-activity__message" onClick={() => void reload()}>Activity unavailable · Retry</button>
      ) : data === null ? (
        <button type="button" className="web-activity__message" onClick={() => nav.navigate({ name: 'analytics' })}>Large history · See analytics</button>
      ) : hours ? (
        <button className="web-activity__body" type="button" onClick={() => nav.navigate({ name: 'time' })}
          aria-label={`${formatDuration(total)} active, ${ranges[period]}, local time. Open Time`}>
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
            <span title={TIME_ZONE}>Local time</span>
            {total ? <span>Low {[1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)} High</span> : 'No activity synced'}
          </span>
        </button>
      ) : <span className="web-activity__message">Loading activity…</span>}
    </section>
  );
}
