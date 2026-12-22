import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioPulseClient } from '@studio-pulse/database';

import { watchLive } from '../../../apps/web/src/app/live';
import { WorkspaceContext, keys } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import { broughtTime, LIVE_FOR_MS, openIntervals, withLiveRow, withNewEntries } from '../../../apps/web/src/lib/live';
import type { LiveDevice, LiveRow } from '../../../apps/web/src/lib/live';
import { clearQueries, readQueryData, seedQueryData, updateQueries, useQuery } from '../../../apps/web/src/lib/store';
import { LiveNow } from '../../../apps/web/src/views/LiveNow';
import { TimeView } from '../../../apps/web/src/views/TimeView';

const NOW = Date.parse('2026-12-22T14:00:00.000Z');
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();

function row(over: Partial<LiveRow> = {}): LiveRow {
  return {
    id: 'r1', user_id: 'u1', device_id: 'd1', workspace_id: 'ws', entry_id: 'e2', application_id: 'blender', application_name: 'Blender',
    kind: 'active', started_at: at(-90), uploaded_at: at(-90), updated_at: at(-10), ...over,
  };
}
const nothing = { entry_id: null, application_id: null, application_name: null, kind: null, started_at: null };
const entry = (id: string, start: number, end: number) => ({
  id, workspace_id: 'ws', user_id: 'u1', application_id: 'figma', application_name: 'Figma', kind: 'active',
  started_at: at(start), ended_at: at(end), active_ms: (end - start) * 1000, idle_ms: 0, project_id: null, task_id: null,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
  clearQueries();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what is being recorded', () => {
  it('counts from the start of the interval, as time that is uploaded later under the same id', () => {
    const [open] = openIntervals([{ row: row(), seenAt: NOW }], NOW + 5000);
    expect(open).toMatchObject({ entryId: 'e2', applicationName: 'Blender', idle: false, elapsedMs: 95_000 });
    expect(open?.entry).toMatchObject({ id: 'e2', active_ms: 95_000, idle_ms: 0, ended_at: at(5), project_id: null });
    expect(openIntervals([{ row: row({ kind: 'idle' }), seenAt: NOW }], NOW)[0]?.entry).toMatchObject({ active_ms: 0, idle_ms: 90_000 });
  });

  it('never counts backwards when the device’s clock is ahead', () => {
    expect(openIntervals([{ row: row({ started_at: at(20) }), seenAt: NOW }], NOW)[0]?.elapsedMs).toBe(0);
  });

  it('leaves out a paused device and one that went quiet, by this browser’s own clock', () => {
    expect(openIntervals([{ row: row(nothing), seenAt: NOW }], NOW)).toEqual([]);
    const quiet: LiveDevice[] = [{ row: row({ updated_at: at(-9999) }), seenAt: NOW }];
    expect(openIntervals(quiet, NOW + LIVE_FOR_MS - 1)).toHaveLength(1);
    expect(openIntervals(quiet, NOW + LIVE_FOR_MS)).toEqual([]);
  });

  it('keeps one row per device, and never an older one over a newer one', () => {
    const devices = withLiveRow([{ row: row(), seenAt: 1 }], row({ device_id: 'd2' }), 2);
    expect(devices).toHaveLength(2);
    const next = withLiveRow(devices, row({ entry_id: 'e3', updated_at: at(0) }), 3);
    expect(next.map((device) => device.row.entry_id).sort()).toEqual(['e2', 'e3']);
    // The same instant in Realtime's format and in the API's.
    expect(withLiveRow(next, row({ entry_id: 'e1', updated_at: at(-20).replace('Z', '+00:00') }), 4)).toEqual(next);
  });

  it('tells new uploads from heartbeats', () => {
    expect(broughtTime(row(), row({ updated_at: at(20) }))).toBe(false);
    expect(broughtTime(row(), row({ uploaded_at: at(-90).replace('Z', '+00:00') }))).toBe(false);
    expect(broughtTime(row(), row({ uploaded_at: at(0) }))).toBe(true);
    expect(broughtTime(undefined, row({ uploaded_at: null }))).toBe(false);
  });

  it('puts new entries in newest first, once', () => {
    const merged = withNewEntries([entry('b', -100, -50), entry('a', -300, -200)], [entry('c', -40, -10), entry('b', -100, -45)]);
    expect(merged.map(({ id, active_ms: ms }) => [id, ms])).toEqual([['c', 30_000], ['b', 55_000], ['a', 100_000]]);
  });
});

