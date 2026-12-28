/**
 * Hash routes (`#/projects/…`), so the static build works on any host without server rewrites.
 * `parseRoute` / `formatRoute` are pure (unit-tested); `useRoute` follows `hashchange`.
 * A task opens as a panel over any page: `?task=<id>`. A project's sections are a third segment
 * (`#/projects/<id>/milestones`); its overview has none, so older links still open it.
 * A client report's share link (anything under `#/r/`) is not a route: App renders it before any sign-in.
 */

import { useCallback, useEffect, useState } from 'react';

import { parseShareLink } from './projectModel';
import type { ShareLink } from './projectModel';

export type Section = 'overview' | 'projects' | 'tasks' | 'notes' | 'time' | 'analytics' | 'automation' | 'settings';

/** A project's sections, in the order of its tabs. */
export const PROJECT_TABS = ['overview', 'tasks', 'milestones', 'resources', 'deliverables', 'time', 'activity', 'reports'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export const PROJECT_TAB_LABEL: Readonly<Record<ProjectTab, string>> = {
  overview: 'Overview',
  tasks: 'Tasks',
  milestones: 'Milestones',
  resources: 'Resources',
  deliverables: 'Deliverables',
  time: 'Time and analytics',
  activity: 'Activity',
  reports: 'Client reports',
};

/** Settings pages, in the order of their tabs. */
export const SETTINGS_TABS = ['profile', 'workspace', 'integrations', 'appearance', 'export', 'security'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const SETTINGS_TAB_LABEL: Readonly<Record<SettingsTab, string>> = {
  profile: 'Profile',
  workspace: 'Workspace',
  integrations: 'Integrations',
  appearance: 'Appearance',
  export: 'Export',
  security: 'Security',
};

function isProjectTab(value: string | undefined): value is ProjectTab {
  return value !== undefined && (PROJECT_TABS as readonly string[]).includes(value);
}

export type Route =
  | { readonly name: 'overview' }
  | { readonly name: 'projects' }
  /** `tab` is absent for the overview. */
  | { readonly name: 'project'; readonly id: string; readonly tab?: Exclude<ProjectTab, 'overview'> }
  | { readonly name: 'tasks'; readonly view: 'mine' | 'all' }
  | { readonly name: 'notes'; readonly id: string | null }
  | { readonly name: 'time' }
  | { readonly name: 'analytics' }
  | { readonly name: 'automation' }
  | { readonly name: 'settings'; readonly tab: SettingsTab };

export interface Location {
  readonly route: Route;
  /** A task shown as a panel over the page. */
  readonly taskId: string | null;
  /** The notifications panel is open over the page. */
  readonly notifications: boolean;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sectionOf(route: Route): Section {
  switch (route.name) {
    case 'overview':
      return 'overview';
    case 'projects':
    case 'project':
      return 'projects';
    case 'tasks':
      return 'tasks';
    case 'notes':
      return 'notes';
    case 'time':
      return 'time';
    case 'analytics':
      return 'analytics';
    case 'automation': return 'automation';
    case 'settings': return 'settings';
  }
}

/**
 * A path segment, decoded. Malformed percent-encoding (`%E0%A4%A`) is kept as typed: it then
 * matches no id or tab, rather than throwing while the app starts (which would leave it blank).
 */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseLocation(hash: string): Location {
  const raw = hash.replace(/^#/, '');
  const [path = '', query = ''] = raw.split('?', 2);
  const parts = path.split('/').filter(Boolean).map(decodeSegment);
  const params = new URLSearchParams(query);
  const task = params.get('task');
  const taskId = task && ID.test(task) ? task.toLowerCase() : null;
  // Notifications was a page: its address, which the desktop app opens, shows the panel over the overview.
  const notifications = params.get('panel') === 'notifications' || parts[0] === 'notifications';
  return { route: parseParts(parts), taskId, notifications };
}

function parseParts(parts: string[]): Route {
  const [first, second, third] = parts;
  switch (first) {
    case undefined:
    case '':
      return { name: 'overview' };
    case 'projects': {
      if (!second || !ID.test(second)) return { name: 'projects' };
      const id = second.toLowerCase();
      return isProjectTab(third) && third !== 'overview' ? { name: 'project', id, tab: third } : { name: 'project', id };
    }
    case 'tasks':
      return { name: 'tasks', view: second === 'all' ? 'all' : 'mine' };
    case 'notes':
      return { name: 'notes', id: second && ID.test(second) ? second.toLowerCase() : null };
    case 'time':
      return { name: 'time' };
    case 'analytics':
      return { name: 'analytics' };
    case 'automation': return {name:'automation'};
    case 'settings':
      return { name: 'settings', tab: SETTINGS_TABS.find((tab) => tab === second) ?? 'profile' };
    default:
      return { name: 'overview' };
  }
}

export function formatRoute(route: Route): string {
  switch (route.name) {
    case 'overview':
      return '#/';
    case 'projects':
      return '#/projects';
    case 'project':
      return `#/projects/${encodeURIComponent(route.id)}${route.tab ? `/${route.tab}` : ''}`;
    case 'tasks':
      return route.view === 'all' ? '#/tasks/all' : '#/tasks';
    case 'notes':
      return route.id ? `#/notes/${encodeURIComponent(route.id)}` : '#/notes';
    case 'time':
      return '#/time';
    case 'analytics':
      return '#/analytics';
    case 'automation': return '#/automation';
    case 'settings': return `#/settings/${route.tab}`;
  }
}

/**
 * The page a route shows, ignoring which section of a project is open: switching a project's
 * tabs stays on the same page (the scroll position is kept, like opening the task panel). So does
 * switching between settings.
 */
export function pageKey(route: Route): string {
  if (route.name === 'project') return `#/projects/${route.id}`;
  return route.name === 'settings' ? '#/settings' : formatRoute(route);
}

export function formatLocation(location: Pick<Location, 'route' | 'taskId'> & Partial<Location>): string {
  const params = new URLSearchParams();
  if (location.notifications) params.set('panel', 'notifications');
  if (location.taskId) params.set('task', location.taskId);
  const query = params.toString();
  return formatRoute(location.route) + (query && `?${query}`);
}

/** An address to open elsewhere: another browser may have had another workspace open. */
export function linkToWorkspace(location: Parameters<typeof formatLocation>[0], workspaceId: string): string {
  const hash = formatLocation(location);
  return `${hash}${hash.includes('?') ? '&' : '?'}ws=${encodeURIComponent(workspaceId)}`;
}

/** The workspace such an address names. */
export function linkedWorkspace(hash: string): string | null {
  return new URLSearchParams(hash.split('?', 2)[1] ?? '').get('ws');
}

export interface Navigation {
  readonly location: Location;
  navigate: (route: Route) => void;
  openTask: (taskId: string | null) => void;
  /** Open or close the notifications panel. A task opened from it shows over it. */
  showNotifications: (open: boolean) => void;
}

export function useNavigation(): Navigation {
  const [location, setLocation] = useState<Location>(() => parseLocation(window.location.hash));

  useEffect(() => {
    const onChange = () => setLocation(parseLocation(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const go = useCallback((next: Location) => {
    const hash = formatLocation(next);
    if (window.location.hash !== hash) window.location.hash = hash;
    else setLocation(next);
  }, []);

  const navigate = useCallback((route: Route) => go({ route, taskId: null, notifications: false }), [go]);
  const openTask = useCallback(
    (taskId: string | null) => go({ ...parseLocation(window.location.hash), taskId }),
    [go],
  );
  const showNotifications = useCallback(
    (notifications: boolean) => go({ ...parseLocation(window.location.hash), notifications }),
    [go],
  );
  return { location, navigate, openTask, showNotifications };
}

/** The share link this tab shows (`#/r/…`, see `parseShareLink`), following hash changes; null otherwise. */
export function useShareLink(): ShareLink | null {
  const [link, setLink] = useState<ShareLink | null>(() => parseShareLink(window.location.hash));
  useEffect(() => {
    const onChange = () => setLink(parseShareLink(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return link;
}
