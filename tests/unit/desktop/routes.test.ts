import { describe, expect, it } from 'vitest';
import type { Route } from '@studio-pulse/shared-types';

import {
  isRoute,
  isSectionAvailable,
  NAV_ITEMS,
  navItemForDigit,
  resolveNavigation,
  sectionOf,
  SETTINGS_TABS,
  settingsRoute,
  settingsTabOf,
  settingsTabs,
  visibleRoute,
} from '../../../apps/desktop/src/lib/routes';

/** Every `Route` in shared-types (the `app://navigate` contract). */
const ALL_ROUTES: readonly Route[] = [
  'home',
  'tasks',
  'notes',
  'projects',
  'time',
  'settings',
  'settings/general',
  'settings/appearance',
  'settings/tracking',
  'settings/applications',
  'settings/export',
  'settings/profile',
];

describe('NAV_ITEMS', () => {
  it('is Home, Tasks, Notes, Projects, Activities on Ctrl+1…5 and Settings on Ctrl+7 (architecture §12)', () => {
    expect(NAV_ITEMS.map((item) => [item.section, item.digit])).toEqual([
      ['home', 1],
      ['tasks', 2],
      ['notes', 3],
      ['projects', 4],
      ['time', 5],
      ['settings', 7],
    ]);
  });

  it('in-app pages are Home, Activities and Settings; Tasks, Notes and Projects open the team workspace', () => {
    expect(NAV_ITEMS.filter((item) => item.available).map((item) => item.section)).toEqual(['home', 'time', 'settings']);
    expect(NAV_ITEMS.filter((item) => item.workspace).map((item) => [item.section, item.workspace])).toEqual([
      ['tasks', 'tasks'],
      ['notes', 'notes'],
      ['projects', 'projects'],
    ]);
  });
});

describe('Desktop sidebar', () => {
  it('keeps Ctrl+5 and the existing history route for Activities', () => {
    expect(navItemForDigit(5)).toMatchObject({ label: 'Activities', section: 'time', available: true });
    expect(resolveNavigation('home', 'time')).toBe('time');
  });
});

describe('isRoute', () => {
  it.each(ALL_ROUTES)('accepts %s', (route) => {
    expect(isRoute(route)).toBe(true);
  });

  it.each([['settings/unknown'], ['team'], ['settings/workspace'], ['settings/sync'], ['settings/about'], ['settings/privacy'], ['Home'], [''], ['/home'], ['settings/'], [null], [undefined], [7], [{ route: 'home' }]])(
    'rejects %o (untrusted navigate payloads)',
    (value) => {
      expect(isRoute(value)).toBe(false);
    },
  );
});

describe('sectionOf / settingsTabOf / settingsRoute', () => {
  it('takes the section from the first path segment', () => {
    expect(sectionOf('home')).toBe('home');
    expect(sectionOf('time')).toBe('time');
    expect(sectionOf('settings')).toBe('settings');
    expect(sectionOf('settings/export')).toBe('settings');
  });

  it('opens General for bare settings and null outside settings', () => {
    expect(settingsTabOf('settings')).toBe('general');
    expect(settingsTabOf('settings/profile')).toBe('profile');
    expect(settingsTabOf('settings/applications')).toBe('applications');
    expect(settingsTabOf('home')).toBeNull();
    expect(settingsTabOf('time')).toBeNull();
  });

  it('builds a valid route for every settings tab, and round-trips it', () => {
    for (const { tab } of SETTINGS_TABS) {
      const route = settingsRoute(tab);
      expect(isRoute(route)).toBe(true);
      expect(settingsTabOf(route)).toBe(tab);
    }
  });
});

describe('isSectionAvailable', () => {
  it.each([
    ['home', true],
    ['tasks', false],
    ['notes', false],
    ['projects', false],
    ['time', true],
    ['settings', true],
  ] as const)('%s → %s', (section, available) => {
    expect(isSectionAvailable(section)).toBe(available);
  });
});

describe('resolveNavigation', () => {
  it('goes to available sections', () => {
    expect(resolveNavigation('home', 'time')).toBe('time');
    expect(resolveNavigation('time', 'home')).toBe('home');
    expect(resolveNavigation('home', 'settings/export')).toBe('settings/export');
  });

  it('opens the General tab for bare settings', () => {
    expect(resolveNavigation('home', 'settings')).toBe('settings/general');
  });

  it.each(['tasks', 'notes', 'projects'] as const)('keeps the current route for %s (a team-workspace page)', (requested) => {
    expect(resolveNavigation('time', requested)).toBe('time');
    expect(resolveNavigation('settings/profile', requested)).toBe('settings/profile');
  });

  it('allows the profile tab', () => {
    expect(resolveNavigation('home', 'settings/profile')).toBe('settings/profile');
  });

  it.each(['team', 'nowhere'])('stays where it is for a page that doesn’t exist (%s)', (requested) => {
    expect(resolveNavigation('time', requested as Route)).toBe('time');
  });

  it('never resolves to an unavailable section, from any route', () => {
    for (const current of ALL_ROUTES.filter((route) => isSectionAvailable(sectionOf(route)))) {
      for (const requested of ALL_ROUTES) {
        expect(isSectionAvailable(sectionOf(resolveNavigation(current, requested)))).toBe(true);
      }
    }
  });
});

describe('without an account', () => {
  const device = ['general', 'appearance', 'tracking', 'applications', 'export'];

  it('Settings has no Profile; it offers to sign in once that is known', () => {
    for (const state of ['signedIn', 'sessionExpired'] as const) expect(settingsTabs(state)).toEqual(SETTINGS_TABS);
    for (const state of ['signedOut', 'notConfigured'] as const) {
      expect(settingsTabs(state).map(({ tab }) => tab)).toEqual([...device, 'profile']);
      expect(settingsTabs(state).at(-1)?.label).toBe('Sign in');
    }
    expect(settingsTabs(undefined).map(({ tab }) => tab)).toEqual(device);
  });

  it('the profile’s page is where you sign in, and isn’t shown before that is known', () => {
    expect(visibleRoute('settings/profile', 'signedOut')).toBe('settings/profile');
    expect(visibleRoute('settings/profile', undefined)).toBe('settings/general');
  });

  it('always shows a page Settings lists, and changes no other', () => {
    for (const state of ['signedIn', 'sessionExpired', 'signedOut', 'notConfigured', undefined] as const) {
      for (const route of ALL_ROUTES) {
        const shown = visibleRoute(route, state);
        const tab = settingsTabOf(shown);
        if (tab) expect(settingsTabs(state).map((item) => item.tab)).toContain(tab);
        if (route !== 'settings/profile') expect(shown).toBe(route);
      }
    }
  });
});

describe('navItemForDigit', () => {
  it('finds the item for 1…5 and 7', () => {
    for (const digit of [1, 2, 3, 4, 5, 7]) {
      expect(navItemForDigit(digit)?.digit).toBe(digit);
    }
  });

  it('returns undefined for other digits', () => {
    for (const digit of [0, 6, 8, 9]) expect(navItemForDigit(digit), String(digit)).toBeUndefined();
  });
});
