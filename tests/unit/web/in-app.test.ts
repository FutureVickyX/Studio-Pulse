/** What stands in for the sidebar, settings and automation while the desktop app shows the workspace. */
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OnTheWebsite, WorkspaceBar } from '../../../apps/web/src/app/InApp';
import { WorkspaceContext } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import { pickWorkspace } from '../../../apps/web/src/lib/model';
import { formatLocation, linkedWorkspace, parseLocation } from '../../../apps/web/src/lib/router';

const noop = () => {};

function render(element: ReactElement, hash = '#/', workspaces: readonly unknown[] = []) {
  const value = {
    client: {}, members: [], workspace: { id: 'ws', name: 'Northwind', role: 'owner' }, workspaces,
    user: { id: 'u1', email: 'ana@northwind.example', displayName: 'Ana Member' },
    nav: { location: parseLocation(hash), navigate: noop, openTask: noop, showNotifications: noop },
    memberName: String, selectWorkspace: noop, reloadWorkspaces: noop, signOut: noop,
  } as unknown as WorkspaceContextValue;
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, element));
}

beforeEach(() => {
  vi.stubGlobal('window', { location: { origin: 'https://studio.example.com', pathname: '/team/' } });
});
afterEach(() => vi.unstubAllGlobals());

describe('the bar', () => {
  const bar = (hash?: string) => render(createElement(WorkspaceBar, { unread: 2, reports: [], openReport: noop }), hash);

  it('has the workspace’s tools, and no pages, profile or log-out: the app has those', () => {
    const html = bar();
    expect(html).toContain('Northwind');
    const names = [...html.matchAll(/<(?:a|button)[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name);
    expect(names).toEqual(['Search workspace', 'Quick create', expect.stringMatching(/^Notifications/), 'Open on the website']);
    expect(html).not.toMatch(/<nav|Log out|ana@northwind/);
  });

  it('switches between workspaces, when there is another one', () => {
    const both = [{ id: 'ws', name: 'Northwind', role: 'owner' }, { id: 'b', name: 'Studio B', role: 'member' }];
    const html = render(createElement(WorkspaceBar, { unread: 0, reports: [], openReport: noop }), '#/', both);
    expect(html).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*aria-label="Workspace: Northwind"/);
    expect(bar()).not.toContain('aria-label="Workspace: Northwind"');
  });

  it('opens the page that is showing on the website, outside the app', () => {
    const [link = ''] = /<a[^>]*>/.exec(bar('#/projects/3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11/milestones')) ?? [];
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('href="https://studio.example.com/team/#/projects/3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11/milestones?ws=ws"');
  });

  it('says which workspace it is in: the browser may have had another one open', () => {
    const task = '3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11';
    const [, href = ''] = /<a[^>]*href="([^"]*)"/.exec(bar(`#/tasks?task=${task}`)) ?? [];
    const hash = href.slice(href.indexOf('#')).replaceAll('&amp;', '&');
    expect(linkedWorkspace(hash)).toBe('ws');
    // The page itself reads the same, and moving on leaves the workspace out of the address.
    expect(formatLocation(parseLocation(hash))).toBe(`#/tasks?task=${task}`);
    expect(linkedWorkspace('#/tasks')).toBeNull();
  });

  it('opens that workspace if the person is in it, else the one they had open, else the first', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(pickWorkspace(list, ['c', 'b'])).toBe(list[2]);
    expect(pickWorkspace(list, ['gone', 'b'])).toBe(list[1]);
    expect(pickWorkspace(list, [null, null])).toBe(list[0]);
    expect(pickWorkspace([], ['a'])).toBeUndefined();
  });
});

describe('pages left to the website', () => {
  it.each([
    [{ name: 'settings', tab: 'workspace' } as const, 'Workspace settings are on the website', '#/settings/workspace'],
    [{ name: 'automation' } as const, 'Automation is on the website', '#/automation'],
  ])('%o says where it is and links there', (route, title, hash) => {
    const html = render(createElement(OnTheWebsite, { route }));
    expect(html).toContain(title);
    expect(html).toContain(`href="https://studio.example.com/team/${hash}?ws=ws" target="_blank" rel="noopener noreferrer"`);
  });
});
