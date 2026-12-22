/**
 * What people are working in right now (`live_activity`: one row per device). The desktop sends a
 * row when the application changes and every 30 seconds in between; it carries when the interval
 * began, so each screen counts the seconds itself. Row-level security decides whose rows are read:
 * your own, and everyone's for owners and admins where the workspace lets them see tracked time.
 */

import type { StudioPulseClient, Tables } from '@studio-pulse/database';

import { list } from './api';
import type { TimeEntry } from './time';

export type LiveRow = Tables<'live_activity'>;
type OpenRow = LiveRow & { [K in 'entry_id' | 'application_id' | 'application_name' | 'kind' | 'started_at']: NonNullable<LiveRow[K]> };

/** A device's row, and when it reached this browser (by this browser's clock, which may not match the server's). */
export interface LiveDevice {
  readonly row: LiveRow;
  readonly seenAt: number;
}

/** Three missed heartbeats: the device is asleep, offline or closed. The database stops showing it then too. */
export const LIVE_FOR_MS = 90_000;

export async function listLive(client: StudioPulseClient, workspaceId: string): Promise<LiveDevice[]> {
  const rows = list(await client.from('live_activity').select('*').eq('workspace_id', workspaceId));
  const seenAt = Date.now();
  return rows.map((row) => ({ row, seenAt }));
}

export const sameDevice = (a: LiveRow, b: LiveRow) => a.user_id === b.user_id && a.device_id === b.device_id;

/** `devices` with this row in place of the device's previous one, unless that one is newer. */
export function withLiveRow(devices: readonly LiveDevice[], row: LiveRow, seenAt: number): LiveDevice[] {
  const known = devices.find((device) => sameDevice(device.row, row));
  if (known && Date.parse(known.row.updated_at) > Date.parse(row.updated_at)) return [...devices];
  return [...devices.filter((device) => device !== known), { row, seenAt }];
}

/** Newly uploaded time came with this row. */
export function broughtTime(known: LiveRow | undefined, row: LiveRow): boolean {
  return row.uploaded_at !== null && (!known?.uploaded_at || Date.parse(known.uploaded_at) !== Date.parse(row.uploaded_at));
}

export interface OpenInterval {
  readonly entryId: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly applicationName: string;
  readonly idle: boolean;
  readonly startedAt: string;
  readonly elapsedMs: number;
  /** The same interval as tracked time that ends now, to count together with what is uploaded. */
  readonly entry: TimeEntry;
}

/** The intervals being recorded at `now`. */
export function openIntervals(devices: readonly LiveDevice[], now: number): OpenInterval[] {
  return devices
    .filter((device): device is { row: OpenRow; seenAt: number } => device.row.entry_id !== null && now - device.seenAt < LIVE_FOR_MS)
    .map(({ row }) => {
      // The device's clock can be ahead of this one.
      const elapsedMs = Math.max(0, now - Date.parse(row.started_at));
      const idle = row.kind === 'idle';
      return {
        entryId: row.entry_id, userId: row.user_id, deviceId: row.device_id, applicationName: row.application_name,
        idle, startedAt: row.started_at, elapsedMs,
        entry: {
          id: row.entry_id, workspace_id: row.workspace_id, user_id: row.user_id,
          application_id: row.application_id, application_name: row.application_name, kind: row.kind as TimeEntry['kind'],
          started_at: row.started_at, ended_at: new Date(Date.parse(row.started_at) + elapsedMs).toISOString(),
          active_ms: idle ? 0 : elapsedMs, idle_ms: idle ? elapsedMs : 0, project_id: null, task_id: null,
        },
      };
    });
}

/** `current` with `added` put in, newest first; an entry in both is taken from `added`. */
export function withNewEntries<T extends { id: string; started_at: string }>(current: readonly T[], added: readonly T[]): T[] {
  if (added.length === 0) return [...current];
  const ids = new Set(added.map((entry) => entry.id));
  return [...added, ...current.filter((entry) => !ids.has(entry.id))]
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}
