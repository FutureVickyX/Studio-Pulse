/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountStatus, Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { ActivityGrid } from '@studio-pulse/ui';
import type { SidebarControls } from '@studio-pulse/ui';
import { profileItems, Sidebar } from '../../../apps/desktop/src/app/Sidebar';
import { SignOutButton, SignOutDialog } from '../../../apps/desktop/src/views/settings/accountForms';
import { ProfileSettings } from '../../../apps/desktop/src/views/settings/ProfileSettings';
import { SettingsView } from '../../../apps/desktop/src/views/settings/SettingsView';

const state = vi.hoisted(() => ({
  linked: true, account: 'signedIn' as AccountStatus['state'] | 'loading' | 'failed',
  offline: false, tracking: false, own: false, rejected: 0, chosen: true, unclaimed: 0, pending: 0,
}));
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
  useSettings: () => ({}),
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => {
    if (state.account === 'loading') return {};
    if (state.account === 'failed') return { error: { code: 'internal', message: 'No answer' } };
    return { data: state.account === 'signedIn' || state.account === 'sessionExpired'
      ? {
          state: state.account, userId: 'a', displayName: 'Sam Park', email: 'sam@studio.example', syncWorkspaceId: state.chosen ? 'b' : null,
          workspaces: [{ id: 'b', name: 'Northwind', role: 'admin', timeEntryVisibility: 'private' }],
        }
      : { state: state.account, userId: null, email: null, displayName: null, syncWorkspaceId: null, workspaces: [] } };
  },
  useSyncStatus: () => ({ data: {
    workspaceId: 'b', phase: state.offline ? 'waitingForNetwork' : 'idle',
    pendingCount: state.pending, unclaimedCount: state.unclaimed, rejectedCount: state.rejected, lastSuccessAt: null,
  } }),
  useCommandAction: () => ({ pending: false, error: null }),
  useFreshMemberships: () => false,
}));
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => ({ timeZone: 'UTC', summary: null }),
}));

const noop = () => {};

