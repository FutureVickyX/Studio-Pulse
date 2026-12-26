/**
 * Phase 4B: Slack messages. Real worker, real SQL; Slack itself answers from a fake, so this is
 * mocked verification of the Slack API calls.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { INTEGRATION_EVENTS } from '../../../packages/database/src/integrations';
import { integrationHarness } from '../support/integrations';
import type { IntegrationHarness } from '../support/integrations';
import { RLS_VIOLATION, buildWorld, createProject, createTask, fails, ok, only, useDatabase } from './fixtures';
import type { World } from './fixtures';
import type { TestUser } from './harness';

const db = useDatabase();
let w: World;
let h: IntegrationHarness;

beforeEach(async () => {
  await db().admin('delete from private.integration_events');
  await db().admin('delete from private.integration_deliveries');
  w = await buildWorld(db());
  h = await integrationHarness(db);
});

const messages = () => h.providers.to('chat.postMessage').map((call) => call.fields as { channel: string; text: string; parse: string });
const makeDue = () => db().admin(`update private.integration_deliveries set run_after = now() where state = 'retry'`);
/** Answers the next `chat.postMessage` calls with an error, until the returned function is called. */
function slackAnswers(answer: { status?: number; headers?: Record<string, string>; json: unknown }): () => void {
  const handler = ({ url }: { url: URL }) => (url.pathname === '/api/chat.postMessage' ? answer : undefined);
  h.providers.on(handler);
  return () => void h.providers.handlers.splice(h.providers.handlers.indexOf(handler), 1);
}

async function route(options: { events?: readonly string[]; project?: string | null; channel?: string } = {}): Promise<string> {
  return only(
    ok(
      await db().query<{ id: string }>(
        w.alice,
        `insert into public.slack_routes (workspace_id, project_id, channel_id, channel_name, events) values ($1, $2, $3, 'studio', $4) returning id`,
        [w.wsA, options.project ?? null, options.channel ?? 'C0STUDIO', options.events ?? INTEGRATION_EVENTS],
      ),
    ),
  ).id;
}
const routeRow = async (id: string) => only(await db().admin<{ active: boolean; error_code: string | null }>('select active, error_code from public.slack_routes where id = $1', [id]));

async function notify(user: TestUser, kind: string, fields: { title?: string; payload?: object; task?: string | null } = {}): Promise<void> {
  await db().admin(
    `insert into public.notifications (id, workspace_id, recipient_id, kind, title, task_id, payload) values (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
    [w.wsA, user.id, kind, fields.title ?? 'Logo sheet', fields.task ?? null, JSON.stringify(fields.payload ?? {})],
  );
}

describe('channel updates', () => {
  it('posts what happened in one run as one message', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route();
    const project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
    const task = await createTask(db(), w.bob, w.wsA, { title: 'Logo sheet', projectId: project, assigneeId: w.carol.id });
    ok(await db().query(w.alice, `insert into public.project_milestones (workspace_id, project_id, title, target_date) values ($1, $2, 'First draft', '2027-02-01')`, [w.wsA, project]));
    expect((await h.run()).slack.delivered).toBe(4);
    const { channel, text, parse } = only(messages());
    expect([channel, parse]).toEqual(['C0STUDIO', 'none']);
    expect(text.split('\n')).toEqual([
      expect.stringContaining('New project: <https://studio.example/#/projects/'),
      `*Rebrand* · New task: <https://studio.example/#/projects/${project}?task=${task}|Logo sheet>, assigned to Carol · Bob`,
      expect.stringMatching(/New milestone: <.*\/milestones\|First draft>, due .*Feb.* · Alice/),
    ]);
    expect((await h.run()).slack.delivered).toBe(0);
    expect(messages()).toHaveLength(1);
  });

  it('can’t be used to mention or link anything', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await createTask(db(), w.carol, w.wsA, { title: '<!channel> <https://evil.example|click> & @here' });
    await h.run();
    const { text } = only(messages());
    expect(text).toContain('&lt;!channel&gt; &lt;https://evil.example|click&gt; &amp; @here');
    expect(text).not.toMatch(/<!|<https:\/\/evil/);
  });

  it('sends only what the route asks for, once Slack is connected', async () => {
    fails(await db().query(w.carol, `insert into public.slack_routes (workspace_id, channel_id, channel_name, events) values ($1, 'C0X', 'x', array['task.created'])`, [w.wsA]), '42501', RLS_VIOLATION);
    fails(await db().query(w.erin, `insert into public.slack_routes (workspace_id, channel_id, channel_name, events) values ($1, 'C0X', 'x', array['task.created'])`, [w.wsA]), '42501', RLS_VIOLATION);
    await route({ events: ['task.completed'] });
    const task = await createTask(db(), w.alice, w.wsA, { title: 'Before' });
    ok(await db().affected(w.alice, `update public.tasks set status = 'done' where id = $1`, [task]));
    await h.connect(w.alice, w.wsA, 'slack');
    const second = await createTask(db(), w.alice, w.wsA, { title: 'After' });
    ok(await db().affected(w.alice, `update public.tasks set status = 'done' where id = $1`, [second]));
    await h.run();
    expect(messages().map((message) => message.text)).toEqual([expect.stringMatching(/After> is done/)]);
  });
});

