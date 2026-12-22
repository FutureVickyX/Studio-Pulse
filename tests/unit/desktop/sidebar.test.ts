/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountStatus, Route } from '@studio-pulse/shared-types';
import { ActivityGrid } from '@studio-pulse/ui';
import type { SidebarControls } from '@studio-pulse/ui';
import { profileItems, Sidebar, switcherItems } from '../../../apps/desktop/src/app/Sidebar';
import { SignOutButton, SignOutDialog } from '../../../apps/desktop/src/views/settings/accountForms';

const state = vi.hoisted(() => ({ linked: true, signedIn: true, offline: false, tracking: false }));
vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useAppInfo: () => ({ data: { workspaceUrl: state.linked ? 'https://studio.example' : null, version: '1.2.3' } }),
  useNow: () => 0,
  useTrackerStatus: () => ({ data: state.tracking
    ? { state: 'tracking', current: { applicationName: 'Figma', startedAt: '1970-01-01T00:00:00Z' }, pausedUntil: null }
    : { state: 'paused', current: null, pausedUntil: null } }),
  useTrackerActions: () => ({ pending: false }),
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => ({ data: state.signedIn
    ? {
        state: 'signedIn', userId: 'a', displayName: 'Sam Park', email: 'sam@studio.example', syncWorkspaceId: 'b',
        workspaces: [{ id: 'b', name: 'Northwind', role: 'admin' }],
      }
    : { state: 'signedOut', userId: null, email: null, displayName: null, syncWorkspaceId: null, workspaces: [] } }),
  useSyncStatus: () => ({ data: {
    workspaceId: 'b', phase: state.offline ? 'waitingForNetwork' : 'idle',
    pendingCount: 0, rejectedCount: 0, lastSuccessAt: null,
  } }),
  useCommandAction: () => ({ pending: false, error: null }),
}));
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => ({ timeZone: 'UTC', summary: null }),
}));

const noop = () => {};

