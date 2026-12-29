import type { StartupStatus } from '@studio-pulse/shared-types';

/** What the "Launch when Windows starts" switch cannot say by itself; null when it says it all. */
export function startupNote(status: StartupStatus | null, loading: boolean): string | null {
  return status || loading ? null : 'Status unavailable.';
}
