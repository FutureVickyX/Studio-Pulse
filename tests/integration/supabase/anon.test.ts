/**
 * The anonymous key (no user session) can read or write nothing in `public` and call no RPC
 * except `read_shared_project_report`, which returns null for a token that is not a live share
 * link; a request that carries the `authenticated` role without a user id cannot act either.
 */

import { beforeAll, describe, expect, it } from 'vitest';

import {
  DEVICE_ID,
  PERMISSION_DENIED,
  buildWorld,
  createNote,
  createProject,
  createTask,
  entry,
  fails,
  invite,
  ok,
  sync,
  useDatabase,
} from './fixtures';
import type { World } from './fixtures';

const db = useDatabase();

/** Every table in `public`; the privilege suite asserts this list is complete. */
const TABLES = [
  'calendar_sync_settings',
  'figma_files',
  'integration_connections',
  'slack_links',
  'slack_routes',
  'webhook_endpoints',
  'live_activity',
  'notifications', 'notification_preferences', 'workspace_automation_settings',
  'notes',
  'profiles',
  'project_activity',
  'project_deliverable_items',
  'project_deliverable_tasks',
  'project_deliverables',
  'project_milestone_tasks',
  'project_milestones',
  'project_report_links',
  'project_reports',
  'project_resources',
  'projects',
  'task_comments',
  'task_subtasks',
  'tasks',
  'time_entries',
  'workspace_invitations',
  'workspace_members',
  'workspaces',
] as const;

