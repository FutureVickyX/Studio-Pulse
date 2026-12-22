import { useCallback, useSyncExternalStore } from 'react';

/**
 * A small preference kept in this browser or window (`localStorage`). Every component that reads a
 * key shares one value, and a change made in another tab or window arrives here too.
 */
interface Entry {
  value: unknown;
  readonly parse: (text: string | null) => unknown;
  readonly listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // No window (tests), or storage is blocked.
    return null;
  }
}

function entryFor<T>(key: string, parse: (text: string | null) => T): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { value: parse(read(key)), parse, listeners: new Set() };
    entries.set(key, entry);
  }
  return entry;
}

function put(entry: Entry, value: unknown): void {
  entry.value = value;
  for (const listener of entry.listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (event) => {
    const entry = event.key === null ? undefined : entries.get(event.key);
    if (entry) put(entry, entry.parse(event.newValue));
  });
}

/** `parse` turns stored text into a value and never throws. The value has to survive JSON. */
export function usePreference<T>(
  key: string,
  parse: (text: string | null) => T,
): readonly [T, (update: (current: T) => T) => void] {
  const entry = entryFor(key, parse);
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }, [entry]);
  const get = () => entry.value as T;
  const value = useSyncExternalStore(subscribe, get, get);
  const save = useCallback((update: (current: T) => T) => {
    const next = update(entry.value as T);
    put(entry, next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Storage is blocked or full: the choice lasts for this window only.
    }
  }, [entry, key]);
  return [value, save];
}
