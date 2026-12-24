import type { StartupStatus } from '@studio-pulse/shared-types';

/** What the "Launch when Windows starts" switch cannot say by itself; null when it says it all. */
export function startupNote(status: StartupStatus | null, loading: boolean): string | null {
  if (!status) return loading ? null : 'Status unavailable.';
  return status.registered && !status.enabled ? 'Registered, but Windows will not start it. See below.' : null;
}
