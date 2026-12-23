/** Keeps "right now" and your own tracked time current while the workspace is open. */

import { useEffect, useMemo, useState } from 'react';
import type { StudioPulseClient } from '@studio-pulse/database';

import { listMyNewTime } from '../lib/api';
import { broughtTime, listLive, openIntervals, sameDevice, withLiveRow, withNewEntries } from '../lib/live';
import type { LiveDevice, LiveRow, OpenInterval } from '../lib/live';
import { invalidate, readQueryData, setQueryData, updateQueries, useQuery } from '../lib/store';
import type { TimeEntry } from '../lib/time';
import { keys, useWorkspace } from './workspace';

/** Also asked for this often, for networks that block the realtime connection. */
const POLL_MS = 30_000;
/** Reports and project time are read whole, so new time refreshes them at most this often. */
const REPORTS_MS = 10_000;
/** How long the interval that just ended may wait for its upload to be read. */
const HANDOVER_MS = 1_500;
/** The lists and the live rows are first read side by side: what was uploaded this long before may be missing. */
const OPENING_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Reads only your entries uploaded after `sinceIso`, and puts them into every list already loaded. */
async function addMyTime(client: StudioPulseClient, workspaceId: string, userId: string, sinceIso: string, stopped: () => boolean): Promise<void> {
  const added = await listMyNewTime(client, { workspaceId, userId, sinceIso });
  // The lists may be somebody else's by now: their keys don't say whose they are.
  if (stopped()) return;
  updateQueries<TimeEntry[]>(`ws:${workspaceId}:time:mine:`, (current, key) => {
    // `keys.myTime`: two ISO instants. Other keys here aren't lists of a range.
    const [, from = '', to = ''] = /:([\d-]{10}T[\d:.]{12}Z):([\d-]{10}T[\d:.]{12}Z)$/.exec(key) ?? [];
    if (!from) return key.endsWith(':any') && current.length === 0 ? added : current;
    return withNewEntries(current, added.filter(({ started_at: at }) => Date.parse(at) >= Date.parse(from) && Date.parse(at) < Date.parse(to)));
  });
  updateQueries<TimeEntry[] | null>(`ws:${workspaceId}:activity:${userId}:`, (current) => current && withNewEntries(current, added));
}

export function watchLive(client: StudioPulseClient, workspaceId: string, userId: string): () => void {
  const key = keys.live(workspaceId);
  let stopped = false;
  let reports: ReturnType<typeof setTimeout> | undefined;
  /** For each of your devices, the upload (`uploaded_at`) up to which your lists are known to be complete. */
  let complete: Map<string, string> | undefined;
  let openedLate = false;

  const refreshReports = () => {
    reports ??= setTimeout(() => {
      reports = undefined;
      for (const part of ['project:', 'task:', 'analytics:']) {
        // A list of sessions being read isn't: that would close the pages opened with "Show more".
        invalidate(`ws:${workspaceId}:time:${part}`, (query) => !query.includes(':analytics:sessions:') || query.endsWith(':day'));
      }
    }, REPORTS_MS);
  };
  const refreshMine = () => {
    invalidate(`ws:${workspaceId}:time:mine:`);
    invalidate(`ws:${workspaceId}:activity:${userId}:`);
  };

  // Back in a workspace that was open before: nothing kept its rows and time current meanwhile.
  if (readQueryData(key) !== undefined) {
    invalidate(key);
    invalidate(`ws:${workspaceId}:time:`);
    refreshMine();
  }

  /** Puts what this device uploaded since last time into your lists. One that fails is tried again with the next row. */
  const catchUp = async (known: Map<string, string>, device: string, uploadedAt: string) => {
    const since = known.get(device);
    if (since && Date.parse(since) === Date.parse(uploadedAt)) return;
    if (!since) refreshMine();
    else {
      try {
        await addMyTime(client, workspaceId, userId, since, () => stopped);
      } catch {
        return;
      }
    }
    known.set(device, uploadedAt);
  };

  const receive = async (row: LiveRow) => {
    const devices = readQueryData<LiveDevice[]>(key);
    if (!devices) return; // Not read yet. The poll sees to a read that failed.
    complete ??= new Map(openedLate ? [] : devices.flatMap(({ row: { user_id: user, device_id: device, uploaded_at: at } }) =>
      (user === userId && at ? [[device, new Date(Date.parse(at) - OPENING_MS).toISOString()] as const] : [])));
    if (broughtTime(devices.find((device) => sameDevice(device.row, row))?.row, row)) refreshReports();
    if (row.user_id === userId && row.uploaded_at) {
      // The interval that ended is read before it leaves the screen, so no total steps back.
      await Promise.race([catchUp(complete, row.device_id, row.uploaded_at), sleep(HANDOVER_MS)]);
    }
    if (!stopped) setQueryData<LiveDevice[]>(key, (current) => withLiveRow(current, row, Date.now()));
  };

  // Its own channel: if this table can't be watched, the workspace's other changes still arrive.
  const filter = { schema: 'public', table: 'live_activity', filter: `workspace_id=eq.${workspaceId}` } as const;
  const channel = client
    .channel(`live:${workspaceId}`)
    .on<LiveRow>('postgres_changes', { event: 'INSERT', ...filter }, ({ new: row }) => void receive(row))
    .on<LiveRow>('postgres_changes', { event: 'UPDATE', ...filter }, ({ new: row }) => void receive(row));
  channel.subscribe();

  const poll = setInterval(() => {
    if (document.visibilityState !== 'visible' || !navigator.onLine) return;
    if (readQueryData(key) === undefined) {
      openedLate = true;
      invalidate(key);
      return;
    }
    listLive(client, workspaceId).then(
      (found) => {
        if (stopped) return;
        setQueryData<LiveDevice[]>(key, (devices) => devices.filter(({ row }) => found.some((device) => sameDevice(device.row, row))));
        for (const { row } of found) void receive(row);
      },
      () => undefined, // The rows on screen run out by themselves.
    );
  }, POLL_MS);

  return () => {
    stopped = true;
    clearInterval(poll);
    clearTimeout(reports);
    void client.removeChannel(channel);
  };
}

/** The current time, moving only while `running`. */
function useNow(everyMs: number, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, everyMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [everyMs, running]);
  return now;
}

/** What is being recorded now, counting on every `everyMs`. Use it in small components: they render on each tick. */
export function useLive(everyMs = 1000): OpenInterval[] {
  const { client, workspace } = useWorkspace();
  const { data } = useQuery(keys.live(workspace.id), () => listLive(client, workspace.id));
  const now = useNow(everyMs, Boolean(data?.some(({ row }) => row.entry_id !== null)));
  return useMemo(() => openIntervals(data ?? [], now), [data, now]);
}

/** Your own part of it, as tracked time that ends now. */
export function useMyLiveTime(everyMs?: number): TimeEntry[] {
  const { user } = useWorkspace();
  const open = useLive(everyMs);
  return useMemo(() => open.filter((interval) => interval.userId === user.id).map((interval) => interval.entry), [open, user.id]);
}
