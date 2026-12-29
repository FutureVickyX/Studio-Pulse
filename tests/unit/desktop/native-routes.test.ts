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

  it('only the app’s own pages in its three windows', () => {
    expect(capabilities.map(({ windows }) => windows).sort()).toEqual([['indicator'], ['main'], ['sign-in']]);
    for (const { identifier, remote, webviews } of capabilities) {
      expect([remote, webviews], identifier).toEqual([undefined, undefined]);
    }
  });

  it('and only the main window can ask for a sign-in to the workspace', () => {
    expect(mayCall('allow-create-workspace-pass')).toEqual([['main']]);
  });

  it('a password is typed only in the sign-in window, which can do nothing else', () => {
    expect(mayCall('allow-sign-in')).toEqual([['sign-in']]);
    expect(mayCall('allow-sign-up')).toEqual([['sign-in']]);
    expect(mayCall('allow-open-sign-in-window')).toEqual([['main']]);
    const signIn = capabilities.find(({ windows }) => windows.includes('sign-in'));
    expect([...signIn.permissions].sort()).toEqual([
      'allow-get-account-status', 'allow-get-settings', 'allow-sign-in', 'allow-sign-up',
      'core:event:allow-listen', 'core:event:allow-unlisten',
    ]);
  });
});
