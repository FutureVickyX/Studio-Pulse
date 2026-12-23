import { useEffect, useMemo } from 'react';
import { resolveRange } from '@studio-pulse/time-engine';
import { ActivityGrid } from '@studio-pulse/ui';
import { listAllMySessions } from '../lib/api';
import { TIME_ZONE, formatDay, formatDuration } from '../lib/format';
import { hourlyActivity } from '../lib/hourlyActivity';
import { useQuery } from '../lib/store';
import { useMyLiveTime } from './live';
import { useWorkspace } from './workspace';
import { useToday } from './useToday';

export function SidebarActivity() {
  const { workspace, user, client, nav } = useWorkspace();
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
      return truncated ? null : sessions;
    },
  );
  const live = useMyLiveTime(30_000);
  const rows = useMemo(
    () => data && hourlyActivity([...live.filter((entry) => !data.some(({ id }) => id === entry.id)), ...data], user.id, range),
    [data, live, user.id, range],
  );
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void reload();
    }, 300_000);
    return () => clearInterval(timer);
  }, [reload]);

  return (
    <ActivityGrid label="Your synced active time" empty="No activity synced"
      rows={rows} days={range.days} timeZone={TIME_ZONE} formatDay={formatDay} formatDuration={formatDuration}
      openTime={() => nav.navigate({ name: 'time' })}
      message={problem ? (
        <button type="button" className="web-heat__message" onClick={() => void reload()}>Activity unavailable · Retry</button>
      ) : data === null ? (
        <button type="button" className="web-heat__message" onClick={() => nav.navigate({ name: 'analytics' })}>Large history · See analytics</button>
      ) : null}
    />
  );
}
