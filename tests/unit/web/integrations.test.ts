/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTEGRATION_EVENTS } from '@studio-pulse/database';
import type { IntegrationProvider, StudioPulseClient } from '@studio-pulse/database';

import { keys, WorkspaceContext } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import { captureProviderReturn, keepProviderReturn, readProviderReturn, takeProviderReturn } from '../../../apps/web/src/lib/integrationReturn';
import * as integrations from '../../../apps/web/src/lib/integrations';
import type { Connection } from '../../../apps/web/src/lib/integrations';
import type { Project, WorkspaceInfo } from '../../../apps/web/src/lib/model';
import { clearQueries, seedQueryData } from '../../../apps/web/src/lib/store';
import { scopeText } from '../../../apps/web/src/views/settings/integrations/parts';
import { SettingsView } from '../../../apps/web/src/views/settings/SettingsView';

const STATE = `sp_${'a'.repeat(43)}`;
const DATE = '2026-12-01T12:00:00Z';
const answer = (status: number, body: unknown) => ({
  context: new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
});

const connection = (provider: IntegrationProvider, more: Partial<Connection> = {}): Connection => ({
  id: provider, provider, status: 'active', error_code: null, account_label: null, connected_at: DATE, last_success_at: null, ...more,
});

describe('coming back from a provider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('recognises only answers to a connection started here', () => {
    expect(readProviderReturn(`?code=abc&state=${STATE}`)).toEqual({ state: STATE, code: 'abc' });
    expect(readProviderReturn(`?error=access_denied&state=${STATE}`)).toEqual({ state: STATE, code: null });
    // A Supabase sign-in link, someone else's state, and nothing at all.
    for (const search of ['?code=abc', '?code=abc&state=other', `?code=abc&state=${STATE}x`, '?state=sp_short', '']) {
      expect(readProviderReturn(search)).toBeNull();
    }
  });

  it('takes the code out of the address, and hands it over once', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', { location: { search: `?code=abc&state=${STATE}`, pathname: '/app/' }, history: { replaceState } });
    captureProviderReturn();
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/app/#/settings/integrations');
    expect(takeProviderReturn()).toEqual({ state: STATE, code: 'abc' });
    expect(takeProviderReturn()).toBeNull();
  });

  it('keeps an answer that didn’t reach the server for the next visit', () => {
    keepProviderReturn({ state: STATE, code: 'abc' });
    expect(takeProviderReturn()).toEqual({ state: STATE, code: 'abc' });
    expect(takeProviderReturn()).toBeNull();
  });

  it('leaves a sign-in link alone', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', { location: { search: '?code=abc', pathname: '/' }, history: { replaceState } });
    captureProviderReturn();
    expect(replaceState).not.toHaveBeenCalled();
    expect(takeProviderReturn()).toBeNull();
  });
});

describe('what went wrong', () => {
  const problem = integrations.toIntegrationProblem;

  it('passes on the sentences the server wrote for people', async () => {
    expect(await problem(answer(409, { error: { code: 'needs_reconnect', message: 'Slack has to be connected again.' } })))
      .toEqual({ kind: 'blocked', message: 'Slack has to be connected again.', code: 'needs_reconnect' });
    expect(await problem(answer(403, { error: { code: '42501', message: 'only an owner or admin can do this' } })))
      .toMatchObject({ kind: 'permission', message: 'Only an owner or admin can do this.' });
    expect(await problem(answer(400, { error: { code: 'something_new', message: 'No.' } }))).toMatchObject({ kind: 'invalid' });
  });

  it('explains the rest without showing raw answers', async () => {
    expect(await problem(new Error('Failed to fetch https://ref.supabase.co'))).toMatchObject({ kind: 'network' });
    expect(await problem(answer(404, '<html>'))).toMatchObject({ kind: 'blocked', message: 'Integrations aren’t set up on this server yet.' });
    const odd = await problem(answer(502, '<html>secret upstream</html>'));
    expect(odd.message).not.toMatch(/html|secret/);
  });

  it('says so when the database is older than the app', async () => {
    const client = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { code: 'PGRST205', message: 'x' } }) }) }) };
    await expect(integrations.listConnections(client as unknown as StudioPulseClient, 'ws'))
      .rejects.toMatchObject({ problem: { code: 'needs_migration', message: integrations.NEEDS_MIGRATION } });
  });
});