function render(route: Route, controls: Partial<SidebarControls> = {}, searchOpen = false, team: { page: WorkspaceSection | null } | null = null) {
  return renderToStaticMarkup(createElement(Sidebar, {
    controls: { collapsed: false, sliding: false, open: {}, toggle: noop, setOpen: noop, ...controls },
    route, onNavigate: noop, onSignIn: noop, onOpenWorkspace: noop, onSearch: noop, searchOpen,
    workspaceShown: team !== null, workspacePage: team?.page ?? null, onShowShortcuts: noop, shortcutError: null,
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

const MAIN = ['Main', 'Home', 'Activities', 'Settings'];
const TEAM = ['Team workspace', 'Overview', 'Projects', 'Tasks', 'Notes', 'Time', 'Analytics'];
/** Without an account the app is only this device: no team, no profile. */
const DEVICE_SETTINGS = ['General', 'Appearance', 'Tracking', 'Applications', 'Export'];
const SETTINGS = [...DEVICE_SETTINGS, 'Profile'];

/** Every result of the page search, as "name · group". */
const found = () => [...render('home', {}, true).matchAll(/<\/svg><span>([^<]*)<\/span><small>([^<]*)</g)]
  .map(([, name, group]) => `${name} · ${group}`);

describe('Desktop sidebar', () => {
  beforeEach(() => {
    state.linked = true;
    state.account = 'signedIn';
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

  it.each(['signedIn', 'signedOut'] as const)('names only the product in the header (%s)', (account) => {
    state.account = account;
    const [header = ''] = /<header.*?<\/header>/s.exec(render('home')) ?? [];
    expect(text(header)).toBe('Studio Pulse');
    expect(header).toContain('aria-label="Collapse sidebar"');
    expect(header).not.toContain('aria-haspopup');
  });

  it('finds every page, and the workspace’s only with a link to it', () => {
    expect(found()).toEqual([
      ...MAIN.slice(1).map((name) => `${name} · This device`),
      ...[...TEAM.slice(1), 'Notifications'].map((name) => `${name} · Team workspace`),
      ...SETTINGS.map((name) => `${name} · Settings`),
      'Keyboard shortcuts · Help',
    ]);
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
    ['home', 'Home'], ['time', 'Activities'], ['settings/general', 'General'], ['settings/profile', 'Profile'],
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

  describe.each(['signedOut', 'notConfigured', 'loading', 'failed'] as const)('without an account (%s)', (account) => {
    beforeEach(() => { state.account = account; });

    it('has no profile and no team', () => {
      for (const collapsed of [false, true]) {
        const html = render('home', { collapsed });
        expect(groups(html)).toEqual([MAIN]);
        expect(html).not.toMatch(/aria-label="Account|This device|Team|Workspace links/);
        // Only the line after the heatmap: there is no second group to set apart.
        expect(html.match(/role="separator"/g)).toHaveLength(1);
      }
    });

    it('finds neither in the page search', () => {
      expect(found()).toEqual(expect.arrayContaining(['Activities · This device', 'General · Settings']));
      expect(found().filter((entry) => /^(Team|Profile) ·|Team workspace$/.test(entry))).toEqual([]);
    });
  });

  it('signed out, asks to sign in where the profile will be, and in Settings', () => {
    state.account = 'signedOut';
    const footer = (controls = {}) => render('home', controls).split('<footer')[1] ?? '';
    expect(text(footer())).toMatch(/Paused.*Resume.*Sign in$/s);
    expect(text(footer({ collapsed: true }))).toMatch(/Sign in$/);
    expect(footer()).not.toContain('aria-haspopup="menu" aria-label="Account');
    expect(groups(render('settings/profile'))[0]).toEqual([...MAIN, ...DEVICE_SETTINGS, 'Sign in']);
    expect(current(render('settings/profile'))).toEqual(['Sign in']);
    expect(found()).toContain('Sign in · Settings');
  });

  it('offers no sign-in button before it knows, or when there is nothing to sign in to', () => {
    for (const account of ['loading', 'failed', 'notConfigured'] as const) {
      state.account = account;
      expect(render('home'), account).not.toContain('Sign in');
    }
  });

  it('can ask again when the account could not be read', () => {
    state.account = 'failed';
    expect(render('home')).toContain('Retry account status');
    state.account = 'loading';
    expect(render('home')).not.toContain('Retry account status');
  });

  it('keeps the profile and the team when the session expired: it is still that account', () => {
    state.account = 'sessionExpired';
    expect(groups(render('home'))).toEqual([MAIN, TEAM]);
    expect(render('home')).toContain('aria-label="Account: Sam Park. Sync paused — sign in"');
  });

  it('without a workspace link, disables the team pages and says why', () => {
    state.linked = false;
    const html = render('home');
    expect(html.match(/disabled=""/g)).toHaveLength(6);
    expect(html).toContain('The team workspace isn’t available in this build.');
    expect(render('home', { collapsed: true })).toContain('title="Overview isn’t available in this build"');
  });

  it.each([false, true])('marks the team page that is showing, and no page of the app (collapsed: %s)', (collapsed) => {
    expect(current(render('home', { collapsed }, false, { page: 'tasks' }))).toEqual(['Tasks']);
    // A page of the workspace that isn't listed, such as its settings.
    expect(current(render('home', { collapsed }, false, { page: null }))).toEqual([]);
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
    expect(summary(false, props)).toEqual([
      ['Notifications', undefined, false], ['Account', undefined, undefined], ['Log out', undefined, undefined],
    ]);
    expect(profileItems(false, props).map((item) => item.separated)).toEqual([undefined, undefined, true]);
  });

  it('an expired session can sign in again or log out', () => {
    expect(summary(true, props).map(([label, hint]) => [label, hint]))
      .toEqual([['Notifications', undefined], ['Account', 'Sign in'], ['Log out', undefined]]);
  });

  it('says why notifications are unavailable, once that is known', () => {
    expect(summary(false, { ...props, linked: false })[0]).toEqual(['Notifications', undefined, true]);
    expect(summary(false, { ...props, linked: false, unlinked: true })[0]).toEqual(['Notifications', 'Not in this build', true]);
  });

  it('opens the team notifications, the account page and the confirmation', () => {
    const go = { onNavigate: vi.fn(), onOpenWorkspace: vi.fn(), onLogOut: vi.fn() };
    for (const item of profileItems(false, { ...props, ...go })) item.onSelect();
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

describe('Settings tabs', () => {
  const tabs = () => [...renderToStaticMarkup(createElement(SettingsView, {
    tab: 'profile', onNavigate: noop,
  })).matchAll(/<button[^>]*role="tab".*?<\/button>/gs)].map(([tab]) => text(tab));

  it('have Profile only with an account; signed out, Sign in takes its place', () => {
    state.account = 'signedIn';
    expect(tabs()).toEqual(SETTINGS);
    state.account = 'signedOut';
    expect(tabs()).toEqual([...DEVICE_SETTINGS, 'Sign in']);
  });
});

describe('Settings › Profile', () => {
  const page = () => renderToStaticMarkup(createElement(ProfileSettings));

  beforeEach(() => {
    state.linked = state.chosen = true;
    state.account = 'signedIn';
    state.unclaimed = state.pending = 0;
  });

  it('has the account, the workspace and adding one, with nothing to decide about earlier history', () => {
    state.unclaimed = 1070;
    const html = page();
    expect(html).toMatch(/Account<.*sam@studio\.example<.*Show my time in<.*Add a workspace</s);
    expect(html).not.toMatch(/Password and security|earlier history|Keep local|Team page|1,070/i);
  });

  it('takes an invitation code from the number keys, with room for how it was written', () => {
    const [field = ''] = /<input[^>]*autoComplete="one-time-code"[^>]*>/i.exec(page()) ?? [];
    expect(field).toContain('inputMode="numeric"');
    expect(field).not.toMatch(/maxlength|type="number"/i);
  });

  it('without a chosen workspace, says that what was recorded uploads once there is one', () => {
    state.chosen = false;
    state.unclaimed = 1070;
    state.pending = 2;
    expect(page()).toContain('Nothing leaves this device until you choose a workspace. 1,072 intervals recorded on this device will upload once you choose a workspace.');
    state.unclaimed = state.pending = 0;
    expect(page()).not.toContain('recorded on this device');
  });

  it('signed out, says so before anyone signs in', () => {
    state.account = 'signedOut';
    state.unclaimed = 1;
    expect(page()).toContain('1 interval recorded on this device will upload once you sign in and a workspace is chosen.');
  });

  it.each(['signedOut', 'sessionExpired'] as const)('has no login form, only a button that opens the sign-in window (%s)', (account) => {
    state.account = account;
    const html = page();
    expect(html).not.toMatch(/<input|<form/);
    expect(html).toMatch(/<button[^>]*>(<[^>]+>)*Sign in</);
  });

  it('without an account to connect to, says it plainly', () => {
    state.account = 'notConfigured';
    expect(text(page())).toMatch(/Signing in isn’t available/);
    expect(page()).not.toMatch(/configur|server|<code/i);
  });
});
