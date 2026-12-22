import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StorageListener = (event: { key: string | null; newValue: string | null }) => void;

let stored: Map<string, string>;
let blocked: boolean;
let fromAnotherTab: StorageListener;

/** A fresh copy of the module, since it keeps what it read for as long as the page lives. */
async function load() {
  vi.resetModules();
  return import('../../../packages/ui/src/prefs');
}

type Preference<T> = readonly [T, (update: (current: T) => T) => void];

/** What a component using the hook gets when it renders now. */
function use<T>(hook: () => Preference<T>): Preference<T> {
  let result: Preference<T> | undefined;
  renderToStaticMarkup(createElement(() => {
    result = hook();
    return null;
  }));
  if (!result) throw new Error('did not render');
  return result;
}

const parseCount = (text: string | null) => (text === null ? 0 : Number(text));

beforeEach(() => {
  stored = new Map();
  blocked = false;
  const guard = () => {
    if (blocked) throw new Error('storage is blocked');
  };
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => (guard(), stored.get(key) ?? null),
      setItem: (key: string, value: string) => (guard(), void stored.set(key, value)),
    },
    addEventListener: (type: string, listener: StorageListener) => {
      if (type === 'storage') fromAnotherTab = listener;
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('usePreference', () => {
  it('starts from what was stored', async () => {
    stored.set('count', '4');
    const { usePreference } = await load();
    expect(use(() => usePreference('count', parseCount))[0]).toBe(4);
  });

  it('shares one value between every component that uses the key', async () => {
    const { usePreference } = await load();
    const [, save] = use(() => usePreference('count', parseCount));
    save((count) => count + 1);
    save((count) => count + 1);
    expect(use(() => usePreference('count', parseCount))[0]).toBe(2);
    expect(use(() => usePreference('other', parseCount))[0]).toBe(0);
    expect(stored).toEqual(new Map([['count', '2']]));
  });

  it('takes a change made in another tab, and ignores keys it does not know', async () => {
    const { usePreference } = await load();
    use(() => usePreference('count', parseCount));
    fromAnotherTab({ key: 'count', newValue: '7' });
    fromAnotherTab({ key: 'unknown', newValue: '9' });
    fromAnotherTab({ key: null, newValue: null });
    expect(use(() => usePreference('count', parseCount))[0]).toBe(7);
  });

  it('still works for this window when storage is blocked', async () => {
    blocked = true;
    const { usePreference } = await load();
    const [value, save] = use(() => usePreference('count', parseCount));
    expect(value).toBe(0);
    save(() => 3);
    expect(use(() => usePreference('count', parseCount))[0]).toBe(3);
  });
});
