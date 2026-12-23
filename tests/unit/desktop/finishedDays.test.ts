import { describe, expect, it, vi } from 'vitest';
import type { TimeRangeInput, TrackingEvent } from '@studio-pulse/shared-types';

import { resolveRange, summarize } from '../../../packages/time-engine/src';
import { createFinishedDaysStore } from '../../../apps/desktop/src/lib/finishedDays';
import type { LocalDay } from '../../../apps/desktop/src/lib/finishedDays';
import { HISTORY_DAYS, joinToolHistory } from '../../../apps/desktop/src/lib/toolHistory';

const MIN = 60_000;
const HOUR = 60 * MIN;
const day = (dayKey: string, timeZone = 'UTC'): LocalDay => ({ dayKey, timeZone, anchorMs: Date.parse(`${dayKey}T12:00:00Z`) });
const TODAY = day('2026-12-04');

const event = (start: string, minutes: number, applicationId = 'figma') => ({
  id: `${applicationId} ${start}`, deviceId: 'device', applicationId, applicationName: applicationId, kind: 'active', state: 'closed',
  startedAt: start, endedAt: new Date(Date.parse(start) + minutes * MIN).toISOString(),
  durationSeconds: minutes * 60, activeSeconds: minutes * 60, idleSeconds: 0, projectId: null, taskId: null, revision: 1,
}) as TrackingEvent;

/** Let pending promise callbacks run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness() {
  const reads: Array<{ range: TimeRangeInput; resolve: (events: TrackingEvent[]) => void; reject: (error: unknown) => void }> = [];
  const fetchEvents = vi.fn((range: TimeRangeInput) => new Promise<TrackingEvent[]>((resolve, reject) => {
    reads.push({ range, resolve, reject });
  }));
  return { reads, fetchEvents, store: createFinishedDaysStore(fetchEvents) };
}

describe('createFinishedDaysStore', () => {
  it('reads the history up to the day before yesterday, once for a day however often it is asked', async () => {
    const { reads, fetchEvents, store } = harness();
    store.load(TODAY);
    store.load(day('2026-12-04'));
    expect(store.getSnapshot()).toEqual({ data: undefined, error: null, loading: true });
    expect(reads[0]!.range).toEqual({ fromMs: Date.parse('2026-09-06T00:00:00Z'), toMs: Date.parse('2026-12-03T00:00:00Z') });

    reads[0]!.resolve([event('2026-12-01T09:00:00Z', 60)]);
    await flush();
    const { data, loading } = store.getSnapshot();
    expect(loading).toBe(false);
    expect(data!.byDay).toHaveLength(HISTORY_DAYS - 2);
    expect(data!.byApplication).toMatchObject([{ applicationId: 'figma', name: 'figma', activeMs: HOUR }]);

    // Leaving the page and coming back: nobody listened in between.
    store.load(day('2026-12-04'));
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().data).toBe(data);
  });

  it.each([['the next day', day('2026-12-05')], ['another time zone', day('2026-12-04', 'Asia/Tokyo')]])(
    'reads again for %s, and shows the previous days meanwhile', async (_name, next) => {
      const { reads, store } = harness();
      store.load(TODAY);
      reads[0]!.resolve([]);
      await flush();
      const before = store.getSnapshot().data;
      store.load(next);
      expect(store.getSnapshot()).toEqual({ data: before, error: null, loading: true });
      reads[1]!.resolve([]);
      await flush();
      expect(store.getSnapshot().data!.range.timeZone).toBe(next.timeZone);
      expect(store.getSnapshot().data).not.toBe(before);
    });

  it('ignores a response that a newer read has overtaken', async () => {
    const { reads, store } = harness();
    store.load(TODAY);
    store.load(day('2026-12-05'));
    reads[1]!.resolve([]);
    await flush();
    reads[0]!.resolve([]);
    await flush();
    expect(store.getSnapshot().data!.range.days.at(-1)).toBe('2026-12-03');
  });

  it('after a failure, a retry keeps the message until it is done and a new visit starts afresh', async () => {
    const { reads, store } = harness();
    const fail = async (index: number) => {
      reads[index]!.reject({ code: 'storage', message: 'The database is locked.' });
      await flush();
    };
    store.load(TODAY);
    await fail(0);
    expect(store.getSnapshot()).toMatchObject({ data: undefined, error: { message: 'The database is locked.' }, loading: false });
    store.retry(TODAY);
    store.retry(TODAY);
    expect(store.getSnapshot()).toMatchObject({ error: { message: 'The database is locked.' }, loading: true });
    await fail(1);
    store.load(TODAY);
    expect(store.getSnapshot()).toEqual({ data: undefined, error: null, loading: true });
    expect(reads).toHaveLength(3);
  });

  it('forgets deleted history, including a read that started before the deletion', async () => {
    const { reads, store } = harness();
    store.load(TODAY);
    store.clear();
    reads[0]!.resolve([event('2026-12-01T09:00:00Z', 60)]);
    await flush();
    expect(store.getSnapshot()).toEqual({ data: undefined, error: null, loading: false });
    store.load(TODAY);
    expect(reads).toHaveLength(2);
  });

  it('leaves yesterday to the live report, so an interval shortened after midnight stays right', async () => {
    const { reads, store } = harness();
    store.load(TODAY);
    const events = (minutes: number) => [event('2026-12-01T09:00:00Z', 60), event('2026-12-03T20:50:00Z', minutes)];
    const read = (all: TrackingEvent[], { fromMs, toMs }: TimeRangeInput) =>
      all.filter((item) => Date.parse(item.endedAt) > fromMs && Date.parse(item.startedAt) < toMs);
    // Just after midnight the interval is still running; later the tracker ends it at the last input.
    reads[0]!.resolve(read(events(200), reads[0]!.range));
    await flush();
    const range = resolveRange('custom', { now: TODAY.anchorMs, timeZone: 'UTC', customStart: '2026-12-03', customEnd: '2026-12-04' });
    const history = joinToolHistory(store.getSnapshot().data!, summarize(events(180), { range, applications: [] }), [])!;
    expect(history.days).toHaveLength(HISTORY_DAYS);
    expect(history.days.at(-2)).toMatchObject({ day: '2026-12-03', activeByApplication: { figma: 3 * HOUR } });
    expect(history.days.at(-1)).toMatchObject({ day: '2026-12-04', activeByApplication: {} });
  });
});
