/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Route } from '@studio-pulse/shared-types';
import { ActivityGrid } from '@studio-pulse/ui';
import { Sidebar } from '../../../apps/desktop/src/app/Sidebar';

const state = vi.hoisted(() => ({ linked: true, signedIn: true, offline: false }));
vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useAppInfo: () => ({ data: { workspaceUrl: state.linked ? 'https://studio.example' : null, version: '1.2.3' } }),
  useNow: () => 0,
  useTrackerStatus: () => ({ data: { state: 'paused', current: null, pausedUntil: null } }),
  useTrackerActions: () => ({ pending: false }),
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => ({ data: state.signedIn
    ? { state: 'signedIn', userId: 'a', displayName: 'Sam Park', syncWorkspaceId: 'b', workspaces: [{ id: 'b', name: 'Studio' }] }
    : { state: 'signedOut', workspaces: [] } }),
  useSyncStatus: () => ({ data: {
    workspaceId: 'b', phase: state.offline ? 'waitingForNetwork' : 'idle',
    pendingCount: 0, rejectedCount: 0, lastSuccessAt: null,
  } }),
}));
vi.mock('../../../apps/desktop/src/hooks/useEvents', () => ({
  useReport: () => ({ timeZone: 'UTC', summary: null }),
}));

function render(route: Route) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(Sidebar, {
    route, onNavigate: noop, onOpenWorkspace: noop, onSearch: noop, searchOpen: false,
    linkError: null, onShowShortcuts: noop, shortcutError: null,
  }));
}

describe('Desktop sidebar', () => {
  beforeEach(() => { state.linked = state.signedIn = true; state.offline = false; });

  it('keeps device activities separate from team time with a product-only header', () => {
    const html = render('time');
    expect(html).not.toMatch(/Desktop|1\.2\.3|<kbd|searchbox/);
    const groups = [...html.matchAll(/<nav [^>]*>(.*?)<\/nav>/g)].map((match) =>
      [...match[1]!.matchAll(/>([^<>]+)<\/button>/g)].map((button) => button[1]));
    expect(groups).toEqual([
      ['Home', 'Activities', 'Team'],
      ['Overview', 'Projects', 'Tasks', 'Notes', 'Time', 'Analytics', 'Notifications'],
    ]);
    expect(html).toMatch(/aria-current="page"[^>]*><svg.*?<\/svg>Activities<\/button>/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it('keeps account, settings and tracking controls outside the scrolling region', () => {
    const html = render('settings/about');
    const footer = html.split('<footer')[1];
    expect(footer).toContain('Resume');
    expect(footer).toContain('Account controls for Sam Park. Studio. Up to date');
    expect(footer).toContain('>SP</span>');
    expect(footer).toContain('aria-label="Settings" title="Settings" aria-current="page"');
  });

  it('shows offline state and supports a signed-out local build', () => {
    state.offline = true;
    expect(render('home')).toContain('>Offline</span>');
    state.signedIn = state.linked = false;
    const html = render('home');
    expect(html).toContain('Local only');
    expect(html).not.toContain('Sam Park');
    expect(html.match(/disabled=""/g)).toHaveLength(7);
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
