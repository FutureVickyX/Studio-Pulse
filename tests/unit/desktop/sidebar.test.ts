/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Route } from '@studio-pulse/shared-types';
import { ActivityGrid } from '@studio-pulse/ui';
import type { SidebarControls } from '@studio-pulse/ui';
import { profileItems, Sidebar } from '../../../apps/desktop/src/app/Sidebar';
import { SignOutButton, SignOutDialog } from '../../../apps/desktop/src/views/settings/accountForms';
import { ProfileSettings } from '../../../apps/desktop/src/views/settings/ProfileSettings';
import { WorkspaceSettings } from '../../../apps/desktop/src/views/settings/WorkspaceSettings';

const state = vi.hoisted(() => ({ linked: true, signedIn: true, offline: false, tracking: false, own: false, rejected: 0 }));
vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useAppInfo: () => ({ data: { workspaceUrl: state.linked ? 'https://studio.example' : null, version: '1.2.3' } }),
  useNow: () => 0,
  useTrackerStatus: () => ({ data: state.tracking
    ? { state: 'tracking', current: { applicationName: 'Figma', startedAt: '1970-01-01T00:00:00Z' }, pausedUntil: null }
    : state.own
      ? { state: 'untracked', current: null, pausedUntil: null, ownWindowInFront: true, lastTracked: {
          applicationId: 'figma', applicationName: 'Figma',
          startedAt: '2026-10-13T09:00:00.000Z', endedAt: '2026-10-13T09:14:02.000Z',
        } }
      : { state: 'paused', current: null, pausedUntil: null } }),
  useTrackerActions: () => ({ pending: false }),
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => ({ data: state.signedIn
    ? {
        state: 'signedIn', userId: 'a', displayName: 'Sam Park', email: 'sam@studio.example', syncWorkspaceId: 'b',
        workspaces: [{ id: 'b', name: 'Northwind', role: 'admin', timeEntryVisibility: 'private' }],
      }
    : { state: 'signedOut', userId: null, email: null, displayName: null, syncWorkspaceId: null, workspaces: [] } }),
  useSyncStatus: () => ({ data: {
    workspaceId: 'b', phase: state.offline ? 'waitingForNetwork' : 'idle',
    pendingCount: 0, rejectedCount: state.rejected, lastSuccessAt: null,
  } }),
  useCommandAction: () => ({ pending: false, error: null }),
  useFreshMemberships: () => false,
}));
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => ({ timeZone: 'UTC', summary: null }),
}));

const noop = () => {};

function render(route: Route, controls: Partial<SidebarControls> = {}, linkError: string | null = null, searchOpen = false) {
  return renderToStaticMarkup(createElement(Sidebar, {
    controls: { collapsed: false, sliding: false, open: {}, toggle: noop, setOpen: noop, ...controls },
    route, onNavigate: noop, onOpenWorkspace: noop, onSearch: noop, searchOpen,
    linkError, onShowShortcuts: noop, shortcutError: null,
  }));
}

/** The text a control is named by: hidden words count, decorative ones don't. */
const text = (html: string) => html.replace(/<(\w+)[^>]*aria-hidden="true"[^>]*>[^<]*<\/\1>/g, '').replace(/<[^>]+>/g, '');

/** Each group's label, then its links and buttons in order. */
function groups(html: string): string[][] {
  return [...html.matchAll(/<nav [^>]*>(.*?)<\/nav>/gs)].map(([, nav = '']) => [
    text(/<h2.*?<\/h2>/s.exec(nav)?.[0] ?? ''),
    ...[...nav.matchAll(/<button[^>]*class="web-nav__item".*?<\/button>/gs)].map(([item]) => text(item)),
  ]);
}

const current = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-current="page".*?<\/button>/gs)].map(([item]) => text(item));

const MAIN = ['Main', 'Home', 'Activities', 'Team', 'Settings'];
const TEAM = ['Team workspace', 'Overview', 'Projects', 'Tasks', 'Notes', 'Time', 'Analytics'];
const SETTINGS = ['General', 'Appearance', 'Tracking', 'Applications', 'Export', 'Profile'];