/** Every function in `public` with arguments a client could pass. */
const RPC_CALLS: ReadonlyArray<[string, string, (world: World) => unknown[]]> = [
  ['automation_outcomes','select public.automation_outcomes($1)',w=>[w.wsA]],
  ['claim_automation_jobs','select public.claim_automation_jobs(10)',()=>[]],
  ['plan_automation_jobs','select public.plan_automation_jobs(10)',()=>[]],
  ['authorize_automation_worker','select public.authorize_automation_worker($1)',()=>['untrusted']],
  ['finish_automation_job','select public.finish_automation_job(null,null,null)',()=>[]],
  ['fail_automation_job',"select public.fail_automation_job(null,null,'network')",()=>[]],
  ['set_live_activity', 'select public.set_live_activity($1, gen_random_uuid(), null, false)', (w) => [w.wsA]],
  ['create_workspace', `select public.create_workspace($1)`, () => ['Anon studio']],
  [
    'create_invitation',
    `select public.create_invitation($1, $2, 'member')`,
    (w) => [w.wsA, 'anon@example.test'],
  ],
  ['accept_invitation', `select public.accept_invitation($1)`, () => ['0'.repeat(64)]],
  ['enter_invitation_code', `select public.enter_invitation_code($1)`, () => ['000000']],
  ['join_workspace', `select public.join_workspace()`, () => []],
  ['revoke_invitation', `select public.revoke_invitation($1)`, () => [DEVICE_ID]],
  [
    'set_member_role',
    `select public.set_member_role($1, $2, 'owner')`,
    (w) => [w.wsA, w.carol.id],
  ],
  ['remove_member', `select public.remove_member($1, $2)`, (w) => [w.wsA, w.alice.id]],
  [
    'set_time_entry_visibility',
    `select public.set_time_entry_visibility($1, 'admins')`,
    (w) => [w.wsA],
  ],
  ['my_workspaces', `select * from public.my_workspaces()`, () => []],
  [
    'set_time_entry_attribution',
    `select public.set_time_entry_attribution($1::uuid[], null, null)`,
    () => [[]],
  ],
  [
    'sync_time_entries',
    `select * from public.sync_time_entries($1, $2::jsonb)`,
    (w) => [w.wsA, JSON.stringify([entry()])],
  ],
  [
    'analytics_time_summary',
    `select * from public.analytics_time_summary($1, '2026-10-16', 'UTC')`,
    (w) => [w.wsA],
  ],
  ['reorder_project_milestones', 'select public.reorder_project_milestones($1, $2::uuid[])', () => [DEVICE_ID, []]],
  ['preview_project_report', "select public.preview_project_report($1, '{}'::jsonb)", () => [DEVICE_ID]],
  [
    'publish_project_report',
    "select public.publish_project_report($1, '{}'::jsonb, '{}'::jsonb, $1)",
    () => [DEVICE_ID],
  ],
  [
    'create_project_report_link',
    "select * from public.create_project_report_link($1, now() + interval '1 day')",
    () => [DEVICE_ID],
  ],
  ['revoke_project_report_link', 'select public.revoke_project_report_link($1)', () => [DEVICE_ID]],
  // Phase 4B.
  ['integration_delivery_history', `select public.integration_delivery_history(gen_random_uuid(), gen_random_uuid())`, () => []],
  ['resend_webhook_delivery', `select public.resend_webhook_delivery(gen_random_uuid())`, () => []],
  ['begin_integration_authorization', 
    `select public.begin_integration_authorization(gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')`, () => [],
  ],
  ['take_integration_authorization', `select public.take_integration_authorization(gen_random_uuid(), 'x')`, () => []],
  ['save_integration_connection', 
    `select public.save_integration_connection(gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x', now(), 'x', 'x')`, () => [],
  ],
  ['link_slack_member', `select public.link_slack_member(gen_random_uuid(), gen_random_uuid(), 'x', 'x')`, () => []],
  ['find_integration_connection', `select public.find_integration_connection(gen_random_uuid(), gen_random_uuid(), 'x')`, () => []],
  ['disconnect_integration', `select public.disconnect_integration(gen_random_uuid(), gen_random_uuid(), 'x')`, () => []],
  ['read_integration_token', `select public.read_integration_token(gen_random_uuid(), false)`, () => []],
  ['store_integration_token', `select public.store_integration_token(gen_random_uuid(), gen_random_uuid(), 'x', now())`, () => []],
  ['fail_integration_connection', `select public.fail_integration_connection(gen_random_uuid(), 'x', 'x')`, () => []],
  ['reseal_integration_secret', `select public.reseal_integration_secret('x', gen_random_uuid(), 'x', 'x')`, () => []],
  ['claim_integration_revocations', `select public.claim_integration_revocations(1)`, () => []],
  ['finish_integration_revocation', `select public.finish_integration_revocation(gen_random_uuid())`, () => []],
  ['create_webhook_endpoint', 
    `select public.create_webhook_endpoint(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x', array['task.created'], gen_random_uuid(), 'x')`, () => [],
  ],
  ['rotate_webhook_secret', `select public.rotate_webhook_secret(gen_random_uuid(), gen_random_uuid(), 'x')`, () => []],
  ['queue_webhook_test', `select public.queue_webhook_test(gen_random_uuid(), gen_random_uuid())`, () => []],
  ['claim_webhook_deliveries', `select public.claim_webhook_deliveries(1, gen_random_uuid())`, () => []],
  ['claim_slack_deliveries', `select public.claim_slack_deliveries(1)`, () => []],
  ['finish_integration_delivery', 
    `select public.finish_integration_delivery(gen_random_uuid(), gen_random_uuid(), 'x', 1, 'x', 1)`, () => [],
  ],
  ['pause_slack_route', `select public.pause_slack_route(gen_random_uuid(), 'x')`, () => []],
  ['find_slack_route', `select public.find_slack_route(gen_random_uuid(), gen_random_uuid())`, () => []],
  ['claim_calendar_syncs', `select public.claim_calendar_syncs(1)`, () => []],
  ['calendar_sync_plan', `select public.calendar_sync_plan(gen_random_uuid(), gen_random_uuid(), 1)`, () => []],
  ['record_calendar_event', 
    `select public.record_calendar_event(gen_random_uuid(), gen_random_uuid(), 'x', gen_random_uuid(), 1, 'x')`, () => [],
  ],
  ['set_sync_calendar', `select public.set_sync_calendar(gen_random_uuid(), gen_random_uuid(), 'x')`, () => []],
  ['finish_calendar_sync', 
    `select public.finish_calendar_sync(gen_random_uuid(), gen_random_uuid(), 'x', 1, false)`, () => [],
  ],
  ['find_figma_resource', `select public.find_figma_resource(gen_random_uuid(), gen_random_uuid())`, () => []],
  ['save_figma_file', 
    `select public.save_figma_file(gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x', 'x', now())`, () => [],
  ],
  ['mark_figma_file_unavailable', `select public.mark_figma_file_unavailable(gen_random_uuid(), gen_random_uuid(), 'x')`, () => []],
  ['claim_figma_refreshes', `select public.claim_figma_refreshes(1)`, () => []],
  ['purge_integrations', `select public.purge_integrations()`, () => []],
  // The RLS helpers live in `private` (migration 5/5); anon has no USAGE on that schema.
  ['is_workspace_member', `select private.is_workspace_member($1)`, (w) => [w.wsA]],
  [
    'has_workspace_role',
    `select private.has_workspace_role($1, array['owner']::public.workspace_role[])`,
    (w) => [w.wsA],
  ],
  ['is_active_member', `select private.is_active_member($1, $2)`, (w) => [w.wsA, w.alice.id]],
  ['shares_workspace_with', `select private.shares_workspace_with($1)`, (w) => [w.alice.id]],
  ['can_edit_project', `select private.can_edit_project($1)`, () => [DEVICE_ID]],
  ['build_project_report', `select private.build_project_report($1, '{}'::jsonb)`, () => [DEVICE_ID]],
];

let world: World;

beforeAll(async () => {
  world = await buildWorld(db());
  // Populate every table so "nothing visible" is meaningful.
  const project = await createProject(db(), world.alice, world.wsA);
  await createTask(db(), world.carol, world.wsA, { projectId: project });
  await createNote(db(), world.carol, world.wsA, 'workspace');
  ok(await invite(db(), world.alice, world.wsA, 'pending@example.test', 'member'));
  ok(await sync(db(), world.carol, world.wsA, [entry()]));
});

