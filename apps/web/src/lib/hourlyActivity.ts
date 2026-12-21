/** The same clipped, overlap-free personal time that Analytics counts, grouped by local hour. */
import { reconcileIntervals, type DateRange } from '@studio-pulse/time-engine';
import type { MySession } from './api';

const HOUR = 3_600_000;

export function hourlyActivity(sessions: readonly MySession[], userId: string, range: DateRange) {
  const intervals = sessions.filter((s) => s.kind === 'active').map((s) => ({
    id: s.id, userId, deviceId: '', kind: s.kind,
    startMs: Date.parse(s.started_at), endMs: Date.parse(s.ended_at),
    applicationId: s.application_id, applicationName: s.application_name,
    projectId: s.project_id, taskId: s.task_id,
  }));
  const { pieces } = reconcileIntervals(intervals, range);
  const rows = range.days.map(() => Array<number>(24).fill(0));
  const clock = new Intl.DateTimeFormat('en-CA', {
    timeZone: range.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });

  // Walk real instants rather than assuming 24 hours per day. Repeated hours share a
  // cell, and a skipped hour stays empty. Each session is visited only as it overlaps.
  let first = 0;
  for (let start = range.startMs; start < range.endMs && first < pieces.length;) {
    const parts = Object.fromEntries(clock.formatToParts(start).map(({ type, value }) => [type, value]));
    const row = rows[range.days.indexOf([parts.year, parts.month, parts.day].join('-'))];
    const hour = Number(parts.hour);
    const end = Math.min(range.endMs, start + HOUR - Number(parts.minute) * 60_000 - Number(parts.second) * 1000);
    while (first < pieces.length && pieces[first]!.endMs <= start) first++;
    for (let i = first; row && i < pieces.length && pieces[i]!.startMs < end; i++) {
      const piece = pieces[i]!;
      row[hour] = (row[hour] ?? 0) + Math.min(end, piece.endMs) - Math.max(start, piece.startMs);
    }
    start = end;
  }
  return rows;
}