describe('a connection', () => {
  const describeIt = integrations.describeConnection;

  it('offers to connect only what this server can connect', () => {
    expect(describeIt('figma', undefined, { available: true, admin: false })).toMatchObject({ state: 'off', canConnect: true, canDisconnect: false });
    expect(describeIt('figma', undefined, { available: false, admin: true })).toMatchObject({ state: 'unavailable', label: 'Not set up', canConnect: false });
    expect(describeIt('figma', undefined, { available: undefined, admin: true })).toMatchObject({ state: 'unknown', canConnect: false });
    expect(describeIt('figma', connection('figma', { status: 'disconnected' }), { available: true, admin: false })).toMatchObject({ state: 'off', canConnect: true });
  });

  it('leaves Slack to owners and admins', () => {
    const off = describeIt('slack', undefined, { available: true, admin: false });
    expect(off).toMatchObject({ canConnect: false });
    expect(off.note).toContain('An owner or admin can connect it.');
    expect(describeIt('slack', connection('slack', { account_label: 'Northwind' }), { available: true, admin: false }))
      .toMatchObject({ state: 'connected', note: 'Northwind', canDisconnect: false });
    expect(describeIt('slack', connection('slack'), { available: true, admin: true })).toMatchObject({ canDisconnect: true });
  });

  it('says why it broke, and can always be disconnected', () => {
    const broken = connection('google_calendar', { status: 'needs_reconnect', error_code: 'revoked' });
    const view = describeIt('google_calendar', broken, { available: true, admin: false });
    expect(view).toMatchObject({ state: 'broken', canConnect: true, canDisconnect: true });
    expect(view.note).toContain('Access was withdrawn in Google Calendar.');
    expect(describeIt('google_calendar', broken, { available: undefined, admin: false })).toMatchObject({ canConnect: false, canDisconnect: true });
  });
});

describe('events', () => {
  it('offers every event the server knows, once', () => {
    const offered = integrations.EVENT_GROUPS.flatMap(({ events }) => events.map(([event]) => event));
    expect([...offered].sort()).toEqual([...INTEGRATION_EVENTS].sort());
    for (const event of INTEGRATION_EVENTS) expect(integrations.eventLabel(event)).not.toBe(event);
  });

  it('keeps the catalogue’s order when they are switched', () => {
    const { withEvents } = integrations;
    const some = withEvents(['task.completed'], ['project.created'], true);
    expect(some).toEqual(INTEGRATION_EVENTS.filter((event) => event === 'project.created' || event === 'task.completed'));
    expect(withEvents(some, ['task.completed'], false)).toEqual(['project.created']);
    expect(withEvents(['gone.event'], ['task.created'], true)).toEqual(['task.created']);
  });

  it('are summed up in one line', () => {
    const projects = [{ id: 'p1', name: 'Fable' }] as Project[];
    expect(scopeText(['task.completed'], 'p1', projects)).toBe('Task completed · Fable');
    expect(scopeText(['task.completed', 'task.created'], null, projects)).toBe('2 events · every project');
    expect(scopeText(INTEGRATION_EVENTS, 'p2', undefined)).toBe('All events · one project');
  });
});

