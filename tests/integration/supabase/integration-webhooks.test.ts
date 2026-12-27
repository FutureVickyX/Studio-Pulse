/**
 * Phase 4B: outgoing webhooks, from a member's change to the bytes a receiver gets. The worker and
 * the SQL are the real ones; the receiver is a fake behind the `Network` interface.
 */
import { createHmac } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { INTEGRATION_EVENTS } from '../../../packages/database/src/integrations';
import { createSealer } from '../../../server/integrations/crypto';
import { KEY_A, KEY_B, integrationHarness } from '../support/integrations';
import type { IntegrationHarness, ReceivedWebhook } from '../support/integrations';
import { PERMISSION_DENIED, buildWorld, createProject, createTask, fails, ok, only, removeMember, setMemberRole, useDatabase } from './fixtures';
import type { World } from './fixtures';
import type { Outcome, Row, TestUser } from './harness';

const db = useDatabase();
let w: World;
let h: IntegrationHarness;

beforeEach(async () => {
  // Work left over from the test before would be delivered in this one.
  await db().admin('delete from private.integration_events');
  w = await buildWorld(db());
  h = await integrationHarness(db);
});

async function createWebhook(options: { user?: TestUser; workspace?: string; events?: readonly string[]; project?: string | null; url?: string } = {}) {
  const id = crypto.randomUUID();
  const answer = await h.api(options.user ?? w.alice, {
    action: 'create_webhook',
    workspaceId: options.workspace ?? w.wsA,
    id,
    name: 'Our server',
    url: options.url ?? 'https://hooks.example.com/studio?team=1',
    events: options.events ?? INTEGRATION_EVENTS,
    projectId: options.project ?? null,
  });
  return { id, status: answer.status, secret: answer.body.secret as string, error: answer.body.error as { code: string; message: string } | undefined };
}

const update = (user: TestUser, sql: string, params: unknown[]) => db().affected(user, sql, params);
const bodies = () => h.internet.received.map((request) => JSON.parse(request.body) as { type: string; data: Record<string, any>; workspaceId: string; timestamp: string });
const kinds = () => bodies().map((body) => body.type);
/** Runs until nothing is due. */
async function deliver(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    const { webhooks } = await h.run();
    if (webhooks.delivered + webhooks.failed + webhooks.skipped === 0) return;
  }
}
const makeDue = () => db().admin(`update private.integration_deliveries set run_after = now() where state = 'retry'`);
const endpoint = async (id: string) => only(await db().admin<{ active: boolean; failure_count: number; paused_reason: string | null }>('select active, failure_count, paused_reason from public.webhook_endpoints where id = $1', [id]));
interface HistoryRow { id: string; eventId: string; kind: string; title: string | null; state: string; attempts: number; status: number | null; error: string | null }
async function history(user: TestUser, id: string): Promise<Outcome<HistoryRow[]>> {
  const outcome = await db().query<{ rows: HistoryRow[] } & Row>(user, 'select public.integration_delivery_history(p_endpoint_id => $1) as rows', [id]);
  return outcome.ok ? { ok: true, value: only(outcome.value).rows } : outcome;
}

/** Verifies the way a receiver does, from the published Standard Webhooks rules. */
function verifies(request: ReceivedWebhook | undefined, secret: string): boolean {
  if (!request) return false;
  const signed = `${request.headers['webhook-id']}.${request.headers['webhook-timestamp']}.${request.body}`;
  const expected = createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(signed).digest('base64');
  return (request.headers['webhook-signature'] ?? '').split(' ').includes(`v1,${expected}`);
}

