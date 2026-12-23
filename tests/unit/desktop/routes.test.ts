import { describe, expect, it } from 'vitest';
import type { Route } from '@studio-pulse/shared-types';

import {
  isRoute,
  isSectionAvailable,
  NAV_ITEMS,
  navItemForDigit,
  resolveNavigation,
  sectionOf,
  sidebarSection,
  SETTINGS_TABS,
  settingsRoute,
  settingsTabOf,
} from '../../../apps/desktop/src/lib/routes';

/** Every `Route` in shared-types (the `app://navigate` contract). */
const ALL_ROUTES: readonly Route[] = [
  'home',
  'tasks',
  'notes',
  'projects',
  'time',
  'team',
  'settings',
  'settings/general',
  'settings/appearance',
  'settings/tracking',
  'settings/applications',
  'settings/export',
  'settings/workspace',
  'settings/profile',
];

describe('NAV_ITEMS', () => {
  it('is Home, Tasks, Notes, Projects, Activities, Team, Settings on Ctrl+1…7 (architecture §12)', () => {
    expect(NAV_ITEMS.map((item) => [item.section, item.digit])).toEqual([
      ['home', 1],
      ['tasks', 2],
      ['notes', 3],
      ['projects', 4],
      ['time', 5],
      ['team', 6],
      ['settings', 7],
    ]);
  });

  it('in-app pages are Home, Activities, Team and Settings; Tasks, Notes and Projects open the team workspace', () => {
    expect(NAV_ITEMS.filter((item) => item.available).map((item) => item.section)).toEqual(['home', 'time', 'team', 'settings']);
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

  it('selects Team on the membership page and the settings icon for other settings', () => {
    expect(sidebarSection(resolveNavigation('home', 'team'))).toBe('team');
    expect(sidebarSection('settings/profile')).toBe('settings');
    expect(sidebarSection('time')).toBe('time');
  });
});

describe('isRoute', () => {
  it.each(ALL_ROUTES)('accepts %s', (route) => {
    expect(isRoute(route)).toBe(true);
  });

  it.each([['settings/unknown'], ['settings/sync'], ['settings/about'], ['settings/privacy'], ['Home'], [''], ['/home'], ['settings/'], [null], [undefined], [7], [{ route: 'home' }]])(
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
    ['team', true],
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

  it('opens the membership page for Team, which has the same name as a tab of Settings', () => {
    expect(resolveNavigation('home', 'team')).toBe('settings/workspace');
    expect(SETTINGS_TABS.find(({ tab }) => tab === 'workspace')?.label).toBe(navItemForDigit(6)?.label);
  });

  it('allows the workspace and profile settings tabs', () => {
    expect(resolveNavigation('home', 'settings/workspace')).toBe('settings/workspace');
    expect(resolveNavigation('home', 'settings/profile')).toBe('settings/profile');
  });

  it('never resolves to an unavailable section, from any route', () => {
    for (const current of ALL_ROUTES.filter((route) => isSectionAvailable(sectionOf(route)))) {
      for (const requested of ALL_ROUTES) {
        expect(isSectionAvailable(sectionOf(resolveNavigation(current, requested)))).toBe(true);
      }
    }
  });
});

describe('navItemForDigit', () => {
  it('finds the item for 1…7', () => {
    for (let digit = 1; digit <= 7; digit += 1) {
      expect(navItemForDigit(digit)?.digit).toBe(digit);
    }
  });

  it('returns undefined for other digits', () => {
    expect(navItemForDigit(0)).toBeUndefined();
    expect(navItemForDigit(8)).toBeUndefined();
    expect(navItemForDigit(9)).toBeUndefined();
  });
});
