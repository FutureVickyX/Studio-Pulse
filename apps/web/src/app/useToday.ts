import { useEffect, useState } from 'react';
import { resolveRange } from '@studio-pulse/time-engine';
import { TIME_ZONE, todayKey } from '../lib/format';

/**
 * Today's local day key, re-rendering when the day turns: a timer for local midnight, and a check
 * when the tab is shown again (background tabs and a sleeping computer delay timers).
 */
export function useToday(): string {
  const [today, setToday] = useState(() => todayKey());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      setToday(todayKey(now));
      // The next local midnight (DST-safe), and a second more so the new day has surely begun.
      const midnight = resolveRange('today', { now, timeZone: TIME_ZONE }).endMs;
      timer = setTimeout(check, midnight - now + 1_000);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return today;
}