describe('events', () => {
  it('announces each kind of change to a task once, with what a receiver needs', async () => {
    await createWebhook();
    const project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
    const task = await createTask(db(), w.bob, w.wsA, { title: 'Logo sheet', projectId: project, assigneeId: w.carol.id });
    ok(await update(w.carol, `update public.tasks set status = 'in_progress' where id = $1`, [task]));
    ok(await update(w.carol, `update public.tasks set due_date = '2027-01-15' where id = $1`, [task]));
    ok(await update(w.carol, `update public.tasks set title = 'Logo sheets' where id = $1`, [task]));
    ok(await update(w.carol, `update public.tasks set status = 'done' where id = $1`, [task]));
    ok(await update(w.alice, 'delete from public.tasks where id = $1', [task]));
    await deliver();

    expect(kinds().sort()).toEqual(
      ['project.created', 'task.created', 'task.assigned', 'task.status_changed', 'task.due_date_changed', 'task.completed', 'task.deleted'].sort(),
    );
    const created = bodies().find((body) => body.type === 'task.created');
    expect(created).toMatchObject({
      workspaceId: w.wsA,
      data: {
        task: { id: task, title: 'Logo sheet', assignee: { id: w.carol.id, name: 'Carol' } },
        project: { id: project, name: 'Rebrand' },
        actor: { id: w.bob.id, name: 'Bob' },
      },
    });
    expect(bodies().find((body) => body.type === 'task.due_date_changed')?.data.change).toEqual({ from: null, to: '2027-01-15' });
    expect(bodies().find((body) => body.type === 'task.deleted')?.data.task.title).toBe('Logo sheets');
    // Nobody's address is sent out.
    expect(JSON.stringify(bodies())).not.toContain('@');
  });

  it('announces projects, milestones and deliverables, and never an internal note', async () => {
    await createWebhook();
    const project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
    const milestone = only(ok(await db().query<{ id: string }>(w.alice, `insert into public.project_milestones (workspace_id, project_id, title, internal_notes) values ($1, $2, 'First draft', 'CLIENT IS LATE PAYING') returning id`, [w.wsA, project]))).id;
    const deliverable = only(ok(await db().query<{ id: string }>(w.alice, `insert into public.project_deliverables (workspace_id, project_id, title) values ($1, $2, 'Logo files') returning id`, [w.wsA, project]))).id;
    ok(await update(w.alice, `update public.project_milestones set target_date = '2027-02-01' where id = $1`, [milestone]));
    ok(await update(w.alice, `update public.project_milestones set status = 'completed' where id = $1`, [milestone]));
    ok(await update(w.alice, `update public.project_deliverables set status = 'delivered' where id = $1`, [deliverable]));
    ok(await update(w.alice, `update public.projects set status = 'on_hold' where id = $1`, [project]));
    await deliver();
    for (const kind of kinds()) expect(INTEGRATION_EVENTS as readonly string[]).toContain(kind);
    expect(new Set(kinds())).toEqual(new Set(['project.created', 'project.status_changed', 'milestone.created', 'milestone.rescheduled', 'milestone.status_changed', 'deliverable.created', 'deliverable.status_changed']));
    expect(JSON.stringify(bodies())).not.toContain('LATE');
  });

  it('sends only the kinds and the project that were chosen', async () => {
    const [mine, other] = [await createProject(db(), w.alice, w.wsA, 'Mine'), await createProject(db(), w.alice, w.wsA, 'Other')];
    await createWebhook({ events: ['task.created'], project: mine });
    const wanted = await createTask(db(), w.alice, w.wsA, { projectId: mine, assigneeId: w.carol.id });
    await createTask(db(), w.alice, w.wsA, { projectId: other });
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    expect(bodies().map((body) => [body.type, body.data.task.id])).toEqual([['task.created', wanted]]);
  });

  it('stays inside its workspace', async () => {
    await createWebhook({ user: w.erin, workspace: w.wsB, url: 'https://b.example.com/' });
    await createTask(db(), w.alice, w.wsA, { title: 'Private to A' });
    await deliver();
    expect(h.internet.received).toEqual([]);
    // A project of another workspace can't be chosen either.
    const foreign = await createProject(db(), w.alice, w.wsA);
    expect((await createWebhook({ user: w.erin, workspace: w.wsB, project: foreign })).status).toBeGreaterThanOrEqual(400);
  });

  it('records nothing while no one is listening', async () => {
    await createTask(db(), w.alice, w.wsA);
    expect(await db().admin('select 1 from private.integration_events where workspace_id = $1', [w.wsA])).toEqual([]);
  });

  it('cannot fail a member’s save', async () => {
    await createWebhook();
    await db().admin('alter table private.integration_events add constraint broken check (false) not valid');
    try {
      const task = await createTask(db(), w.carol, w.wsA, { title: 'Still saved' });
      expect(await db().admin('select 1 from public.tasks where id = $1', [task])).toHaveLength(1);
    } finally {
      await db().admin('alter table private.integration_events drop constraint broken');
    }
  });
});

