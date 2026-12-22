import { useEffect, useMemo, useRef, useState } from 'react';
import type { TrackingEvent } from '@studio-pulse/shared-types';
import type { DateRange, UsageSummary } from '@studio-pulse/time-engine';
import { resolveRange, summarize } from '@studio-pulse/time-engine';
import { call, toCommandError } from '../lib/api';
import type { ApiError } from '../lib/api';
import { addDaysToKey } from '../lib/days';
import { HISTORY_DAYS, joinToolHistory } from '../lib/toolHistory';
import type { ToolHistory } from '../lib/toolHistory';
import { useReport } from './useEvents';
import { useApplications, useToday } from './useLive';

export interface ToolHistoryState {
  /** The last 90 local days including today. Null until both parts have loaded. */
  history: ToolHistory | null;
  /** The finished days are being fetched. */
  loading: boolean;
  /** Showing the previous history while a new day's (or time zone's) loads. */
  stale: boolean;
  error: ApiError | null;
  reload: () => void;
}

interface FinishedDays {
  fetched: { events: TrackingEvent[]; range: DateRange } | null;
  loading: boolean;
  error: ApiError | null;
}

/**
 * 90 days of tool use without polling 90 days of events: the finished days are fetched once per
 * local day and time zone (and on retry), and today comes from the live report. Applications
 * excluded from reports are always in the result, so showing or hiding them needs no fetch.
 */
export function useToolHistory(): ToolHistoryState {
  const today = useToday();
  const applications = useApplications();
  const live = useReport('today', { includeExcluded: true });
  const [state, setState] = useState<FinishedDays>({ fetched: null, loading: true, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // A response for an earlier day, time zone or attempt must not replace a newer one.
    let superseded = false;
    setState((previous) => (previous.loading ? previous : { ...previous, loading: true }));
    async function load() {
      try {
        const range = resolveRange('custom', {
          now: today.anchorMs,
          timeZone: today.timeZone,
          customStart: addDaysToKey(today.dayKey, 1 - HISTORY_DAYS),
          customEnd: addDaysToKey(today.dayKey, -1),
        });
        const events = await call('list_tracking_events', { range: { fromMs: range.startMs, toMs: range.endMs } });
        if (!superseded) setState({ fetched: { events, range }, loading: false, error: null });
      } catch (caught) {
        if (!superseded) setState((previous) => ({ ...previous, loading: false, error: toCommandError(caught) }));
      }
    }
    void load();
    return () => {
      superseded = true;
    };
    // `today` keeps its identity until the local day or the time zone changes.
  }, [today, attempt]);

  const finished = useMemo((): { summary: UsageSummary | null; error: ApiError | null } => {
    if (!state.fetched || !applications.data) return { summary: null, error: null };
    try {
      return {
        summary: summarize(state.fetched.events, {
          range: state.fetched.range,
          applications: applications.data,
          includeExcluded: true,
        }),
        error: null,
      };
    } catch (caught) {
      return { summary: null, error: toCommandError(caught) };
    }
  }, [state.fetched, applications.data]);

  const joined = useMemo(
    () => (finished.summary && live.summary ? joinToolHistory(finished.summary, live.summary) : null),
    [finished.summary, live.summary],
  );
  // At midnight one part moves to the new day before the other: keep the last whole history.
  const lastJoined = useRef<ToolHistory | null>(null);
  if (joined) lastJoined.current = joined;

  const ownError = state.error ?? finished.error;
  return {
    history: joined ?? lastJoined.current,
    loading: state.loading,
    stale: joined === null && lastJoined.current !== null,
    error: ownError ?? live.error,
    reload: () => {
      if (ownError) setAttempt((count) => count + 1);
      if (live.error) live.reload();
    },
  };
}
