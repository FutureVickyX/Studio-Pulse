import { useSyncExternalStore } from 'react';

// The Windows motion setting can change while the tray app is still running.
const preference = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-reduced-motion: reduce)');
function subscribe(notify: () => void) {
  preference?.addEventListener('change', notify);
  return () => preference?.removeEventListener('change', notify);
}

export function useReduce(): boolean {
  return useSyncExternalStore(subscribe, () => preference?.matches ?? false, () => true);
}
