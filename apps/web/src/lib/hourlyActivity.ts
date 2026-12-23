/** The same clipped, overlap-free personal time that Analytics counts, grouped by local hour. */
import { groupActivityByHour, reconcileIntervals, type DateRange } from '@studio-pulse/time-engine';
import type { MySession } from './api';

export function hourlyActivity(sessions: readonly MySession[], userId: string, range: DateRange) {
  const intervals = sessions.filter((s) => s.kind === 'active').map((s) => ({
    id: s.id, userId, deviceId: '', kind: s.kind,
    startMs: Date.parse(s.started_at), endMs: Date.parse(s.ended_at),
    applicationId: s.application_id, applicationName: s.application_name,
    projectId: s.project_id, taskId: s.task_id,
  }));
  const { pieces } = reconcileIntervals(intervals, range);
  return groupActivityByHour(pieces, range);
}