describe('Desktop sidebar', () => {
  beforeEach(() => {
    state.linked = state.signedIn = true;
    state.offline = state.tracking = state.own = false;
    state.rejected = 0;
  });

  it('lists its own pages first, without a visible heading, and the team workspace after them', () => {
    const html = render('time');
    expect(groups(html)).toEqual([MAIN, TEAM]);
    expect(html).toMatch(/<h2[^>]*class="web-group__label sp-visually-hidden">Main</);
    expect(html).toMatch(/<h2[^>]*class="web-group__label">Team workspace</);
    // One line after the heatmap, one between the two groups.
    expect(html.match(/role="separator"/g)).toHaveLength(2);
    expect(html).not.toMatch(/1\.2\.3|<kbd/);
  });

  it.each([true, false])('names only the product in the header (signed in: %s)', (signedIn) => {
    state.signedIn = signedIn;
    const [header = ''] = /<header.*?<\/header>/s.exec(render('home')) ?? [];
    expect(text(header)).toBe('Studio Pulse');
    expect(header).toContain('aria-label="Collapse sidebar"');
    expect(header).not.toContain('aria-haspopup');
  });

  it('finds the pages the sidebar leaves out, unless there is no workspace link', () => {
    const found = () => [...render('home', {}, null, true).matchAll(/<\/svg><span>([^<]*)<\/span><small>([^<]*)</g)].map(([, name, group]) => `${name} · ${group}`);
    const extra = ['Automation', 'Workspace settings', 'Password and security', 'Open workspace in browser'].map((name) => `${name} · Team workspace`);
    expect(found()).toEqual(expect.arrayContaining(['Activities · This device', 'Time · Team workspace', ...extra]));
    // The Team page is also a tab of Settings; it is one result.
    expect(found().filter((entry) => /^(Team|Workspace) · /.test(entry))).toEqual(['Team · This device']);
    state.linked = false;
    expect(found()).toContain('Activities · This device');
    expect(found().filter((entry) => entry.endsWith('Team workspace'))).toEqual([]);
  });

  it('opens the settings pages while one of them is shown', () => {
    const html = render('settings/export');
    expect(groups(html)[0]).toEqual([...MAIN, ...SETTINGS]);
    const [, controlled] = /aria-expanded="true" aria-controls="([^"]+)" aria-label="Settings pages"/.exec(html) ?? [];
    expect(controlled).toBeTruthy();
    expect(html).toContain(`id="${controlled}"`);
  });

  it('keeps them open elsewhere only if the user chose so', () => {
    expect(render('home')).toContain('aria-expanded="false" aria-label="Settings pages"');
    expect(groups(render('home', { open: { settings: true } }))[0]).toContain('Export');
  });

  it.each<[Route, string]>([
    ['home', 'Home'], ['time', 'Activities'], ['settings/workspace', 'Team'], ['settings/general', 'General'], ['settings/profile', 'Profile'],
  ])('marks exactly one current page on %s', (route, name) => {
    expect(current(render(route))).toEqual([name]);
    expect(current(render(route, { open: { settings: true } }))).toEqual([name]);
  });

  it('collapsed, keeps every name and marks the parent of a hidden page', () => {
    const html = render('settings/export', { collapsed: true });
    expect(html).toContain('data-collapsed="true"');
    expect(groups(html)).toEqual([MAIN, TEAM]);
    expect(current(html)).toEqual(['Settings']);
    expect(html).not.toContain('aria-label="Settings pages"');
    for (const name of [
      'Expand sidebar', 'Loading active time. Open Activities', 'Paused until you resume', 'Resume tracking',
      'Account: Sam Park. Northwind. Up to date',
    ]) expect(html).toContain(`aria-label="${name}"`);
  });

  it('collapsed, says what is being tracked and offers the pause options', () => {
    state.tracking = true;
    const html = render('home', { collapsed: true });
    expect(html).toContain('role="img" aria-label="Tracking: Figma"');
    expect(html).toMatch(/aria-haspopup="menu"[^>]*aria-label="Pause tracking"/);
  });

  it('names the last tracked app and its finished session while Studio Pulse itself is in front', () => {
    state.own = true;
    const footer = render('home').split('<footer')[1] ?? '';
    expect(text(footer)).toContain('Last trackedFigma · 0:14:02');
    // The session is over, so nothing here may count up.
    expect(footer).not.toContain('role="timer"');
    expect(render('home', { collapsed: true })).toContain('role="img" aria-label="Last tracked: Figma"');
  });

  it('keeps tracking and the profile in the footer: the workspace once synced, otherwise the sync status', () => {
    const footer = () => render('home').split('<footer')[1] ?? '';
    expect(text(footer())).toMatch(/Paused.*Resume.*Sam ParkNorthwind$/s);
    expect(footer()).toContain('title="Sam Park · Northwind · Up to date · Nothing is waiting to upload."');
    state.offline = true;
    expect(text(footer())).toMatch(/Sam ParkOffline$/);
    expect(footer()).toContain('aria-label="Account: Sam Park. Northwind. Offline"');
  });

  it('points out intervals the server rejected, also when collapsed', () => {
    state.rejected = 3;
    expect(render('home')).toContain('aria-label="Account: Sam Park. Northwind. 3 intervals not uploaded"');
    expect(render('home')).toContain('data-emphasis="attention"');
    expect(render('home', { collapsed: true })).toContain('class="web-side-avatar__dot"');
  });

  it('signed out, the profile is this device', () => {
    state.signedIn = false;
    expect(render('home')).toContain('aria-label="Account: This device. Local only"');
  });

  it('without a workspace link, disables the team pages and says why', () => {
    state.linked = false;
    const html = render('home');
    expect(html.match(/disabled=""/g)).toHaveLength(6);
    expect(html).toContain('Workspace links are unavailable in this build.');
    expect(render('home', { collapsed: true })).toContain('title="Overview isn’t available in this build"');
  });

  it.each([false, true])('announces a workspace that failed to open, where it cannot scroll away (collapsed: %s)', (collapsed) => {
    const [scrolling = '', footer = ''] = render('home', { collapsed }, 'No browser found.').split('<footer');
    const [alert = ''] = /<p[^>]*role="alert".*?<\/p>/s.exec(footer) ?? [];
    expect(text(alert)).toBe('No browser found.');
    expect(scrolling).not.toContain('role="alert"');
  });

  it('the heatmap always shows the last seven days, with nothing to choose', () => {
    const html = renderToStaticMarkup(createElement(ActivityGrid, {
      label: 'Active time', empty: 'No activity yet', timeZone: 'UTC', openTime: () => {},
      rows: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 60_000)),
      days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], formatDay: (day: string) => day,
      formatDuration: (ms: number) => `${ms / 60_000}m`,
    }));
    expect(html).toContain('Last 7 days');
    expect(html).toContain('168m active, Last 7 days, local time. Open Time');
    expect(html.match(/<i data-level="4" title="/g)).toHaveLength(7 * 24);
    expect(html).not.toMatch(/Today|Activity period|aria-haspopup/);
  });

  it('the shared heatmap names the correct destination even with empty history', () => {
    const grid = (destination?: 'Activities') => renderToStaticMarkup(createElement(ActivityGrid, {
      label: 'Active time', empty: 'No activity yet', destination, rows: [], days: [], timeZone: 'UTC',
      formatDay: String, formatDuration: String, openTime: () => {},
    }));
    expect(grid('Activities')).toContain('Open Activities');
    expect(grid('Activities')).toContain('This device');
    expect(grid()).toContain('Open Time');
    expect(grid()).not.toContain('This device');
  });
});

