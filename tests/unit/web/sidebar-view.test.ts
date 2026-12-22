/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSidebarShortcut, navItemOpen, parseSidebarPrefs } from '@studio-pulse/ui';
import type { SidebarControls } from '@studio-pulse/ui';

import { AccountDialog } from '../../../apps/web/src/app/AccountDialog';
import { activeProjects, pinnedNotes, profileItems, Sidebar } from '../../../apps/web/src/app/Sidebar';
import { WorkspaceContext, keys } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import type { SavedView } from '../../../apps/web/src/lib/analytics';
import type { Note, Project, Task } from '../../../apps/web/src/lib/model';
import type { Route } from '../../../apps/web/src/lib/router';
import { clearQueries, seedQueryData } from '../../../apps/web/src/lib/store';

const noop = () => {};
const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T09:00:00Z`;

const project = (id: string, day: number, status: Project['status'] = 'active') =>
  ({ id, name: `Project ${id}`, status, created_at: at(1), updated_at: at(day) }) as Project;
const note = (id: string, day: number, over: Partial<Note> = {}) =>
  ({ id, title: `Note ${id}`, body: '', visibility: 'workspace', pinned: true, archived_at: null, created_at: at(1), updated_at: at(day), ...over }) as Note;
const task = (id: string, assignee: string) => ({ id, title: id, status: 'todo', assignee_id: assignee }) as Task;
const report = (id: string) => ({ id, name: `Report ${id}`, view: 'mine' }) as SavedView;

const WORKSPACES = [
  { id: 'ws', name: 'Northwind', role: 'admin' }, { id: 'w2', name: 'Fable House', role: 'member' },
];

function context(route: Route, workspaces = WORKSPACES): WorkspaceContextValue {
  return {
    client: {}, members: [], workspace: workspaces[0], workspaces,
    user: { id: 'u1', email: 'ana@northwind.example', displayName: 'Ana Member' },
    nav: { location: { route, taskId: null }, navigate: noop, openTask: noop },
    memberName: String, selectWorkspace: noop, reloadWorkspaces: noop, signOut: noop,
  } as unknown as WorkspaceContextValue;
}

interface Options {
  controls?: Partial<SidebarControls>;
  reports?: SavedView[];
  unread?: number;
  workspaces?: typeof WORKSPACES;
}

function render(route: Route, { controls, reports = [], unread = 0, workspaces }: Options = {}): string {
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value: context(route, workspaces) },
    createElement(Sidebar, {
      controls: { collapsed: false, open: {}, toggle: noop, setOpen: noop, ...controls },
      connection: 'Live', unread, reports, openReport: noop,
    })));
}

/** The text a control is named by: hidden words count, decorative ones don't. */
const text = (html: string) => html.replace(/<(\w+)[^>]*aria-hidden="true"[^>]*>[^<]*<\/\1>/g, '').replace(/<[^>]+>/g, '');
const entries = (html: string) =>
  [...html.matchAll(/<(a|button)[^>]*class="web-nav__item".*?<\/\1>/gs)].map(([item]) => text(item));

/** Each group's label, then its links and buttons in order. */
const groups = (html: string) => [...html.matchAll(/<nav [^>]*>(.*?)<\/nav>/gs)].map(([, nav = '']) =>
  [text(/<h2.*?<\/h2>/s.exec(nav)?.[0] ?? ''), ...entries(nav)]);
const current = (html: string) =>
  [...html.matchAll(/<(a|button)[^>]*aria-current="page".*?<\/\1>/gs)].map(([item]) => text(item));

const MAIN = ['Workspace', 'Overview', 'Projects', 'Tasks', 'Notes', 'Time', 'Analytics', 'Automation'];

function seed() {
  seedQueryData(keys.projects('ws'), [project('a', 3), project('b', 5), project('c', 9, 'archived')]);
  seedQueryData(keys.tasks('ws'), [task('t1', 'u1'), task('t2', 'u2')]);
  seedQueryData(keys.notes('ws'), [note('n1', 3, { visibility: 'private' }), note('n2', 5), note('n3', 9, { pinned: false })]);
}

afterEach(clearQueries);

describe('Web sidebar', () => {
  it('lists the pages alone while there is nothing to put under them', () => {
    const html = render({ name: 'overview' });
    expect(groups(html)).toEqual([MAIN]);
    expect(html.match(/role="separator"/g)).toHaveLength(1);
    expect(html).not.toMatch(/aria-label="(Pinned notes|Saved reports)"/);
  });

  it('puts task lists, pinned notes and saved reports under their pages, and active projects after', () => {
    seed();
    const html = render({ name: 'overview' }, {
      controls: { open: { tasks: true, notes: true, analytics: true } }, unread: 3,
      reports: ['1', '2', '3', '4'].map(report),
    });
    expect(groups(html)).toEqual([
      [
        'Workspace', 'Overview', 'Projects, 2 active projects',
        'Tasks, 1 open task assigned to you', 'My tasks', 'All tasks',
        'Notes', 'Note n2', 'Note n1, private', 'Time',
        'Analytics', 'Report 4', 'Report 3', 'Report 2', 'Manage saved reports',
        'Automation',
      ],
      ['Active projects', 'Project b', 'Project a', 'All projects'],
    ]);
    expect(html.match(/role="separator"/g)).toHaveLength(2);
  });

  it.each<[string, Route, string]>([
    ['a page', { name: 'time' }, 'Time'],
    ['a page with closed sub-items', { name: 'analytics' }, 'Analytics'],
    ['a task list', { name: 'tasks', view: 'all' }, 'All tasks'],
    ['a pinned note', { name: 'notes', id: 'n1' }, 'Note n1, private'],
    ['any other note', { name: 'notes', id: 'n3' }, 'Notes'],
    ['a listed project', { name: 'project', id: 'a' }, 'Project a'],
    ['any other project', { name: 'project', id: 'c' }, 'Projects, 2 active projects'],
    ['all projects', { name: 'projects' }, 'Projects, 2 active projects'],
  ])('marks exactly one current page on %s', (_name, route, name) => {
    seed();
    expect(current(render(route))).toEqual([name]);
  });

  it('collapsed, keeps every name and marks the page a hidden entry belongs to', () => {
    seed();
    const html = render({ name: 'project', id: 'a' }, { controls: { collapsed: true, open: { tasks: true } }, unread: 1 });
    expect(groups(html)).toEqual([[
      'Workspace', 'Overview', 'Projects, 2 active projects', 'Tasks, 1 open task assigned to you', 'Notes', 'Time',
      'Analytics', 'Automation',
    ]]);
    expect(current(html)).toEqual(['Projects, 2 active projects']);
    for (const name of [
      'Expand sidebar', 'Switch workspace: Northwind', 'Search workspace', 'Quick create',
      'Loading active time. Open Time', 'Workspace updates: Live',
      'Account: Ana Member. ana@northwind.example. 1 unread notification',
    ]) expect(html).toContain(`aria-label="${name}"`);
    expect(current(render({ name: 'tasks', view: 'all' }, { controls: { collapsed: true } })))
      .toEqual(['Tasks, 1 open task assigned to you']);
  });

  it('names the product, then the workspace, and offers to switch only between several', () => {
    const card = (html: string) => text(/<(button|div)[^>]*class="web-side-card".*?<\/\1>/s.exec(html)?.[0] ?? '');
    const several = render({ name: 'time' });
    expect(card(several)).toBe('Studio PulseNorthwind');
    expect(several).toMatch(/aria-haspopup="menu"[^>]*aria-label="Studio Pulse, Northwind. Switch workspace" title="Northwind · Admin"/);
    const one = WORKSPACES.slice(0, 1);
    expect(card(render({ name: 'time' }, { workspaces: one }))).toBe('Studio PulseNorthwind');
    for (const collapsed of [false, true]) {
      expect(render({ name: 'time' }, { workspaces: one, controls: { collapsed } })).not.toContain('Switch workspace');
    }
  });

  it('lists five entries at most, the last changed first', () => {
    const days = [2, 7, 4, 9, 3, 8];
    expect(activeProjects(days.map((day) => project(String(day), day))).map((p) => p.id)).toEqual(['9', '8', '7', '4', '3']);
    expect(pinnedNotes([...days.map((day) => note(String(day), day)), note('x', 20, { archived_at: at(21) })]).map((n) => n.id))
      .toEqual(['9', '8', '7', '4', '3']);
  });
});

describe('Web profile menu', () => {
  it('has exactly Notifications, Account and Log out', () => {
    const go = { onNotifications: vi.fn(), onAccount: vi.fn(), onLogOut: vi.fn() };
    const items = profileItems({ unread: 3, current: false, ...go });
    expect(items.map(({ label, hint }) => [label, hint])).toEqual([['Notifications', '3 unread'], ['Account', undefined], ['Log out', undefined]]);
    expect(items.map((item) => item.separated)).toEqual([undefined, undefined, true]);
    for (const item of items) item.onSelect();
    for (const call of Object.values(go)) expect(call).toHaveBeenCalledOnce();
    expect(profileItems({ unread: 0, current: false, ...go })[0]?.hint).toBeUndefined();
  });

  it('counts unread notifications on the profile, with a dot on the avatar when collapsed', () => {
    const profile = (unread: number, collapsed = false) =>
      /<button[^>]*aria-label="Account: .*?<\/button>/s.exec(render({ name: 'time' }, { unread, controls: { collapsed } }))?.[0] ?? '';
    expect(profile(3)).toContain('ana@northwind.example. 3 unread notifications"');
    expect(profile(3)).toMatch(/class="web-side-unread"[^>]*>3</);
    expect(profile(120)).toMatch(/class="web-side-unread"[^>]*>99\+</);
    expect(profile(3, true)).toContain('class="web-side-avatar__dot" data-unread="true"');
    for (const quiet of [profile(0), profile(0, true)]) expect(quiet).not.toMatch(/unread|avatar__dot/);
  });

  it('marks its own item on the notifications page, where nothing in the navigation is current', () => {
    const html = render({ name: 'notifications' });
    expect(current(html)).toEqual([]);
    expect(html).toMatch(/class="web-side-card"[^>]*data-current="true"[^>]*aria-label="Account: /);
    const go = { unread: 0, onNotifications: noop, onAccount: noop, onLogOut: noop };
    expect(profileItems({ ...go, current: true }).map((item) => item.current)).toEqual([true, undefined, undefined]);
  });

  it('Account shows who is signed in and every workspace', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value: context({ name: 'time' }) },
      createElement(AccountDialog, { onClose: noop })));
    expect([...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, name, value = '']) => [name, text(value)])).toEqual([
      ['Name', 'Ana Member'], ['Email', 'ana@northwind.example'], ['Workspace', 'Northwind'], ['Your role', 'Admin'],
      ['Other workspaces', 'Fable House · Member'],
    ]);
  });
});

describe('What a sidebar remembers', () => {
  it('reads back what it stored', () => {
    const prefs = { collapsed: true, open: { tasks: true, notes: false } };
    expect(parseSidebarPrefs(JSON.stringify(prefs))).toEqual(prefs);
  });

  it.each([null, '', '{', 'null', '7', '"text"', '[]', '{"collapsed":"yes","open":4}', '{"open":{"tasks":"true","notes":null}}'])(
    'starts expanded with nothing chosen for %s', (stored) => {
      expect(parseSidebarPrefs(stored)).toEqual({ collapsed: false, open: {} });
    });

  it('opens an item for its current page, and elsewhere as last chosen', () => {
    expect(navItemOpen(undefined, null, null)).toBe(false);
    expect(navItemOpen(true, null, null)).toBe(true);
    expect(navItemOpen(false, 'tasks/all', null)).toBe(true);
    // Closed by hand on this page; another page under the item opens it again.
    expect(navItemOpen(false, 'tasks/all', 'tasks/all')).toBe(false);
    expect(navItemOpen(false, 'tasks/mine', 'tasks/all')).toBe(true);
  });

  it('toggles on Ctrl+B or Command+B only', () => {
    const press = (over: Partial<KeyboardEvent>) => isSidebarShortcut({
      key: 'b', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false, ...over,
    });
    expect([press({ ctrlKey: true }), press({ metaKey: true }), press({ ctrlKey: true, key: 'B' })]).toEqual([true, true, true]);
    expect([
      press({}), press({ ctrlKey: true, metaKey: true }), press({ ctrlKey: true, shiftKey: true }),
      press({ ctrlKey: true, altKey: true }), press({ ctrlKey: true, repeat: true }), press({ ctrlKey: true, key: 'k' }),
    ]).toEqual(Array(6).fill(false));
  });
});
