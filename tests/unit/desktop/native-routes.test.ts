import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { isRoute, NAV_ITEMS, SETTINGS_TABS, settingsRoute } from '../../../apps/desktop/src/lib/routes';

// The native side keeps its own copy of the list and refuses anything else.
const rust = (file: string) => readFileSync(new URL(`../../../apps/desktop/src-tauri/src/${file}`, import.meta.url), 'utf8');

describe('routes the native side accepts', () => {
  const [, list = ''] = /const ROUTES: &\[&str\] = &\[([^\]]*)\]/.exec(rust('commands.rs')) ?? [];
  const accepted = [...list.matchAll(/"([^"]+)"/g)].map(([, route]) => route);

  it('are all pages of the app', () => {
    expect(accepted.length).toBeGreaterThan(0);
    expect(accepted.filter((route) => !isRoute(route))).toEqual([]);
  });

  it('include every page and every settings tab', () => {
    expect(accepted).toEqual(expect.arrayContaining([
      ...NAV_ITEMS.map(({ section }) => section), ...SETTINGS_TABS.map(({ tab }) => settingsRoute(tab)),
    ]));
  });
});

describe('who may call native commands', () => {
  // The team workspace is a website in a frame of the main window. Tauri answers a page only if a
  // capability covers its address, and none may name any address but the app's own.
  const folder = new URL('../../../apps/desktop/src-tauri/capabilities/', import.meta.url);
  const capabilities = readdirSync(folder).map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')));

  const mayCall = (permission: string) => capabilities.filter(({ permissions }) => permissions.includes(permission)).map(({ windows }) => windows);

  it('only the app’s own pages in its two windows', () => {
    expect(capabilities.map(({ windows }) => windows).sort()).toEqual([['indicator'], ['main']]);
    for (const { identifier, remote, webviews } of capabilities) {
      expect([remote, webviews], identifier).toEqual([undefined, undefined]);
    }
  });

  it('and only the main window can ask for a sign-in to the workspace', () => {
    expect(mayCall('allow-create-workspace-pass')).toEqual([['main']]);
  });

  it('no window can hand over a password: signing in only opens the browser', () => {
    expect(mayCall('allow-start-sign-in')).toEqual([['main']]);
    const names = [...rust('lib.rs').matchAll(/commands::(\w+),/g)].map(([, name]) => name);
    expect(names).toContain('start_sign_in');
    expect(names.filter((name) => /^(sign_in|sign_up|open_sign_in_window)$/.test(name!))).toEqual([]);
    expect(rust('commands.rs')).not.toMatch(/password/i);
  });
});