describe('signing', () => {
  it('signs every request so the receiver can verify it with the secret it was given', async () => {
    const { secret } = await createWebhook({ events: ['task.created'] });
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    const [request] = h.internet.received;
    expect(verifies(request, secret)).toBe(true);
    expect(verifies(request && { ...request, body: request.body.replace('Task', 'Tusk') }, secret)).toBe(false);
    expect(verifies(request && { ...request, headers: { ...request.headers, 'webhook-timestamp': '1' } }, secret)).toBe(false);
    expect(Math.abs(Number(request?.headers['webhook-timestamp']) - Date.now() / 1000)).toBeLessThan(120);
  });

  it('shows the secret once and stores it only encrypted', async () => {
    const { id, secret } = await createWebhook();
    expect(JSON.stringify(await db().admin('select * from private.webhook_secrets where endpoint_id = $1', [id]))).not.toContain(secret.slice(6));
    fails(await db().query(w.alice, 'select * from private.webhook_secrets'), '42501', PERMISSION_DENIED);
    expect(JSON.stringify(ok(await db().query(w.alice, 'select * from public.webhook_endpoints where id = $1', [id])))).not.toMatch(/whsec|secret/);
    expect(h.logged()).not.toContain('whsec');
  });

  it('signs with the old and the new secret for a day after a change', async () => {
    const { id, secret } = await createWebhook({ events: ['task.created'] });
    const next = (await h.api(w.bob, { action: 'rotate_webhook', endpointId: id })).body.secret as string;
    expect(next).not.toBe(secret);
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    expect([verifies(h.internet.received[0], secret), verifies(h.internet.received[0], next)]).toEqual([true, true]);
    await db().admin(`update private.webhook_secrets set previous_until = now() where endpoint_id = $1`, [id]);
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    expect([verifies(h.internet.received[1], secret), verifies(h.internet.received[1], next)]).toEqual([false, true]);
  });

  it('keeps signing through a change of the encryption key, and waits when the key is wrong', async () => {
    const { secret } = await createWebhook({ events: ['task.created'] });
    h.services.sealer = await createSealer(KEY_B);
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).webhooks.retry).toBe(1);
    expect(h.internet.received).toEqual([]);
    h.services.sealer = await createSealer(KEY_B, KEY_A);
    await makeDue();
    await deliver();
    h.services.sealer = await createSealer(KEY_B);
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    expect(h.internet.received.map((request) => verifies(request, secret))).toEqual([true, true]);
  });

  it('works again with a new secret when the encryption key is lost', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    h.services.sealer = await createSealer(KEY_B);
    const next = (await h.api(w.bob, { action: 'rotate_webhook', endpointId: id })).body.secret as string;
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).webhooks.delivered).toBe(1);
    expect(verifies(h.internet.received[0], next)).toBe(true);
  });

  it('a test moves a paused webhook to a new encryption key', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    ok(await update(w.alice, 'update public.webhook_endpoints set active = false where id = $1', [id]));
    h.services.sealer = await createSealer(KEY_B, KEY_A);
    expect((await h.api(w.alice, { action: 'test_webhook', endpointId: id })).body).toMatchObject({ delivered: true });
    h.services.sealer = await createSealer(KEY_B);
    expect((await h.api(w.alice, { action: 'test_webhook', endpointId: id })).body).toMatchObject({ delivered: true });
  });
});