describe('anon key', () => {
  it.each(TABLES)('cannot select from %s', async (table) => {
    fails(await db().query('anon', `select * from public.${table}`), '42501', PERMISSION_DENIED);
    fails(
      await db().query('anon', `select count(*) from public.${table}`),
      '42501',
      PERMISSION_DENIED,
    );
  });

  it.each(TABLES)('cannot insert into, update or delete from %s', async (table) => {
    fails(
      await db().query('anon', `insert into public.${table} default values`),
      '42501',
      PERMISSION_DENIED,
    );
    const column =
      table === 'workspace_members'
        ? 'role'
        : ['live_activity', 'notification_preferences', 'workspace_automation_settings', 'slack_links', 'calendar_sync_settings', 'figma_files'].includes(table)
          ? 'workspace_id'
          : table === 'project_milestone_tasks' || table === 'project_deliverable_tasks'
            ? 'task_id'
            : 'id';
    fails(
      await db().query('anon', `update public.${table} set ${column} = ${column}`),
      '42501',
      PERMISSION_DENIED,
    );
    fails(await db().query('anon', `delete from public.${table}`), '42501', PERMISSION_DENIED);
    fails(await db().query('anon', `truncate public.${table}`), '42501', PERMISSION_DENIED);
  });

  it.each(RPC_CALLS)('cannot call %s', async (_name, sql, args) => {
    fails(await db().query('anon', sql, args(world)), '42501', PERMISSION_DENIED);
  });

  it('reads nothing through the share-link reader without a live token', async () => {
    for (const token of ['', 'x', '0'.repeat(64), 'f'.repeat(64), "' or 1=1 --"]) {
      expect(ok(await db().query('anon', `select public.read_shared_project_report($1) as r`, [token])), token).toEqual([
        { r: null },
      ]);
    }
    expect(ok(await db().query('anon', `select public.read_shared_project_report(null) as r`))).toEqual([{ r: null }]);
  });

  it('cannot read auth.users', async () => {
    fails(await db().query('anon', `select * from auth.users`), '42501', PERMISSION_DENIED);
  });

  it('left every table untouched', async () => {
    // The failed attempts above changed nothing (inspected as superuser).
    const [counts] = await db().admin<{ workspaces: number; members: number }>(
      `select (select count(*)::int from public.workspaces) as workspaces,
              (select count(*)::int from public.workspace_members) as members`,
    );
    expect(counts).toEqual({ workspaces: 2, members: 8 });
  });
});

describe('the authenticated role without a user id (no sub claim)', () => {
  const asNoSub = (sql: string, params: unknown[] = []) =>
    db().asClaims('authenticated', { role: 'authenticated' }, (s) => s.query(sql, params));

  it('cannot create a workspace (28000)', async () => {
    fails(await asNoSub(`select public.create_workspace('x')`), '28000');
  });

  it('cannot accept an invitation (28000)', async () => {
    fails(await asNoSub(`select public.accept_invitation($1)`, ['0'.repeat(64)]), '28000');
    fails(await asNoSub(`select public.enter_invitation_code($1)`, ['000000']), '28000');
    fails(await asNoSub(`select public.join_workspace()`), '28000');
  });

  it('cannot sync time entries (28000)', async () => {
    fails(
      await asNoSub(`select * from public.sync_time_entries($1, $2::jsonb)`, [
        world.wsA,
        JSON.stringify([entry()]),
      ]),
      '28000',
    );
  });

  it('cannot read analytics (28000)', async () => {
    fails(
      await asNoSub(`select * from public.analytics_time_summary($1, '2026-10-16', 'UTC')`, [world.wsA]),
      '28000',
    );
  });

  it('sees no rows and no workspaces', async () => {
    for (const table of TABLES) {
      // `select *` is denied by column grants that withhold the token hash.
      if (table === 'workspace_invitations' || table === 'project_report_links') continue;
      const rows = ok(await asNoSub(`select * from public.${table}`));
      expect(rows, table).toEqual([]);
    }
    expect(ok(await asNoSub(`select * from public.my_workspaces()`))).toEqual([]);
  });

  it('cannot invite, change roles, remove members or change visibility', async () => {
    fails(
      await asNoSub(`select public.create_invitation($1, 'x@example.test', 'member')`, [world.wsA]),
      '42501',
    );
    fails(
      await asNoSub(`select public.set_member_role($1, $2, 'owner')`, [world.wsA, world.carol.id]),
      '42501',
    );
    fails(await asNoSub(`select public.remove_member($1, $2)`, [world.wsA, world.carol.id]), 'P0002');
    fails(await asNoSub(`select public.set_time_entry_visibility($1, 'admins')`, [world.wsA]), '42501');
  });
});
