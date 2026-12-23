import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { isRoute, NAV_ITEMS, SETTINGS_TABS, settingsRoute } from '../../../apps/desktop/src/lib/routes';
import { formatLocation, parseLocation } from '../../../apps/web/src/lib/router';

// The native side keeps its own copy of both lists and refuses anything else.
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

describe('workspace pages the native side opens', () => {
  const [source = ''] = rust('workspace_link.rs').split('#[cfg(test)]');
  const opened = [...source.matchAll(/"(#\/[a-z/]*)"/g)].map(([, hash = '']) => hash);

  it('all exist in the web app', () => {
    expect(opened).toContain('#/settings/workspace');
    // An address the web app doesn't know falls back to another page, so it wouldn't come back unchanged.
    // Notifications is a panel over a page, so its own address does change.
    const unknown = opened.filter((hash) => !parseLocation(hash).notifications && formatLocation(parseLocation(hash)) !== hash);
    expect(unknown).toEqual([]);
  });
});
