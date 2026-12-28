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

  it('ends what a dead run left behind, when its channel was paused or it is a day old', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    const paused = await route({ events: ['task.created'] });
    await route({ events: ['task.created'], channel: 'C0OTHER' });
    await createTask(db(), w.alice, w.wsA);
    ok(await db().query('service', 'select public.claim_slack_deliveries()'));
    ok(await db().affected(w.alice, 'update public.slack_routes set active = false where id = $1', [paused]));
    await db().admin(`update private.integration_deliveries set lease_until = now()`);
    await db().admin(`update private.integration_deliveries set created_at = now() - interval '31 days' where route_id <> $1`, [paused]);
    await h.run();
    expect(messages()).toEqual([]);
    expect(await db().admin('select state, last_error from private.integration_deliveries order by last_error')).toEqual([
      { state: 'skipped', last_error: 'expired' },
      { state: 'skipped', last_error: 'paused' },
    ]);
  });

  it('ends what a dead run left behind when Slack was disconnected since', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    ok(await db().query('service', 'select public.claim_slack_deliveries()'));
    await h.api(w.alice, { action: 'disconnect', workspaceId: w.wsA, provider: 'slack' });
    await db().admin(`update private.integration_deliveries set lease_until = now()`);
    await h.run();
    await h.connect(w.alice, w.wsA, 'slack');
    await h.run();
    expect(messages()).toEqual([]);
    expect(await db().admin('select state, last_error from private.integration_deliveries')).toEqual([{ state: 'skipped', last_error: 'paused' }]);
  });

  it('doesn’t send later what was on its way when Slack was disconnected', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    const [claimed] = only(ok(await db().query<{ rows: { id: string; token: string }[] }>('service', 'select public.claim_slack_deliveries() as rows'))).rows;
    await h.api(w.alice, { action: 'disconnect', workspaceId: w.wsA, provider: 'slack' });
    expect(only(ok(await db().query('service', `select public.finish_integration_delivery($1, $2, 'retry', null, 'network') as state`, [claimed?.id, claimed?.token])))).toEqual({ state: 'skipped' });
    await h.connect(w.alice, w.wsA, 'slack');
    await makeDue();
    await h.run();
    expect(messages()).toEqual([]);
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

describe('a backlog', () => {
  const bulk = (workspace: string, user: TestUser, count: number) =>
    db().admin(`insert into public.tasks (workspace_id, title, created_by) select $1, 'Task ' || n, $2 from generate_series(1, $3::integer) n`, [workspace, user.id, count]);

  it('goes out in one run, in order, twenty lines to a message', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await bulk(w.wsA, w.alice, 45);
    expect((await h.run()).slack).toEqual({ delivered: 45, retry: 0, failed: 0, skipped: 0 });
    expect(messages().map(({ text }) => text.split('\n').length)).toEqual([20, 20, 5]);
    const sent = messages().flatMap(({ text }) => text.match(/Task \d+/g) ?? []);
    const saved = await db().admin<{ title: string }>(`select v.data -> 'task' ->> 'title' as title from private.integration_deliveries d join private.integration_events v on v.id = d.event_id order by d.created_at, d.event_id`);
    expect(sent).toEqual(saved.map((row) => row.title));
  });

  it('in one workspace doesn’t hold up another, and a channel gets one message at a time', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.erin, w.wsB, 'slack');
    for (const channel of ['C0ONE', 'C0TWO', 'C0THREE']) await route({ events: ['task.created'], channel });
    ok(await db().query(w.erin, `insert into public.slack_routes (workspace_id, channel_id, channel_name, events) values ($1, 'C0ERIN', 'erin', array['task.created'])`, [w.wsB]));
    await bulk(w.wsA, w.alice, 30);
    await createTask(db(), w.erin, w.wsB);
    const claim = async () => only(ok(await db().query<{ rows: { channel: string }[] }>('service', 'select public.claim_slack_deliveries(1) as rows'))).rows.map((row) => row.channel);
    const claims = [await claim(), await claim(), await claim(), await claim(), await claim()];
    expect(claims[0]).toHaveLength(20);
    expect(claims[1]).toEqual(['C0ERIN']);
    // Each of the three once: the ten that are left for each wait until its first message is out.
    expect(new Set([claims[0]?.[0], claims[2]?.[0], claims[3]?.[0]])).toEqual(new Set(['C0ONE', 'C0TWO', 'C0THREE']));
    expect(claims[4]).toEqual([]);
  });

  it('stops when Slack asks to slow down, and then goes on in the same order', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.erin, w.wsB, 'slack');
    await route({ events: ['task.created'] });
    ok(await db().query(w.erin, `insert into public.slack_routes (workspace_id, channel_id, channel_name, events) values ($1, 'C0ERIN', 'erin', array['task.created'])`, [w.wsB]));
    await bulk(w.wsA, w.alice, 100);
    let allowed = 2;
    const accepted: string[] = [];
    h.providers.on(({ url, fields }) => {
      if (url.pathname !== '/api/chat.postMessage' || fields.channel !== 'C0STUDIO') return undefined;
      if (allowed <= 0) return { json: { ok: false, error: 'ratelimited' } };
      allowed -= 1;
      accepted.push(String(fields.text));
      return undefined;
    });
    expect((await h.run()).slack).toEqual({ delivered: 40, retry: 20, failed: 0, skipped: 0 });
    expect(messages()).toHaveLength(3);
    expect(await db().admin(`select state, tries_left, count(*)::integer as count from private.integration_deliveries where state <> 'delivered' group by 1, 2 order by 1`)).toEqual([
      { state: 'pending', tries_left: 7, count: 40 },
      { state: 'retry', tries_left: 7, count: 20 },
    ]);
    // Being told to wait costs no try, however often it happens.
    allowed = 0;
    for (let i = 0; i < 9; i += 1) {
      await makeDue();
      expect((await h.run()).slack).toEqual({ delivered: 0, retry: 20, failed: 0, skipped: 0 });
    }
    // Still waiting: only the other workspace gets something.
    allowed = 100;
    await createTask(db(), w.erin, w.wsB);
    expect((await h.run()).slack.delivered).toBe(1);
    await makeDue();
    expect((await h.run()).slack.delivered).toBe(60);
    const saved = await db().admin<{ title: string }>(`select v.data -> 'task' ->> 'title' as title from private.integration_deliveries d join private.integration_events v on v.id = d.event_id where d.workspace_id = $1 order by d.created_at, d.event_id`, [w.wsA]);
    expect(accepted.flatMap((text) => text.match(/Task \d+/g) ?? [])).toEqual(saved.map((row) => row.title));
  });

  it('is spread over runs when it is very long', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    for (let i = 0; i < 4; i += 1) await route({ events: ['task.created'], channel: `C0CHANNEL${i}` });
    await bulk(w.wsA, w.alice, 100);
    const first = (await h.run()).slack.delivered;
    expect(first).toBeGreaterThanOrEqual(200);
    expect(first).toBeLessThanOrEqual(300);
    expect((await h.run()).slack.delivered).toBe(400 - first);
  });

  it('for a channel chosen twice goes out one message at a time, each event once', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    const project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
    const routes = [await route({ events: ['task.created'] }), await route({ events: ['task.created'], project })];
    let open = 0;
    let most = 0;
    const fetcher = h.services.fetch;
    h.services.fetch = async (...args) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return fetcher(...args).finally(() => (open -= 1));
    };
    await createTask(db(), w.alice, w.wsA, { title: 'Logo sheet', projectId: project });
    expect((await h.run()).slack.delivered).toBe(2);
    expect(only(messages()).text.split('\n')).toHaveLength(1);
    for (let i = 0; i < 30; i += 1) await createTask(db(), w.alice, w.wsA, { projectId: project });
    expect((await h.run()).slack.delivered).toBe(60);
    expect(most).toBe(1);
    // Also with one free place: what the second choice has waits for the first message.
    await createTask(db(), w.alice, w.wsA, { projectId: project });
    const claim = async () => only(ok(await db().query<{ rows: unknown[] }>('service', 'select public.claim_slack_deliveries(1) as rows'))).rows.length;
    expect([await claim(), await claim()]).toEqual([2, 0]);
    await db().admin('delete from private.integration_deliveries');
    // A closed channel stops both.
    slackAnswers({ json: { ok: false, error: 'is_archived' } });
    await createTask(db(), w.alice, w.wsA, { projectId: project });
    await h.run();
    for (const id of routes) expect(await routeRow(id)).toEqual({ active: false, error_code: 'is_archived' });
  });

  it('for a channel chosen twice never splits an event over two messages', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    const project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
    await route({ events: ['task.created'] });
    await route({ events: ['task.created'], project });
    // One line of its own first, so that the twentieth is the first of a pair.
    await createTask(db(), w.alice, w.wsA, { title: 'Task 0' });
    for (let i = 1; i <= 12; i += 1) await createTask(db(), w.alice, w.wsA, { title: `Task ${i}`, projectId: project });
    await db().admin(`insert into public.tasks (workspace_id, project_id, title, created_by) select $1, $2, 'Task ' || n, $3 from generate_series(13, 40) n`, [w.wsA, project, w.alice.id]);
    expect((await h.run()).slack.delivered).toBe(81);
    const lines = messages().flatMap(({ text }) => text.match(/Task \d+/g) ?? []);
    expect(lines).toHaveLength(41);
    expect(new Set(lines).size).toBe(41);
  });

  it('for people whose link is gone never asks for more than five places', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    for (const user of [w.carol, w.dave]) await h.connect(user, w.wsA, 'slack_link');
    for (let i = 0; i < 12; i += 1) for (const user of [w.carol, w.dave]) await notify(user, 'due_soon');
    await db().admin('delete from public.slack_links where user_id = $1', [w.carol.id]);
    // As when it is unlinked between the claim's own check and the message.
    const rpc = h.services.client.rpc.bind(h.services.client) as (name: string, args: Record<string, unknown>) => unknown;
    const asked: unknown[] = [];
    h.services.client.rpc = ((name: string, args: Record<string, unknown>) => {
      if (name === 'claim_slack_deliveries') asked.push(args.p_limit);
      return rpc(name, args);
    }) as typeof h.services.client.rpc;
    await h.run();
    expect(messages()).toHaveLength(1);
    expect(asked.length).toBeGreaterThan(1);
    for (const limit of asked) expect(limit).toBeGreaterThan(0);
  });

  it('for a channel that is gone is tried once, not message by message', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.created'] });
    await bulk(w.wsA, w.alice, 45);
    slackAnswers({ json: { ok: false, error: 'is_archived' } });
    expect((await h.run()).slack).toEqual({ delivered: 0, retry: 0, failed: 20, skipped: 0 });
    expect(messages()).toHaveLength(1);
    expect(await db().admin('select state, count(*)::integer as count from private.integration_deliveries group by state order by state')).toEqual([
      { state: 'failed', count: 20 },
      { state: 'skipped', count: 25 },
    ]);
  });

  it('isn’t stuck behind a date no calendar has', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await route({ events: ['task.due_date_changed'] });
    for (const due of ['300000-01-01', 'infinity', '2027-02-01']) {
      const id = await createTask(db(), w.alice, w.wsA, { title: `Due ${due}` });
      ok(await db().affected(w.alice, 'update public.tasks set due_date = $2::date where id = $1', [id, due]));
    }
    expect((await h.run()).slack).toEqual({ delivered: 3, retry: 0, failed: 0, skipped: 0 });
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