function render(route: Route, controls: Partial<SidebarControls> = {}, linkError: string | null = null) {
  return renderToStaticMarkup(createElement(Sidebar, {
    controls: { collapsed: false, open: {}, toggle: noop, setOpen: noop, ...controls },
    route, onNavigate: noop, onOpenWorkspace: noop, onSearch: noop, searchOpen: false,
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

const TEAM = ['Team workspace', 'Overview', 'Projects', 'Tasks', 'Notes', 'Time', 'Analytics', 'Notifications', 'Automation'];
const SETTINGS = ['General', 'Tracking', 'Applications', 'Privacy', 'Sync', 'About'];

describe('Desktop sidebar', () => {
  beforeEach(() => {
    state.linked = state.signedIn = true;
    state.offline = state.tracking = false;
  });

  it('lists this device first and the team workspace after it', () => {
    const html = render('time');
    expect(groups(html)).toEqual([['This device', 'Home', 'Activities', 'Team', 'Settings'], TEAM]);
    expect(html).not.toMatch(/1\.2\.3|<kbd/);
  });

  it('opens the settings pages while one of them is shown', () => {
    const html = render('settings/about');
    expect(groups(html)[0]).toEqual(['This device', 'Home', 'Activities', 'Team', 'Settings', ...SETTINGS]);
    const [, controlled] = /aria-expanded="true" aria-controls="([^"]+)" aria-label="Settings pages"/.exec(html) ?? [];
    expect(controlled).toBeTruthy();
    expect(html).toContain(`id="${controlled}"`);
  });

  it('keeps them open elsewhere only if the user chose so', () => {
    expect(render('home')).toContain('aria-expanded="false" aria-label="Settings pages"');
    expect(groups(render('home', { open: { settings: true } }))[0]).toContain('Privacy');
  });

  it.each<[Route, string]>([
    ['home', 'Home'], ['time', 'Activities'], ['settings/workspace', 'Team'], ['settings/general', 'General'], ['settings/sync', 'Sync'],
  ])('marks exactly one current page on %s', (route, name) => {
    expect(current(render(route))).toEqual([name]);
    expect(current(render(route, { open: { settings: true } }))).toEqual([name]);
  });

  it('collapsed, keeps every name and marks the parent of a hidden page', () => {
    const html = render('settings/about', { collapsed: true });
    expect(html).toContain('data-collapsed="true"');
    expect(groups(html)).toEqual([['This device', 'Home', 'Activities', 'Team', 'Settings'], TEAM]);
    expect(current(html)).toEqual(['Settings']);
    expect(html).not.toContain('aria-label="Settings pages"');
    for (const name of [
      'Expand sidebar', 'Loading active time. Open Activities', 'Paused until you resume', 'Resume tracking',
      'Sync workspace: Northwind, Admin', 'Account: Sam Park. Up to date',
    ]) expect(html).toContain(`aria-label="${name}"`);
  });

  it('collapsed, says what is being tracked and offers the pause options', () => {
    state.tracking = true;
    const html = render('home', { collapsed: true });
    expect(html).toContain('role="img" aria-label="Tracking: Figma"');
    expect(html).toMatch(/aria-haspopup="menu"[^>]*aria-label="Pause tracking"/);
  });

  it('shows the sync status in the footer, beside the tracking controls', () => {
    const footer = (html: string) => html.split('<footer')[1] ?? '';
    expect(footer(render('home'))).toMatch(/Paused.*Resume.*Sam Park.*Up to date/s);
    state.offline = true;
    expect(footer(render('home'))).toContain('<span>Offline</span>');
  });

  it('signed out, names the device and offers no workspace menu', () => {
    state.signedIn = false;
    const html = render('home');
    expect(html).toContain('<span class="web-side-name">Studio Pulse</span><span class="web-side-detail">This device</span>');
    expect(html).not.toContain('aria-label="Sync workspace');
    expect(html).toContain('aria-label="Account: This device. Local only"');
  });

  it('without a workspace link, disables the team pages and says why', () => {
    state.linked = false;
    const html = render('home');
    expect(html.match(/disabled=""/g)).toHaveLength(8);
    expect(html).toContain('Workspace links are unavailable in this build.');
    expect(render('home', { collapsed: true })).toContain('title="Overview isn’t available in this build"');
  });

  it.each([false, true])('announces a workspace that failed to open (collapsed: %s)', (collapsed) => {
    const [alert = ''] = /<p[^>]*role="alert".*?<\/p>/s.exec(render('home', { collapsed }, 'No browser found.')) ?? [];
    expect(text(alert)).toBe('No browser found.');
  });

  it('the shared heatmap names the correct destination even with empty history', () => {
    const grid = (destination?: 'Activities') => renderToStaticMarkup(createElement(ActivityGrid, {
      label: 'Active time', empty: 'No activity yet', destination, rows: [], days: [], timeZone: 'UTC',
      formatDay: String, formatDuration: String, openTime: () => {},
    }));
    expect(grid('Activities')).toContain('Open Activities');
    expect(grid()).toContain('Open Time');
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
    expect(go.onNavigate.mock.calls).toEqual([['settings/sync']]);
    expect(go.onLogOut).toHaveBeenCalledOnce();
  });

  it('uses one name for logging out', () => {
    const html = renderToStaticMarkup(createElement(SignOutButton)) + renderToStaticMarkup(createElement(SignOutDialog, { onClose: noop }));
    expect(html).toContain('Log out on this device?');
    expect(html.match(/<span>Log out<\/span>/g)).toHaveLength(2);
    expect(html).not.toMatch(/sign out|signed out/i);
  });
});

describe('Desktop workspace switcher', () => {
  const account = (over: Partial<AccountStatus> = {}): AccountStatus => ({
    state: 'signedIn', configurationError: null, userId: 'a', email: 'sam@studio.example', displayName: 'Sam', syncWorkspaceId: 'b',
    workspaces: [
      { id: 'b', name: 'Northwind', role: 'admin', timeEntryVisibility: 'private' },
      { id: 'c', name: 'Fable House', role: 'member', timeEntryVisibility: 'private' },
    ] as AccountStatus['workspaces'],
    ...over,
  });

  it('ticks the sync workspace and leaves every other choice to Settings › Sync', () => {
    const go = { onNavigate: vi.fn(), onOpenWorkspace: vi.fn() };
    const [mine, other, browser] = switcherItems(account(), true, go);
    expect([mine?.checked, other?.checked, browser?.checked]).toEqual([true, false, undefined]);
    mine?.onSelect();
    expect(go.onNavigate).not.toHaveBeenCalled();
    other?.onSelect();
    expect(go.onNavigate.mock.calls).toEqual([['settings/sync']]);
    browser?.onSelect();
    expect(go.onOpenWorkspace.mock.calls).toEqual([['overview', true]]);
  });

  it('is empty when there is nothing to choose', () => {
    const go = { onNavigate: noop, onOpenWorkspace: noop };
    expect(switcherItems(undefined, true, go)).toEqual([]);
    expect(switcherItems(account({ state: 'signedOut', workspaces: [] }), true, go)).toEqual([]);
    expect(switcherItems(account({ workspaces: account().workspaces.slice(0, 1) }), false, go)).toEqual([]);
    expect(switcherItems(account({ workspaces: account().workspaces.slice(0, 1) }), true, go)).toHaveLength(2);
    expect(switcherItems(account({ workspaces: account().workspaces.slice(0, 1), syncWorkspaceId: null }), false, go)).toHaveLength(1);
  });
});