describe('Desktop profile menu', () => {
  const props = { linked: true, unlinked: false, onNavigate: noop, onOpenWorkspace: noop, onLogOut: noop };
  const summary = (...args: Parameters<typeof profileItems>) =>
    profileItems(...args).map(({ label, hint, disabled }) => [label, hint, disabled]);

  it('has exactly Notifications, Account and Log out', () => {
    expect(summary('signedIn', props)).toEqual([
      ['Notifications', undefined, false], ['Account', undefined, undefined], ['Log out', undefined, undefined],
    ]);
    expect(profileItems('signedIn', props).map((item) => item.separated)).toEqual([undefined, undefined, true]);
  });

  it('signed out, offers to sign in instead of logging out', () => {
    expect(summary('signedOut', props).map(([label, hint]) => [label, hint])).toEqual([['Notifications', undefined], ['Account', 'Sign in']]);
  });

  it('an expired session can sign in again or log out', () => {
    expect(summary('sessionExpired', props).map(([label, hint]) => [label, hint]))
      .toEqual([['Notifications', undefined], ['Account', 'Sign in'], ['Log out', undefined]]);
  });

  it('says why notifications are unavailable, once that is known', () => {
    expect(summary('signedIn', { ...props, linked: false })[0]).toEqual(['Notifications', undefined, true]);
    expect(summary('signedIn', { ...props, linked: false, unlinked: true })[0]).toEqual(['Notifications', 'Not in this build', true]);
  });

  it('opens the team notifications, the account page and the confirmation', () => {
    const go = { onNavigate: vi.fn(), onOpenWorkspace: vi.fn(), onLogOut: vi.fn() };
    for (const item of profileItems('signedIn', { ...props, ...go })) item.onSelect();
    expect(go.onOpenWorkspace.mock.calls).toEqual([['notifications']]);
    expect(go.onNavigate.mock.calls).toEqual([['settings/profile']]);
    expect(go.onLogOut).toHaveBeenCalledOnce();
  });

  it('uses one name for logging out', () => {
    const html = renderToStaticMarkup(createElement(SignOutButton)) + renderToStaticMarkup(createElement(SignOutDialog, { onClose: noop }));
    expect(html).toContain('Log out on this device?');
    expect(html.match(/<span>Log out<\/span>/g)).toHaveLength(2);
    expect(html).not.toMatch(/sign out|signed out/i);
  });
});

