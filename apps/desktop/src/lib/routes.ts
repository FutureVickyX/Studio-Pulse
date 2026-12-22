/**
 * Workspace routing (no router library): a `Route` string from shared-types is the whole state.
 * Pure helpers, unit-tested in tests/unit/desktop.
 */

import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';

export type Section = 'home' | 'tasks' | 'notes' | 'projects' | 'time' | 'team' | 'settings';

export type SettingsTab =
  | 'general' | 'appearance' | 'tracking' | 'applications' | 'export' | 'workspace' | 'profile';

export interface NavItem {
  section: Section;
  label: string;
  /** An in-app page. False for sections that live in the team workspace (see `workspace`). */
  available: boolean;
  /** Ctrl+<digit> shortcut. */
  digit: number;
  /** Opens this page of the team workspace (apps/web) in the separate workspace window. */
  workspace?: WorkspaceSection;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { section: 'home', label: 'Home', available: true, digit: 1 },
  { section: 'tasks', label: 'Tasks', available: false, digit: 2, workspace: 'tasks' },
  { section: 'notes', label: 'Notes', available: false, digit: 3, workspace: 'notes' },
  { section: 'projects', label: 'Projects', available: false, digit: 4, workspace: 'projects' },
  { section: 'time', label: 'Activities', available: true, digit: 5 },
  // Team members and invitations: the `settings/workspace` page.
  { section: 'team', label: 'Team', available: true, digit: 6 },
  { section: 'settings', label: 'Settings', available: true, digit: 7 },
];

export const SETTINGS_TABS: ReadonlyArray<{ tab: SettingsTab; label: string }> = [
  { tab: 'general', label: 'General' },
  { tab: 'appearance', label: 'Appearance' },
  { tab: 'tracking', label: 'Tracking' },
  { tab: 'applications', label: 'Applications' },
  { tab: 'export', label: 'Export' },
  // Also in the main navigation, under the same name.
  { tab: 'workspace', label: 'Team' },
  // Account, workspace choice and joining. Also opened by Account in the profile menu.
  { tab: 'profile', label: 'Profile' },
];

const ALL_ROUTES: ReadonlySet<string> = new Set<Route>([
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
]);

/** Validate an untrusted value (e.g. an `app://navigate` payload). */
export function isRoute(value: unknown): value is Route {
  return typeof value === 'string' && ALL_ROUTES.has(value);
}

export function sectionOf(route: Route): Section {
  const head = route.split('/')[0];
  return (head ?? 'home') as Section;
}

/** Team uses the existing membership page. Keep its primary item selected there. */
export function sidebarSection(route: Route): Section {
  return route === 'settings/workspace' ? 'team' : sectionOf(route);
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
 * workspace are not in-app pages (the current route is kept); `team` opens `settings/workspace`;
 * bare `settings` opens the General tab.
 */
export function resolveNavigation(current: Route, requested: Route): Route {
  const section = sectionOf(requested);
  if (!isSectionAvailable(section)) return current;
  if (requested === 'team') return 'settings/workspace';
  if (requested === 'settings') return 'settings/general';
  return requested;
}

export function navItemForDigit(digit: number): NavItem | undefined {
  return NAV_ITEMS.find((item) => item.digit === digit);
}