describe('webhooks, channels and deliveries', () => {
  it('say who added a webhook, and when that person isn’t in charge any more', () => {
    const members = [
      { userId: 'u1', displayName: 'Ana', role: 'admin' },
      { userId: 'u2', displayName: 'Ben', role: 'member' },
    ] as const;
    expect(integrations.webhookAuthor('u1', members)).toBe('added by Ana');
    expect(integrations.webhookAuthor('u2', members)).toBe('added by Ben, no longer an admin');
    for (const gone of ['u3', null]) expect(integrations.webhookAuthor(gone, members)).toBe('added by someone who has left');
    // Nobody is said to have left while the list is still loading.
    expect(integrations.webhookAuthor('u1', [])).toBeNull();
  });

  it('say when something stopped them, and only then', () => {
    expect(integrations.webhookState({ active: true, paused_reason: null })).toMatchObject({ label: 'On', note: null });
    expect(integrations.webhookState({ active: false, paused_reason: null })).toMatchObject({ label: 'Paused', note: null });
    expect(integrations.webhookState({ active: false, paused_reason: 'gone' }).note).toContain('410');
    expect(integrations.webhookState({ active: false, paused_reason: 'failing' })).toMatchObject({ label: 'Stopped', tone: 'warning' });
    expect(integrations.routeState({ active: false, error_code: 'is_archived' })).toMatchObject({ label: 'Stopped' });
    expect(integrations.routeState({ active: false, error_code: null })).toMatchObject({ label: 'Paused' });
  });

  it('describe each delivery, and can send only a finished one again', () => {
    const { describeDelivery, canResend } = integrations;
    expect(describeDelivery({ state: 'delivered', status: 200, error: null })).toMatchObject({ label: 'Delivered', note: null });
    expect(describeDelivery({ state: 'retry', status: 503, error: 'http_error' })).toMatchObject({ label: 'Trying again', note: 'The address answered with 503.' });
    expect(describeDelivery({ state: 'failed', status: null, error: 'brand_new' }).note).toBe('It was refused (brand_new).');
    expect((['pending', 'processing', 'retry', 'delivered', 'failed', 'skipped'] as const).filter((state) => canResend({ state })))
      .toEqual(['delivered', 'failed', 'skipped']);
  });

  it('find a channel however it is typed', () => {
    const channels = [{ id: 'C1', name: 'design' }, { id: 'C2', name: 'design-team' }];
    for (const typed of ['design', '#design', ' #Design ']) expect(integrations.findChannel(channels, typed)?.id).toBe('C1');
    expect(integrations.findChannel(channels, 'des')).toBeUndefined();
    expect(integrations.findChannel(channels, '#')).toBeUndefined();
  });
});

describe('the calendar', () => {
  it('compares choices whatever order the projects are in', () => {
    const same = integrations.sameCalendarChoice;
    const choice = { tasks: 'mine', milestones: true, project_ids: ['a', 'b'] } as const;
    expect(same({ ...choice, project_ids: ['a', 'b'] }, { ...choice, project_ids: ['b', 'a'] })).toBe(true);
    expect(same({ ...choice, project_ids: null }, { ...choice, project_ids: [] })).toBe(false);
    expect(same({ ...choice, project_ids: null }, { ...choice, milestones: false, project_ids: null })).toBe(false);
  });

  it('adds the choice when there is none yet, and changes it when another tab was first', async () => {
    const calls: string[] = [];
    const counts = [0, 1];
    const client = {
      from: () => ({
        update: () => ({ eq: () => ({ eq: async () => { calls.push('update'); return { error: null, count: counts.shift() }; } }) }),
        insert: async () => { calls.push('insert'); return { error: { code: '23505' } }; },
      }),
    } as unknown as StudioPulseClient;
    await integrations.saveCalendarChoice(client, 'ws', 'u1', integrations.CALENDAR_DEFAULTS);
    expect(calls).toEqual(['update', 'insert', 'update']);
  });
});

describe('Figma files', () => {
  it('say what Figma told, or that it can’t be opened', () => {
    const file = { resource_id: 'r', name: 'Brand', editor_type: 'figjam', last_edited_at: DATE, status: 'ok', fetched_at: DATE } as const;
    const say = (more: Partial<integrations.FigmaFile>) => integrations.describeFigmaFile({ ...file, ...more } as integrations.FigmaFile, () => 'yesterday');
    expect(say({})).toBe('“Brand” · FigJam board · edited yesterday');
    expect(say({ editor_type: 'new_kind', last_edited_at: null })).toBe('“Brand” · Figma file');
    expect(say({ status: 'unavailable' })).toBe('“Brand” can’t be opened in Figma any more');
  });
});