describe('when Slack refuses', () => {
  it('waits as long as Slack says, then sends it once', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    const recover = slackAnswers({ status: 429, headers: { 'Retry-After': '300' }, json: { ok: false, error: 'ratelimited' } });
    expect((await h.run()).slack.retry).toBe(1);
    expect(only(await db().admin<{ s: number }>(`select round(extract(epoch from run_after - now()))::int as s from private.integration_deliveries`)).s).toBeGreaterThan(290);
    recover();
    await makeDue();
    expect((await h.run()).slack.delivered).toBe(1);
  });

  it.each([['channel_not_found', 'channel_not_found'], ['is_archived', 'is_archived'], ['restricted_action_read_only_channel', 'restricted']])('pauses the channel on %s', async (error, code) => {
    await h.connect(w.alice, w.wsA, 'slack');
    const id = await route({ events: ['task.created'] });
    const recover = slackAnswers({ json: { ok: false, error } });
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).slack.failed).toBe(1);
    expect(await routeRow(id)).toEqual({ active: false, error_code: code });
    await createTask(db(), w.alice, w.wsA);
    await h.run();
    expect(messages()).toHaveLength(1);
    recover();
    ok(await db().affected(w.bob, 'update public.slack_routes set active = true where id = $1', [id]));
    expect(await routeRow(id)).toEqual({ active: true, error_code: null });
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).slack.delivered).toBe(1);
  });

  it('asks to reconnect when the app was removed, and doesn’t keep trying', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    const recover = slackAnswers({ json: { ok: false, error: 'account_inactive' } });
    await createTask(db(), w.alice, w.wsA);
    await h.run();
    expect(ok(await db().query(w.carol, 'select status, error_code from public.integration_connections where workspace_id = $1', [w.wsA]))).toEqual([{ status: 'needs_reconnect', error_code: expect.any(String) }]);
    await makeDue();
    await h.run();
    expect(messages()).toHaveLength(1);
    // Reconnecting sends what is still fresh.
    recover();
    await h.connect(w.alice, w.wsA, 'slack');
    await makeDue();
    expect((await h.run()).slack.delivered).toBe(1);
  });

  it('drops news that is more than a day old', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    await db().admin(`update private.integration_deliveries set created_at = now() - interval '25 hours'`);
    await h.run();
    expect(messages()).toEqual([]);
    expect(await db().admin('select state, last_error from private.integration_deliveries')).toEqual([{ state: 'skipped', last_error: 'expired' }]);
  });

  it('a Slack failure doesn’t touch the webhooks of the same run', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await h.api(w.alice, { action: 'create_webhook', workspaceId: w.wsA, id: crypto.randomUUID(), name: 'x', url: 'https://hooks.example.com/', events: ['task.created'], projectId: null });
    h.providers.on(({ url }) => (url.host === 'slack.com' ? new Error('offline') : undefined));
    await createTask(db(), w.alice, w.wsA);
    const run = await h.run();
    expect(run.webhooks.delivered).toBe(1);
    expect(run.slack.retry).toBe(1);
  });
});