describe('Team page links', () => {
  const page = (linkError: string | null = null) =>
    renderToStaticMarkup(createElement(WorkspaceSettings, { onNavigate: noop, onOpenWorkspace: noop, linkError }));

  beforeEach(() => { state.linked = state.signedIn = true; });

  it.each([true, false])('lead to the browser, Automation and the workspace settings (signed in: %s)', (signedIn) => {
    state.signedIn = signedIn;
    expect(page()).toMatch(/Open workspace in browser<.*>Automation<.*>Workspace settings</s);
    expect(page()).not.toContain('role="alert"');
  });

  it('say beside them why one did not open', () => {
    expect(page('No browser found.')).toMatch(/Workspace settings<.*role="alert">No browser found\.</s);
  });

  it('are left out of a build without a workspace link', () => {
    state.linked = false;
    expect(page()).not.toMatch(/Open workspace in browser|Automation|Workspace settings/);
  });
});

describe('Settings › Profile link to the password', () => {
  const page = (linkError: string | null = null) =>
    renderToStaticMarkup(createElement(ProfileSettings, { onNavigate: noop, onOpenWorkspace: noop, linkError }));

  beforeEach(() => { state.linked = state.signedIn = true; });

  it('is beside the account, with the reason if it did not open', () => {
    expect(page()).toMatch(/Account<.*Password and security<.*Log out</s);
    expect(page()).not.toContain('role="alert"');
    expect(page('No browser found.')).toMatch(/sam@studio\.example<.*role="alert">No browser found\.<.*Show my time in</s);
  });

  it.each(['linked', 'signedIn'] as const)('is left out unless %s', (needed) => {
    state[needed] = false;
    expect(page()).not.toContain('Password and security');
  });
});