describe('Settings › Integrations', () => {
  const key = integrations.integrationsKey('ws');
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const buttons = (html: string) => [...html.matchAll(/<button.*?<\/button>/gs)].map(([button]) => text(button).trim()).filter(Boolean);

  function render(role: WorkspaceInfo['role']): string {
    const workspace = { id: 'ws', name: 'Northwind Studio', role, timeEntryVisibility: 'private' };
    const value = {
      client: {}, workspace, workspaces: [workspace], user: { id: 'u1', email: null, displayName: 'Ana Member' }, members: [],
      nav: { location: { route: { name: 'settings', tab: 'integrations' }, taskId: null }, navigate: () => {}, openTask: () => {} }, memberName: String,
    } as unknown as WorkspaceContextValue;
    return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, createElement(SettingsView, { tab: 'integrations' })));
  }

  beforeEach(() => {
    seedQueryData(keys.projects('ws'), [{ id: 'p1', name: 'Fable', status: 'active' }] as Project[]);
    seedQueryData(`${key}available`, new Set(integrations.PROVIDERS));
    seedQueryData(`${key}webhooks`, [{
      id: 'w1', name: 'Portal', url: 'https://portal.example.com/hook?token=t0psecret', events: ['task.completed'], project_id: null,
      active: false, paused_reason: 'failing', last_success_at: null, last_failure_at: null, created_by: 'u1',
    }]);
    seedQueryData(`${key}routes`, []);
  });
  afterEach(clearQueries);

  it('starts with three connections and, for an owner, webhooks', () => {
    seedQueryData(`${key}connections`, []);
    const html = render('owner');
    expect(buttons(html).filter((label) => label === 'Connect')).toHaveLength(3);
    expect(text(html)).toContain('Three events in a row couldn’t be delivered.');
    expect(text(html)).not.toContain('Slack channels');
    expect(text(html)).not.toContain('Your Google Calendar');
  });

  it('shows only the host of a webhook, which may carry a token in its address', () => {
    seedQueryData(`${key}connections`, []);
    const html = render('owner');
    expect(text(html)).toContain('portal.example.com');
    expect(html).not.toContain('t0psecret');
  });

  it('gives a member their own connections, and nothing of the workspace’s', () => {
    seedQueryData(`${key}connections`, [connection('slack', { account_label: 'Northwind' })]);
    seedQueryData(`${key}link`, null);
    const html = render('member');
    expect(buttons(html).filter((label) => label === 'Connect')).toHaveLength(2);
    expect(buttons(html)).not.toContain('Disconnect');
    expect(buttons(html)).toContain('Link your Slack account');
    expect(text(html)).not.toMatch(/Webhooks|Slack channels/);
  });

  it('adds nothing to a calendar until the first save', () => {
    seedQueryData(`${key}connections`, [connection('google_calendar')]);
    seedQueryData(`${key}calendar`, null);
    expect(text(render('member'))).toContain('Nothing is added until you save.');
    seedQueryData(`${key}calendar`, { tasks: 'none', milestones: true, project_ids: ['p1', 'deleted'] });
    const saved = render('member');
    expect(text(saved)).not.toContain('Nothing is added until you save.');
    expect(buttons(saved)).not.toContain('Save');
    expect(text(saved)).toContain('Fable');
  });

  it('keeps channels in view, without tests or new ones, while Slack is broken', () => {
    seedQueryData(`${key}connections`, [connection('slack', { status: 'needs_reconnect' })]);
    const html = render('admin');
    expect(text(html)).toContain('Slack channels');
    expect(buttons(html)).toContain('Connect again');
    expect(buttons(html)).not.toContain('Add channel');
    expect(text(html)).not.toContain('Your Slack messages');
  });
});
