import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ApiError } from '../lib/api';
import { addDaysToKey } from '../lib/days';
import { finishedDaysStore } from '../lib/stores';
import { joinToolHistory } from '../lib/toolHistory';
import type { ToolHistory } from '../lib/toolHistory';
import { useReport } from './useEvents';
import { useApplications, usePageVisible, useToday } from './useLive';

export interface ToolHistoryState {
  /** The last 90 local days including today. Null until both parts have loaded. */
  history: ToolHistory | null;
  /** No history yet, and no error: colours chosen now would change when it arrives. */
  pending: boolean;
  /** The finished days are being fetched. */
  loading: boolean;
  /** Showing the previous history while a new day's loads. */
  stale: boolean;
  error: ApiError | null;
  reload: () => void;
}

/**
 * The last whole history. It bridges midnight, when one part moves to the new day before the other,
 * and the moment the recent days need after returning to a page.
 */
let lastHistory: ToolHistory | null = null;

/**
 * 90 days of tool use without polling 90 days of events: the finished days are fetched once per
 * local day and time zone (and on retry), and yesterday and today come from a live report.
 * Applications excluded from reports are always in the result, so showing or hiding them needs no fetch.
 */
export function useToolHistory(): ToolHistoryState {
  const today = useToday();
  const visible = usePageVisible();
  const applications = useApplications();
  const finished = useSyncExternalStore(finishedDaysStore.subscribe, finishedDaysStore.getSnapshot);
  const recent = useReport('custom', {
    customStart: addDaysToKey(today.dayKey, -1),
    customEnd: today.dayKey,
    includeExcluded: true,
  });

  // `today` keeps its identity until the local day or the time zone changes. In the tray it can wait.
  useEffect(() => {
    if (visible) finishedDaysStore.load(today);
  }, [today, visible]);

  const joined = useMemo(
    () => (finished.data && recent.summary && applications.data
      ? joinToolHistory(finished.data, recent.summary, applications.data)
      : null),
    [finished.data, recent.summary, applications.data],
  );
  if (joined) lastHistory = joined;
  // Not loaded yet, or history was deleted.
  else if (!finished.data) lastHistory = null;

  const history = joined ?? lastHistory;
  const error = finished.error ?? recent.error;
  return {
    history,
    pending: history === null && error === null,
    loading: finished.loading,
    stale: history !== null && history.days[history.days.length - 1]?.day !== today.dayKey,
    error,
    reload: () => {
      if (finished.error) finishedDaysStore.retry(today);
      if (recent.error) recent.reload();
    },
  };
}
