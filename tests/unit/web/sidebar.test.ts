import { describe, expect, it } from 'vitest';
import { resolveRange } from '@studio-pulse/time-engine';
import { hourlyActivity } from '../../../apps/web/src/lib/hourlyActivity';
import type { MySession } from '../../../apps/web/src/lib/api';

function session(id: string, from: string, to: string, kind: MySession['kind'] = 'active'): MySession {
  const duration = Date.parse(to) - Date.parse(from);
  return {
    id, started_at: from, ended_at: to, kind,
    active_ms: kind === 'active' ? duration : 0, idle_ms: kind === 'idle' ? duration : 0,
    application_id: 'app', application_name: 'Design', project_id: null, task_id: null,
  };
}

const hour = 3_600_000;
const range = (day: string, timeZone: string) => resolveRange('last7', { now: Date.parse(day + 'T12:00Z'), timeZone });

describe('Sidebar active time', () => {
  it('counts overlapping sessions once, ignores idle and clips a session at the week boundary', () => {
    const rows = hourlyActivity([
      session('a', '2026-12-13T20:00Z', '2026-12-13T23:30Z'),
      session('b', '2026-12-13T23:15Z', '2026-12-14T00:15Z'),
      session('c', '2026-12-14T00:15Z', '2026-12-14T01:00Z', 'idle'),
      session('d', '2026-12-20T22:30Z', '2026-12-21T02:00Z'),
    ], 'me', range('2026-12-20', 'Africa/Lagos'));
    expect(rows).toHaveLength(7);
    expect(rows[0]?.slice(0, 3)).toEqual([hour, hour / 4, 0]);
    expect(rows[6]?.[23]).toBe(hour / 2);
    expect(rows.flat().reduce((a, b) => a + b)).toBe(hour * 1.75);
  });

  it('includes both occurrences of a repeated local hour', () => {
    const rows = hourlyActivity([session('a', '2026-11-01T05:00Z', '2026-11-01T07:00Z')], 'me',
      range('2026-11-01', 'America/New_York'));
    expect(rows[6]?.slice(0, 3)).toEqual([0, hour * 2, 0]);
  });

  it('leaves the missing spring hour empty', () => {
    const rows = hourlyActivity([session('a', '2026-03-08T06:00Z', '2026-03-08T08:00Z')], 'me',
      range('2026-03-08', 'America/New_York'));
    expect(rows[6]?.slice(1, 4)).toEqual([hour, 0, hour]);
  });

  it('shows zero throughout an empty week', () => {
    expect(hourlyActivity([], 'me', range('2026-12-20', 'Asia/Kathmandu')).flat()).toEqual(Array(168).fill(0));
  });
});
