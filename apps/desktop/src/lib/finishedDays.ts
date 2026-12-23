/**
 * The finished days of the tool history: every day of it except yesterday and today. They no longer
 * change, and reading and adding up months of intervals is slow, so the result is kept while the
 * window is open. Yesterday still counts as recent because the tracker can shorten its last interval
 * after midnight, back to the last input, once the idle timeout has passed.
 * Pure, unit-tested (tests/unit/desktop/finishedDays.test.ts); the instance is in ./stores.
 */

import type { TimeRangeInput, TrackingEvent } from '@studio-pulse/shared-types';
import type { UsageSummary } from '@studio-pulse/time-engine';
import { resolveRange, summarize } from '@studio-pulse/time-engine';
import { addDaysToKey } from './days';
import { toCommandError } from './errors';
import type { ApiError } from './errors';
import type { ResourceState } from './resource';
import { HISTORY_DAYS } from './toolHistory';

/** Applications excluded from reports are included; names are those recorded with the intervals. */
export type FinishedDays = Pick<UsageSummary, 'range' | 'byDay' | 'byApplication'>;

/** The current local day (`useToday`). */
export interface LocalDay {
  dayKey: string;
  timeZone: string;
  anchorMs: number;
}

export interface FinishedDaysStore {
  getSnapshot: () => ResourceState<FinishedDays>;
  subscribe: (listener: () => void) => () => void;
  /** Read the days before `today`, unless they are here or on their way. The previous ones stay meanwhile. */
  load: (today: LocalDay) => void;
  /** Read them again; the error stays until that is done. */
  retry: (today: LocalDay) => void;
  /** Forget everything, because history was deleted. */
  clear: () => void;
}

export function createFinishedDaysStore(fetchEvents: (range: TimeRangeInput) => Promise<TrackingEvent[]>): FinishedDaysStore {
  let state: ResourceState<FinishedDays> = { data: undefined, error: null, loading: false };
  /** The day and time zone of the last load. */
  let key: string | null = null;
  /** A response for an earlier day, time zone or attempt must not replace a newer one. */
  let seq = 0;
  const listeners = new Set<() => void>();

  function emit(next: ResourceState<FinishedDays>) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function read(today: LocalDay, error: ApiError | null) {
    const mine = ++seq;
    key = keyOf(today);
    emit({ data: state.data, error, loading: true });
    try {
      const range = resolveRange('custom', {
        now: today.anchorMs,
        timeZone: today.timeZone,
        customStart: addDaysToKey(today.dayKey, 1 - HISTORY_DAYS),
        customEnd: addDaysToKey(today.dayKey, -2),
      });
      const events = await fetchEvents({ fromMs: range.startMs, toMs: range.endMs });
      if (mine !== seq) return;
      const { byDay, byApplication } = summarize(events, { range, applications: [] });
      emit({ data: { range, byDay, byApplication }, error: null, loading: false });
    } catch (caught) {
      if (mine === seq) emit({ data: state.data, error: toCommandError(caught), loading: false });
    }
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: (today) => {
      if (keyOf(today) !== key || (state.error && !state.loading)) void read(today, null);
    },
    retry: (today) => {
      if (!state.loading) void read(today, state.error);
    },
    clear: () => {
      seq += 1;
      key = null;
      emit({ data: undefined, error: null, loading: false });
    },
  };
}

const keyOf = (today: LocalDay) => `${today.dayKey} ${today.timeZone}`;
