import { useCallback, useEffect, useState } from 'react';
import type { DataSummary } from '@studio-pulse/shared-types';
import { call, toCommandError } from '../lib/api';
import type { ApiError } from '../lib/api';

/** Counts and dates of everything recorded on this device, read when the page opens and when the window comes back to it. */
export function useDataSummary() {
  const [summary, setSummary] = useState<DataSummary | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await call('get_data_summary'));
      setError(null);
    } catch (caught) {
      setError(toCommandError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  return { summary, error, loading, reload };
}