describe('retries', () => {
  it('repeats the same ID and the same body until it is accepted, then stops', async () => {
    await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    h.internet.answer = 'HTTP/1.1 500 Oops\r\n\r\n';
    expect((await h.run()).webhooks).toMatchObject({ retry: 1, delivered: 0 });
    // Not due again yet.
    expect((await h.run()).webhooks).toMatchObject({ retry: 0, delivered: 0 });
    await makeDue();
    h.internet.answer = 'HTTP/1.1 204 No Content\r\n\r\n';
    expect((await h.run()).webhooks.delivered).toBe(1);
    await makeDue();
    await h.run();
    const [a, b] = h.internet.received;
    expect(h.internet.received).toHaveLength(2);
    expect(a?.headers['webhook-id']).toBe(b?.headers['webhook-id']);
    expect(a?.body).toBe(b?.body);
  });

  it('waits longer each time, at least as long as the receiver asked, and gives up after seven tries', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    const waits: number[] = [];
    h.internet.answer = 'HTTP/1.1 503 Busy\r\nRetry-After: 600\r\n\r\n';
    for (let attempt = 1; attempt <= 7; attempt += 1) {
      await makeDue();
      await h.run();
      const row = only(await db().admin<{ wait: number; state: string }>(`select round(extract(epoch from run_after - now()))::int as wait, state from private.integration_deliveries where endpoint_id = $1`, [id]));
      if (row.state === 'retry') waits.push(Math.round(row.wait / 60));
      else expect([attempt, row.state]).toEqual([7, 'failed']);
    }
    expect(waits).toEqual([10, 10, 30, 120, 360, 720]);
    expect(h.internet.received).toHaveLength(7);
    expect(ok(await history(w.alice, id))).toMatchObject([{ state: 'failed', attempts: 7, status: 503, error: 'http_error' }]);
  });

  it('is claimed by one run at a time, and taken over when that run dies', async () => {
    await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    const claim = async () => only(ok(await db().query<{ rows: { id: string; token: string; eventId: string }[] }>('service', 'select public.claim_webhook_deliveries() as rows'))).rows;
    const [first] = await claim();
    expect(await claim()).toEqual([]);
    await db().admin(`update private.integration_deliveries set lease_until = now() where id = $1`, [first?.id]);
    const [second] = await claim();
    expect([second?.id, second?.eventId]).toEqual([first?.id, first?.eventId]);
    // The run that lost its claim can't overwrite the result.
    fails(await db().query('service', `select public.finish_integration_delivery($1, $2, 'failed')`, [first?.id, first?.token]), '40001');
    ok(await db().query('service', `select public.finish_integration_delivery($1, $2, 'delivered', 200)`, [second?.id, second?.token]));
    fails(await db().query('service', `select public.finish_integration_delivery($1, $2, 'retry')`, [second?.id, second?.token]), '40001');
  });

  it('ends what a dead run left behind for a webhook that was paused since', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    ok(await db().query('service', 'select public.claim_webhook_deliveries()'));
    ok(await update(w.alice, 'update public.webhook_endpoints set active = false where id = $1', [id]));
    // Its lease isn't over yet: the run may still be sending it.
    await h.run();
    expect(ok(await history(w.alice, id))).toMatchObject([{ state: 'processing' }]);
    await db().admin('update private.integration_deliveries set lease_until = now() where endpoint_id = $1', [id]);
    await h.run();
    expect(ok(await history(w.alice, id))).toMatchObject([{ state: 'skipped', error: 'paused' }]);
    ok(await update(w.alice, 'update public.webhook_endpoints set active = true where id = $1', [id]));
    await h.run();
    expect(h.internet.received).toEqual([]);
  });

  it('one webhook that hangs doesn’t hold up another', async () => {
    await createWebhook({ events: ['task.created'], url: 'https://slow.example.com/' });
    await createWebhook({ events: ['task.created'], url: 'https://quick.example.com/' });
    h.internet.addresses['slow.example.com'] = [];
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).webhooks).toMatchObject({ delivered: 1, retry: 1 });
    expect(h.internet.received.map((request) => request.host)).toEqual(['quick.example.com']);
  });

  it('doesn’t follow a redirect', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    h.internet.answer = 'HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\r\n\r\n';
    await createTask(db(), w.alice, w.wsA);
    await h.run();
    expect(h.internet.received).toHaveLength(1);
    expect(ok(await history(w.alice, id))).toMatchObject([{ state: 'retry', status: 302, error: 'redirect' }]);
  });
});