describe('a member’s own notifications', () => {
  it('go to their Slack account, in the kinds they chose, and to nobody else', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'slack_link');
    const carol = only(await db().admin<{ slack_user_id: string }>('select slack_user_id from public.slack_links where user_id = $1', [w.carol.id])).slack_user_id;
    await notify(w.carol, 'due_soon', { payload: { projectName: 'Rebrand' } });
    await notify(w.carol, 'overdue', { title: 'Second' });
    await notify(w.carol, 'completed');
    await notify(w.dave, 'due_soon');
    await h.run();
    const { channel, text } = only(messages());
    expect(channel).toBe(carol);
    expect(text.split('\n')).toEqual(['*Due soon* · <https://studio.example/#/tasks/all|Logo sheet> · Rebrand', '*Overdue task* · <https://studio.example/#/tasks/all|Second>']);
  });

  it('includes the weekly summary the Phase 3 worker already prepared', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'slack_link');
    ok(await db().affected(w.carol, `update public.slack_links set kinds = array['weekly']`));
    await notify(w.carol, 'weekly', {
      title: 'Weekly summary',
      payload: { fromDay: '2026-12-14', toDay: '2026-12-20', time: { activeMs: 5_400_000 }, completedInPeriod: 1, upcoming: [{ id: crypto.randomUUID(), title: 'Next <thing>', dueDate: '2026-12-22' }] },
    });
    await h.run();
    const { text } = only(messages());
    expect(text).toMatch(/^\*Weekly summary\* · .*14.* – .*20/);
    expect(text).toContain('1h 30m active · 1 task completed');
    expect(text).toContain('Next &lt;thing&gt;');
  });

  it('stop when the account is unlinked, also for what was already queued', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'slack_link');
    await notify(w.carol, 'due_soon');
    ok(await db().affected(w.carol, 'delete from public.slack_links'));
    await h.run();
    await notify(w.carol, 'due_soon');
    await h.run();
    expect(messages()).toEqual([]);
  });
});

describe('setting it up', () => {
  it('lists public channels for an admin, page by page', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    h.providers.on(({ url }) => {
      if (url.pathname !== '/api/conversations.list') return undefined;
      expect(url.searchParams.get('types')).toBe('public_channel');
      return url.searchParams.get('cursor')
        ? { json: { ok: true, channels: [{ id: 'C2AAA', name: 'design' }] } }
        : { json: { ok: true, channels: [{ id: 'C1AAA', name: 'studio' }, { id: 'bad id', name: 'x' }], response_metadata: { next_cursor: 'next' } } };
    });
    expect((await h.api(w.bob, { action: 'slack_channels', workspaceId: w.wsA })).body).toEqual({ channels: [{ id: 'C2AAA', name: 'design' }, { id: 'C1AAA', name: 'studio' }], more: false });
    for (const user of [w.carol, w.gina, w.erin]) expect((await h.api(user, { action: 'slack_channels', workspaceId: w.wsA })).status, user.label).toBe(403);
    expect((await h.api(w.erin, { action: 'slack_channels', workspaceId: w.wsB })).body.error.code).toBe('not_connected');
  });

  it('posts a test to a route, and says why it can’t', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    const id = await route();
    expect((await h.api(w.alice, { action: 'test_slack', routeId: id })).status).toBe(200);
    expect(only(messages()).channel).toBe('C0STUDIO');
    slackAnswers({ json: { ok: false, error: 'is_archived' } });
    expect((await h.api(w.alice, { action: 'test_slack', routeId: id })).body.error.code).toBe('channel_unavailable');
    expect((await h.api(w.carol, { action: 'test_slack', routeId: id })).status).toBe(403);
    expect((await h.api(w.erin, { action: 'test_slack', routeId: id })).status).toBe(403);
  });

  it('starts over when another Slack workspace is connected', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'slack_link');
    await route();
    h.providers.on(({ url }) => (url.pathname === '/api/oauth.v2.access' ? { json: { ok: true, access_token: 'xoxb-new', token_type: 'bot', scope: 'chat:write,chat:write.public,channels:read', team: { id: 'T0OTHER', name: 'Other' } } } : undefined));
    await h.connect(w.alice, w.wsA, 'slack');
    // A channel ID and a person's ID mean nothing in another Slack workspace.
    expect(await db().admin('select 1 from public.slack_routes where workspace_id = $1', [w.wsA])).toEqual([]);
    expect(await db().admin('select 1 from public.slack_links where workspace_id = $1', [w.wsA])).toEqual([]);
  });
});
