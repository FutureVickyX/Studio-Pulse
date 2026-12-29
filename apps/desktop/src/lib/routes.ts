/**
 * Workspace routing (no router library): a `Route` string from shared-types is the whole state.
 * Pure helpers, unit-tested in tests/unit/desktop.
 */

import type { AccountStatus, Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { hasAccount } from './account';

export type Section = 'home' | 'tasks' | 'notes' | 'projects' | 'time' | 'settings';

export type SettingsTab =
  | 'general' | 'appearance' | 'tracking' | 'applications' | 'export' | 'profile';

export interface NavItem {
  section: Section;
  label: string;
  /** One of the app's own pages. False for those of the team workspace (see `workspace`). */
  available: boolean;
  /** Ctrl+<digit> shortcut. */
  digit: number;
  /** A page of the team workspace (apps/web), shown in the main window. Needs an account. */
  workspace?: WorkspaceSection;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { section: 'home', label: 'Home', available: true, digit: 1 },
  { section: 'tasks', label: 'Tasks', available: false, digit: 2, workspace: 'tasks' },
  { section: 'notes', label: 'Notes', available: false, digit: 3, workspace: 'notes' },
  { section: 'projects', label: 'Projects', available: false, digit: 4, workspace: 'projects' },
  { section: 'time', label: 'Activities', available: true, digit: 5 },
  { section: 'settings', label: 'Settings', available: true, digit: 7 },
];

interface SettingsTabItem { tab: SettingsTab; label: string }

/** With an account. See `settingsTabs`. */
export const SETTINGS_TABS: readonly SettingsTabItem[] = [
  { tab: 'general', label: 'General' },
  { tab: 'appearance', label: 'Appearance' },
  { tab: 'tracking', label: 'Tracking' },
  { tab: 'applications', label: 'Applications' },
  { tab: 'export', label: 'Export' },
  // Account, workspace choice and joining. Also opened by Account in the profile menu.
  { tab: 'profile', label: 'Profile' },
];

/**
 * The tabs of Settings. Profile exists only with an account; without one, its page is where you sign
 * in. While the account isn't known, it is neither.
 */
export function settingsTabs(state: AccountStatus['state'] | undefined): readonly SettingsTabItem[] {
  if (hasAccount(state)) return SETTINGS_TABS;
  const device = SETTINGS_TABS.filter(({ tab }) => tab !== 'profile');
  return state ? [...device, { tab: 'profile', label: 'Sign in' }] : device;
}

/** The page to show for a route: General for the profile's until it is known what that page is. */
export function visibleRoute(route: Route, state: AccountStatus['state'] | undefined): Route {
  return route === 'settings/profile' && !state ? 'settings/general' : route;
}

const ALL_ROUTES: ReadonlySet<string> = new Set<Route>([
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
]);

/** Validate an untrusted value (e.g. an `app://navigate` payload). */
export function isRoute(value: unknown): value is Route {
  return typeof value === 'string' && ALL_ROUTES.has(value);
}

export function sectionOf(route: Route): Section {
  const head = route.split('/')[0];
  return (head ?? 'home') as Section;
}

export function settingsTabOf(route: Route): SettingsTab | null {
  if (!route.startsWith('settings')) return null;
  const tab = route.split('/')[1];
  return (tab as SettingsTab | undefined) ?? 'general';
}

export function settingsRoute(tab: SettingsTab): Route {
  return `settings/${tab}`;
}

export function isSectionAvailable(section: Section): boolean {
  return NAV_ITEMS.some((item) => item.section === section && item.available);
}

/**
 * Resolve a navigation request against the current route. Sections that live in the team
 * workspace are not in-app pages (the current route is kept); bare `settings` opens the General tab.
 */
export function resolveNavigation(current: Route, requested: Route): Route {
  const section = sectionOf(requested);
  if (!isSectionAvailable(section)) return current;
  if (requested === 'settings') return 'settings/general';
  return requested;
}

export function navItemForDigit(digit: number): NavItem | undefined {
  return NAV_ITEMS.find((item) => item.digit === digit);
}