describe('a backlog', () => {
  const claim = async (limit: number) =>
    only(ok(await db().query<{ rows: { id: string; workspaceId: string; endpointId: string }[] }>('service', 'select public.claim_webhook_deliveries($1) as rows', [limit]))).rows;
  const manyTasks = (count: number) =>
    db().admin(`insert into public.tasks (workspace_id, title, created_by) select $1, 'Task ' || n, $2 from generate_series(1, $3::integer) n`, [w.wsA, w.alice.id, count]);

  it('goes out in one run, at most five at a time to one address', async () => {
    await createWebhook({ events: ['task.created'] });
    await manyTasks(60);
    let open = 0;
    let most = 0;
    const connect = h.internet.connect.bind(h.internet);
    h.internet.connect = async (address, host) => {
      open += 1;
      most = Math.max(most, open);
      // Long enough for requests to overlap.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const connection = await connect(address, host);
      return { ...connection, close: () => void (open -= 1) };
    };
    expect((await h.run()).webhooks).toEqual({ delivered: 60, retry: 0, failed: 0, skipped: 0 });
    expect(new Set(h.internet.received.map((request) => request.headers['webhook-id'])).size).toBe(60);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(5);
  });

  it('in one workspace doesn’t hold up another workspace, or that workspace’s other webhooks', async () => {
    const busy = [];
    for (let i = 0; i < 4; i += 1) busy.push((await createWebhook({ events: ['task.created'] })).id);
    await manyTasks(30);
    const quiet = (await createWebhook({ events: ['task.deleted'] })).id;
    ok(await update(w.alice, `delete from public.tasks where title = 'Task 1'`, []));
    const other = await createWebhook({ user: w.erin, workspace: w.wsB, events: ['task.created'] });
    await createTask(db(), w.erin, w.wsB);
    // One place at a time, as when everything else is busy: the other workspace is second in line.
    expect((await claim(1))[0]?.workspaceId).toBe(w.wsA);
    expect((await claim(1))[0]?.endpointId).toBe(other.id);
    const next = [...(await claim(2)), ...(await claim(2))].map((row) => row.endpointId);
    expect(new Set(next).size).toBe(4);
    expect(next).toContain(quiet);
    expect(busy).toHaveLength(4);
  });

  it('stops at the end of the run, and what is left keeps all its tries', async () => {
    await createWebhook({ events: ['task.created'] });
    await manyTasks(30);
    let late = false;
    h.services.now = () => Date.now() + (late ? 60_000 : 0);
    const resolve = h.internet.resolve.bind(h.internet);
    h.internet.resolve = async (host, type) => {
      late = true;
      return resolve(host, type);
    };
    const { webhooks } = await h.run();
    expect(webhooks.delivered).toBeGreaterThan(0);
    expect(webhooks.delivered).toBeLessThanOrEqual(10);
    expect(await db().admin(`select distinct state, tries_left from private.integration_deliveries where workspace_id = $1 and state <> 'delivered'`, [w.wsA])).toEqual([{ state: 'pending', tries_left: 7 }]);
  });
});

describe('pausing', () => {
  it('pauses a webhook that says it is gone', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    h.internet.answer = 'HTTP/1.1 410 Gone\r\n\r\n';
    await createTask(db(), w.alice, w.wsA);
    await h.run();
    expect(await endpoint(id)).toMatchObject({ active: false, paused_reason: 'gone' });
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).webhooks).toEqual({ delivered: 0, retry: 0, failed: 0, skipped: 0 });
    // Resuming starts clean, and what happened meanwhile isn't sent late.
    h.internet.answer = 'HTTP/1.1 200 OK\r\n\r\n';
    ok(await update(w.bob, 'update public.webhook_endpoints set active = true where id = $1', [id]));
    expect(await endpoint(id)).toEqual({ active: true, failure_count: 0, paused_reason: null });
    await createTask(db(), w.alice, w.wsA);
    expect((await h.run()).webhooks.delivered).toBe(1);
  });

  it('pauses after three deliveries in a row used up their tries, and skips what was waiting', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    h.internet.answer = null;
    for (let i = 0; i < 3; i += 1) {
      await createTask(db(), w.alice, w.wsA);
      await db().admin(`update private.integration_deliveries set tries_left = 1 where endpoint_id = $1 and state = 'pending'`, [id]);
    }
    const waiting = await createTask(db(), w.alice, w.wsA);
    await db().admin(`update private.integration_deliveries set run_after = now() + interval '1 hour' where event_id in (select id from private.integration_events where subject_id = $1)`, [waiting]);
    await h.run();
    expect(await endpoint(id)).toEqual({ active: false, failure_count: 3, paused_reason: 'failing' });
    expect(ok(await history(w.alice, id)).map((row) => row.state).sort()).toEqual(['failed', 'failed', 'failed', 'skipped']);
  });
});

