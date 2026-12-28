/** The web app inside the desktop app: who it listens to, and what it does with what it hears. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatLocation, parseLocation, sectionOf } from '../../../apps/web/src/lib/router';
import { APP_ORIGIN, WORKSPACE_SECTIONS } from '../../../packages/shared-types/src/embed';

type Listener = (event: Record<string, unknown>) => void;

/** A page load with `around` as the pages around it, nearest first. */
async function load(around: string[] | null, hash = '#/') {
  vi.resetModules();
  const listeners = new Map<string, Listener[]>();
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown, target: string) => sent.push([message, target]) };
  const stored = new Map<string, string>();
  const page: Record<string, unknown> = {
    location: { hash, ancestorOrigins: around ?? [] },
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: (type: string, listener: Listener) => listeners.set(type, (listeners.get(type) ?? []).filter((one) => one !== listener)),
  };
  page.parent = around === null ? page : parent;
  vi.stubGlobal('window', page);
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubEnv('DEV', false);
  const embed = await import('../../../apps/web/src/lib/embed');
  const hear = (data: unknown, { source = parent as unknown, origin = APP_ORIGIN } = {}) =>
    listeners.get('message')?.forEach((listener) => listener({ data, source, origin }));
  const press = (event: Record<string, unknown>) => {
    const preventDefault = vi.fn();
    listeners.get('keydown')?.forEach((listener) => listener({ key: '', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, target: null, preventDefault, ...event }));
    return preventDefault.mock.calls.length > 0;
  };
  return { embed, sent, stored, hear, press, location: page.location as { hash: string }, listeners };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const go = { type: 'go', section: 'tasks' };

describe('knowing the app', () => {
  it('only the installed app straight around the page counts', async () => {
    const { embed } = await load([APP_ORIGIN]);
    expect(embed.embedded).toBe(true);
    const inside = (...ancestorOrigins: string[]) => embed.appAround({ parent: {}, location: { ancestorOrigins } } as unknown as Window);
    expect(inside(APP_ORIGIN)).toBe(APP_ORIGIN);
    expect(inside(APP_ORIGIN, 'https://evil.example')).toBe(APP_ORIGIN);
    for (const around of [[], ['https://evil.example'], ['https://evil.example', APP_ORIGIN], ['https://tauri.localhost'], ['http://tauri.localhost:8080'], ['http://127.0.0.1:1420'], ['null']]) {
      expect(inside(...around), String(around)).toBeNull();
    }
  }, 30_000); // The first import takes a while on a busy machine.

  it('in a browser it neither listens nor speaks', async () => {
    const { embed, sent, listeners } = await load(null);
    expect(embed.embedded).toBe(false);
    embed.followApp();
    embed.onAppMessage(() => {});
    embed.tellApp({ type: 'ready' });
    expect(sent).toEqual([]);
    expect([...listeners.keys()].filter((type) => type !== 'storage')).toEqual([]);
  });

  it('hears only the page around it, at the app’s address', async () => {
    const { embed, hear } = await load([APP_ORIGIN]);
    const heard: unknown[] = [];
    const stop = embed.onAppMessage((message) => heard.push(message));
    hear(go, { source: {} });
    hear(go, { origin: 'https://evil.example' });
    hear(go, { origin: 'null' });
    hear({ type: 'go', section: 'settings' });
    expect(heard).toEqual([]);
    hear(go);
    expect(heard).toEqual([go]);
    stop();
    hear(go);
    expect(heard).toHaveLength(1);
  });

  it('answers the app’s address only', async () => {
    const { embed, sent } = await load([APP_ORIGIN]);
    embed.tellApp({ type: 'ready' });
    expect(sent).toEqual([[{ type: 'ready' }, APP_ORIGIN]]);
  });
});

describe('following the app', () => {
  it('goes to its pages, and opens notifications over the page that is showing', async () => {
    const { embed, hear, location } = await load([APP_ORIGIN], '#/projects');
    embed.followApp();
    for (const [section, hash] of [['notifications', '#/projects?panel=notifications'], ['tasks', '#/tasks'], ['analytics', '#/analytics'], ['overview', '#/']]) {
      hear({ type: 'go', section });
      expect(location.hash).toBe(hash);
    }
  });

  it('knows every page the app has an entry for', async () => {
    const { embed, hear, location } = await load([APP_ORIGIN]);
    embed.followApp();
    for (const section of WORKSPACE_SECTIONS) {
      hear({ type: 'go', section });
      // A page it doesn't know would be replaced by another, so the address would change.
      const { route, notifications } = parseLocation(location.hash);
      expect(formatLocation(parseLocation(location.hash))).toBe(location.hash);
      expect(notifications ? 'notifications' : sectionOf(route)).toBe(section);
    }
  });

  it('looks like the app, whatever it is sent', async () => {
    const { embed, hear, stored } = await load([APP_ORIGIN]);
    embed.followApp();
    hear({ type: 'appearance', appearance: { theme: 'light', density: 'compact', textSize: 15, contrast: true } });
    const saved = () => JSON.parse([...stored.values()].join());
    expect(saved()).toEqual({ theme: 'light', density: 'compact', textSize: 15, contrast: true });
    hear({ type: 'appearance', appearance: { theme: 'url(x)', textSize: 900 } });
    expect(saved()).toEqual({ theme: 'dark', density: 'comfortable', textSize: 13, contrast: false });
  });

  it('passes on the app’s shortcuts and nothing else that is typed', async () => {
    const { embed, press, sent } = await load([APP_ORIGIN]);
    embed.followApp();
    const forwarded = (event: Record<string, unknown>) => {
      sent.length = 0;
      const stopped = press(event);
      expect(stopped).toBe(sent.length > 0);
      return stopped;
    };
    expect(forwarded({ key: '2', code: 'Digit2', ctrlKey: true })).toBe(true);
    expect(sent).toEqual([[{ type: 'key', key: '2', code: 'Digit2', ctrlKey: true, shiftKey: false }, APP_ORIGIN]]);
    expect(forwarded({ key: '&', code: 'Digit1', ctrlKey: true })).toBe(true);
    expect(forwarded({ key: ',', code: 'Comma', ctrlKey: true })).toBe(true);
    expect(forwarded({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(forwarded({ key: 'b', code: 'KeyB', ctrlKey: true })).toBe(true);
    expect(forwarded({ key: '?', code: 'Slash', shiftKey: true })).toBe(true);
    for (const typed of [
      { key: 'a', code: 'KeyA' }, { key: '2', code: 'Digit2' }, { key: 'v', code: 'KeyV', ctrlKey: true }, { key: 'k', code: 'KeyK', ctrlKey: true },
      { key: 'End', code: 'Numpad1', ctrlKey: true }, { key: '2', code: 'Digit2', ctrlKey: true, altKey: true },
      { key: '2', code: 'Digit2', ctrlKey: true, defaultPrevented: true },
    ]) expect(forwarded(typed), JSON.stringify(typed)).toBe(false);
    // Bold and a question mark belong to the text.
    expect(embed.isAppShortcut({ key: 'b', code: 'KeyB', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }, true)).toBe(false);
    expect(embed.isAppShortcut({ key: '?', code: 'Slash', ctrlKey: false, shiftKey: true, altKey: false, metaKey: false }, true)).toBe(false);
  });

  it('a key held down is sent once', async () => {
    const { embed, press, sent } = await load([APP_ORIGIN]);
    embed.followApp();
    expect(press({ key: '2', code: 'Digit2', ctrlKey: true, repeat: true })).toBe(true);
    expect(sent).toEqual([]);
  });
});