describe('watchLive', () => {
  const day = keys.myTime('ws', '2026-12-22T00:00:00.000Z', '2026-12-23T00:00:00.000Z');
  const yesterday = keys.myTime('ws', '2026-12-21T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

  function start({ entries = () => Promise.resolve([] as unknown[]), live = [] as LiveRow[] } = {}) {
    const handlers: Record<string, (payload: { new: LiveRow }) => void> = {};
    const reads: { table: string; args: Record<string, unknown> }[] = [];
    const channel = {
      on: (_type: string, { event }: { event: string }, callback: (payload: { new: LiveRow }) => void) => { handlers[event] = callback; return channel; },
      subscribe: () => channel,
    };
    const client = {
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(async () => 'ok'),
      from(table: string) {
        const read = { table, args: {} as Record<string, unknown> };
        reads.push(read);
        const query = new Proxy({}, {
          get: (_, method: string) => method === 'then'
            ? (done: (value: unknown) => void, no: (error: unknown) => void) =>
              (table === 'live_activity' ? Promise.resolve(live) : entries()).then((data) => done({ data, error: null }), no)
            : (...args: unknown[]) => { read.args[`${method}:${String(args[0])}`] = args[1]; return query; },
        });
        return query;
      },
    };
    const stop = watchLive(client as unknown as StudioPulseClient, 'ws', 'u1');
    return { stop, reads, client, push: (value: LiveRow) => handlers.UPDATE?.({ new: value }) };
  }
  const shown = () => readQueryData<LiveDevice[]>(keys.live('ws'))?.map(({ row: r }) => r.entry_id);
  const ids = (key: string) => readQueryData<{ id: string }[]>(key)?.map(({ id }) => id);

  beforeEach(() => {
    seedQueryData<LiveDevice[]>(keys.live('ws'), [{ row: row(), seenAt: NOW }]);
    seedQueryData(day, [entry('e1', -400, -90)]);
    seedQueryData(yesterday, [entry('e0', -90_000, -89_000)]);
  });

  it('reads the interval that ended before showing the next one, and only what is new', async () => {
    let answer: (rows: unknown[]) => void = () => undefined;
    const { stop, reads, push } = start({ entries: () => new Promise((resolve) => { answer = resolve; }) });
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(100);
    expect(shown()).toEqual(['e2']); // still counting, so the total doesn't drop
    answer([entry('e2', -90, 0)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual(['e3']);
    expect(ids(day)).toEqual(['e2', 'e1']);
    expect(ids(yesterday)).toEqual(['e0']);
    expect(reads).toHaveLength(1);
    expect(reads[0]?.args).toMatchObject({ 'eq:user_id': 'u1', 'gt:created_at': at(-150) }); // a minute before the last known upload
    stop();
  });

  it('finds an upload that arrives after the next interval is already shown', async () => {
    // Its first attempt failed, or the computer was offline: the row moves on before the time arrives.
    const { stop, reads, push } = start({ entries: () => Promise.resolve([entry('e2', -90, 0), entry('late', -89_500, -89_400)]) });
    push(row({ entry_id: 'e3', started_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(50);
    expect(shown()).toEqual(['e3']);
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(5), updated_at: at(5) }));
    await vi.advanceTimersByTimeAsync(50);
    expect(reads.at(-1)?.args).toMatchObject({ 'gt:created_at': at(-90) });
    expect(ids(day)).toEqual(['e2', 'e1']);
    expect(ids(yesterday)).toEqual(['late', 'e0']);
    stop();
  });

  it('finds time that was uploaded while the lists and the live rows were being read again', async () => {
    const uploaded: unknown[] = [];
    const { stop, reads, push } = start({ entries: () => Promise.resolve([...uploaded]) });
    push(row({ updated_at: at(1) }));
    await vi.advanceTimersByTimeAsync(50);
    // Back in this tab: the list was answered just before the upload, the live rows just after it.
    uploaded.push(entry('e2', -90, 2));
    const next = row({ entry_id: 'e3', started_at: at(2), uploaded_at: at(2), updated_at: at(2) });
    seedQueryData<LiveDevice[]>(keys.live('ws'), [{ row: next, seenAt: NOW }]);
    push({ ...next, updated_at: at(30) });
    await vi.advanceTimersByTimeAsync(50);
    expect(reads.at(-1)?.args).toMatchObject({ 'gt:created_at': at(-90) });
    expect(ids(day)).toEqual(['e2', 'e1']);
    stop();
  });

  it('asks again for what it could not read', async () => {
    let offline = true;
    const { stop, push } = start({ entries: () => (offline ? Promise.reject(new Error('offline')) : Promise.resolve([entry('e2', -90, 0)])) });
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(ids(day)).toEqual(['e1']);
    offline = false;
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(0), updated_at: at(30) })); // the next heartbeat
    await vi.advanceTimersByTimeAsync(50);
    expect(ids(day)).toEqual(['e2', 'e1']);
    stop();
  });

  it('puts nothing into the lists once the workspace is closed: they may be the next person’s', async () => {
    let answer: (rows: unknown[]) => void = () => undefined;
    const { stop, push } = start({ entries: () => new Promise((resolve) => { answer = resolve; }) });
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(100);
    stop();
    clearQueries();
    seedQueryData(day, []);
    answer([entry('e2', -90, 0)]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(ids(day)).toEqual([]);
  });

  it('reads no time for rows it can’t compare yet', async () => {
    clearQueries();
    const { stop, reads, push } = start();
    push(row({ uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(50);
    expect(reads).toEqual([]);
    stop();
  });

  it('moves on without it when that takes too long', async () => {
    const { stop, push } = start({ entries: () => new Promise(() => undefined) });
    push(row({ entry_id: 'e3', started_at: at(0), uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(shown()).toEqual(['e3']);
    stop();
  });

  it('a heartbeat or a teammate’s change reads none of your time', async () => {
    const { stop, reads, push } = start();
    push(row({ updated_at: at(1) }));
    await vi.advanceTimersByTimeAsync(50);
    expect(reads).toHaveLength(1); // only the first row looks back
    push(row({ updated_at: at(5) }));
    push(row({ user_id: 'u2', entry_id: 'm1', uploaded_at: at(0), updated_at: at(0) }));
    await vi.advanceTimersByTimeAsync(50);
    expect(shown()?.sort()).toEqual(['e2', 'm1']);
    expect(reads).toHaveLength(1);
    stop();
  });

  it('without a realtime connection, finds the same by asking', async () => {
    const { stop, reads } = start({ live: [row({ user_id: 'u2', device_id: 'd9', entry_id: 'm1', updated_at: at(20) })] });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads.map((read) => read.table)).toEqual(['live_activity']);
    expect(shown()).toEqual(['m1']); // u1's device is no longer listed
    stop();
  });

  it('stops asking and leaves its channel when the workspace closes', async () => {
    const { stop, reads, client } = start();
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toEqual([]);
    expect(client.removeChannel).toHaveBeenCalledOnce();
  });
});

describe('updateQueries', () => {
  it('starts a load in flight again, so an answer from before the change can’t undo it', async () => {
    const answers: ((rows: string[]) => void)[] = [];
    let reload: () => Promise<void> = async () => undefined;
    renderToStaticMarkup(createElement(() => {
      reload = useQuery<string[]>('list:1', () => new Promise((resolve) => { answers.push(resolve); })).reload;
      return null;
    }));
    void reload();
    updateQueries<string[]>('list:', (current) => [...current, 'new']);
    expect(answers).toHaveLength(2);
    answers[1]?.(['old', 'new']);
    answers[0]?.(['old']);
    await vi.advanceTimersByTimeAsync(0);
    expect(readQueryData('list:1')).toEqual(['old', 'new']);
  });
});

describe('Right now', () => {
  const value = {
    client: {}, members: ['u1', 'u2'].map((userId) => ({ userId })), workspaces: [], workspace: { id: 'ws', name: 'Northwind', role: 'owner', timeEntryVisibility: 'admins' },
    user: { id: 'u1', email: null, displayName: 'Ana Member' }, nav: { location: {}, navigate: () => {} },
    memberName: (id: string) => ({ u1: 'Ana Member', u2: 'Mia Okafor' })[id] ?? 'Former member',
  } as unknown as WorkspaceContextValue;
  const text = (view: () => unknown) => renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, createElement(view as () => null)))
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('lists you first, then teammates, each with the time so far', () => {
    seedQueryData<LiveDevice[]>(keys.live('ws'), [
      { row: row({ user_id: 'u2', kind: 'idle', application_name: 'Figma', started_at: at(-3725) }), seenAt: NOW },
      { row: row(), seenAt: NOW },
    ]);
    expect(text(LiveNow)).toMatch(/Right now AM You Blender · since .* 0:01:30 MO Mia Okafor Figma · idle since .* 1:02:05/);
  });

  it('never calls somebody who is working a former member: they may have only just joined', () => {
    seedQueryData<LiveDevice[]>(keys.live('ws'), [{ row: row({ user_id: 'u3' }), seenAt: NOW }]);
    expect(text(LiveNow)).toMatch(/Teammate Blender/);
  });

  it('is absent while nobody records anything', () => {
    seedQueryData<LiveDevice[]>(keys.live('ws'), [{ row: row(nothing), seenAt: NOW }]);
    expect(text(LiveNow).trim()).toBe('');
  });

  it('counts the open interval in your totals, once, and never a teammate’s', () => {
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    seedQueryData<LiveDevice[]>(keys.live('ws'), [{ row: row(), seenAt: NOW }, { row: row({ user_id: 'u2', entry_id: 'm1' }), seenAt: NOW }]);
    // Rendering decides the range, so every range read is answered with the same day.
    expect(text(TimeView)).toMatch(/Active 0:01:30 .*Sessions 1 /);
  });
});