describe('a destination that isn’t public', () => {
  it('is refused when it is typed', async () => {
    for (const url of ['http://hooks.example.com/', 'https://localhost/', 'https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://169.254.169.254/latest', 'https://api.internal/', 'https://user:pass@example.com/', 'https://example.com:8443/', 'ftp://example.com']) {
      const { status, error } = await createWebhook({ url });
      expect([status, error?.code], url).toEqual([400, 'invalid_url']);
    }
    // The database holds the same line for a change made without the Edge function.
    const { id } = await createWebhook();
    for (const url of ['https://127.0.0.1/', 'http://example.com/', 'https://localhost/', 'https://a.example.com:22/', 'https://a@b.example.com/', 'https://metadata.google.internal/']) {
      fails(await update(w.alice, 'update public.webhook_endpoints set url = $2 where id = $1', [id, url]), '23514');
    }
  });

  it('is refused when the name points inside, even once and even beside a public address', async () => {
    const { id } = await createWebhook({ events: ['task.created'], url: 'https://rebind.example.com/' });
    for (const addresses of [['10.0.0.5'], ['93.184.215.14', '169.254.169.254'], ['93.184.215.14', '::1'], ['::ffff:127.0.0.1']]) {
      h.internet.addresses['rebind.example.com'] = addresses;
      await createTask(db(), w.alice, w.wsA);
      expect((await h.run()).webhooks.failed, addresses.join()).toBe(1);
      await db().admin('update public.webhook_endpoints set failure_count = 0 where id = $1', [id]);
    }
    expect(h.internet.received).toEqual([]);
    expect(ok(await history(w.alice, id))[0]).toMatchObject({ state: 'failed', error: 'blocked_destination', attempts: 1 });
  });
});

describe('testing and resending', () => {
  it('sends a test at once, also while paused, without counting against the webhook', async () => {
    const { id } = await createWebhook();
    ok(await update(w.alice, 'update public.webhook_endpoints set active = false where id = $1', [id]));
    expect((await h.api(w.alice, { action: 'test_webhook', endpointId: id })).body).toEqual({ delivered: true, status: 200, error: null });
    expect(kinds()).toEqual(['webhook.test']);
    h.internet.answer = 'HTTP/1.1 404 Not Found\r\n\r\n';
    expect((await h.api(w.alice, { action: 'test_webhook', endpointId: id })).body).toEqual({ delivered: false, status: 404, error: 'http_error' });
    expect((await endpoint(id)).failure_count).toBe(0);
    await makeDue();
    await h.run();
    expect(h.internet.received).toHaveLength(2);
    for (let i = 0; i < 3; i += 1) await h.api(w.alice, { action: 'test_webhook', endpointId: id });
    expect((await h.api(w.alice, { action: 'test_webhook', endpointId: id })).body.error.code).toBe('54000');
  });

  it('sends a delivery again under the same ID', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    const row = only(ok(await history(w.bob, id)));
    ok(await db().query(w.bob, 'select public.resend_webhook_delivery($1)', [row.id]));
    fails(await db().query(w.bob, 'select public.resend_webhook_delivery($1)', [row.id]), '22023', /still being sent/);
    await deliver();
    expect(new Set(h.internet.received.map((request) => request.headers['webhook-id']))).toEqual(new Set([row.eventId]));
    expect(h.internet.received).toHaveLength(2);
    ok(await update(w.alice, 'update public.webhook_endpoints set active = false where id = $1', [id]));
    fails(await db().query(w.bob, 'select public.resend_webhook_delivery($1)', [row.id]), '22023', /resume this webhook/);
  });
});

describe('who manages webhooks', () => {
  it('belong to the workspace, like Slack channels, and go on without who added them', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await createWebhook({ user: w.bob, events: ['task.created'] });
    ok(await db().query(w.bob, `insert into public.slack_routes (workspace_id, channel_id, channel_name, events) values ($1, 'C0STUDIO', 'studio', array['task.created'])`, [w.wsA]));
    for (const leave of [
      async () => void ok(await setMemberRole(db(), w.alice, w.wsA, w.bob, 'member')),
      async () => void ok(await removeMember(db(), w.alice, w.wsA, w.bob)),
      () => db().deleteUser(w.bob),
    ]) {
      await leave();
      await createTask(db(), w.alice, w.wsA);
      const run = await h.run();
      expect([run.webhooks.delivered, run.slack.delivered]).toEqual([1, 1]);
    }
  });

  it('owners and admins only, checked on the server and by row-level security', async () => {
    const { id } = await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    const delivery = only(ok(await history(w.alice, id))).id;
    for (const user of [w.carol, w.gina, w.erin, w.mallory]) {
      const label = user.label;
      expect((await createWebhook({ user })).status, label).toBe(403);
      for (const action of ['rotate_webhook', 'test_webhook']) expect((await h.api(user, { action, endpointId: id })).status, `${label} ${action}`).toBe(403);
      expect(ok(await db().query(user, 'select id from public.webhook_endpoints where id = $1', [id])), label).toEqual([]);
      expect(ok(await update(user, `update public.webhook_endpoints set url = 'https://evil.example.com/' where id = $1`, [id])), label).toBe(0);
      expect(ok(await update(user, 'delete from public.webhook_endpoints where id = $1', [id])), label).toBe(0);
      fails(await history(user, id), '42501');
      fails(await db().query(user, 'select public.resend_webhook_delivery($1)', [delivery]), '42501');
    }
    // Nobody can add one directly: it would have no signing secret.
    fails(await update(w.alice, `insert into public.webhook_endpoints (workspace_id, name, url, events) values ($1, 'x', 'https://a.example.com/', array['task.created'])`, [w.wsA]), '42501', PERMISSION_DENIED);
    fails(await update(w.alice, 'update public.webhook_endpoints set workspace_id = $2 where id = $1', [id, w.wsB]), '42501', PERMISSION_DENIED);
    // Losing the role ends it at once.
    ok(await setMemberRole(db(), w.alice, w.wsA, w.bob, 'member'));
    expect((await h.api(w.bob, { action: 'rotate_webhook', endpointId: id })).status).toBe(403);
    expect(ok(await db().query(w.bob, 'select id from public.webhook_endpoints'))).toEqual([]);
  });

  it('validates what an admin saves', async () => {
    const { id } = await createWebhook();
    expect((await createWebhook({ events: [] })).status).toBe(400);
    expect((await createWebhook({ events: ['task.exploded'] })).status).toBe(400);
    fails(await update(w.alice, `update public.webhook_endpoints set events = array['webhook.test'] where id = $1`, [id]), '23514');
    fails(await update(w.alice, `update public.webhook_endpoints set name = ' ' where id = $1`, [id]), '23514');
    for (let i = 1; i < 20; i += 1) expect((await createWebhook()).status).toBe(200);
    expect((await createWebhook()).error?.code).toBe('54000');
  });
});

describe('the worker', () => {
  it('runs only for the scheduler’s key', async () => {
    const { createIntegrationWorker } = await import('../../../server/integrations/worker');
    const worker = createIntegrationWorker(async () => h.services);
    const call = (method: string, key?: string) => worker(new Request('https://project.supabase.co/functions/v1/integration-worker', { method, headers: key ? { Authorization: `Bearer ${key}` } : {} }));
    expect((await call('GET')).status).toBe(405);
    for (const key of [undefined, 'x', 'b'.repeat(64), 'sb_publishable_x']) expect((await call('POST', key)).status, key).toBe(401);
  });

  it('logs counts only', async () => {
    await createWebhook({ url: 'https://secret-host.example.com/path' });
    await createTask(db(), w.alice, w.wsA, { title: 'Confidential title' });
    await deliver();
    expect(h.logged()).toContain('integration_run');
    for (const word of ['secret-host', 'Confidential', w.wsA, 'Alice']) expect(h.logged()).not.toContain(word);
  });

  it('forgets events after thirty days, but not one that is still waiting', async () => {
    await createWebhook({ events: ['task.created'] });
    await createTask(db(), w.alice, w.wsA);
    await deliver();
    await createTask(db(), w.alice, w.wsA);
    await db().admin(`update private.integration_deliveries set run_after = now() + interval '1 hour' where state = 'pending'`);
    await db().admin(`update private.integration_events set created_at = now() - interval '31 days'`);
    await h.run();
    expect(await db().admin('select 1 from private.integration_events')).toHaveLength(1);
  });
});
