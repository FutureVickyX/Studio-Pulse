/**
 * Privilege hygiene, checked from the catalog rather than by example: anon and authenticated
 * hold exactly the intended table, column, function and schema privileges (Supabase's default
 * privileges grant everything new in `public` to both, so anything a migration forgets to revoke
 * shows up here); every table has RLS with policies only for `authenticated`; every function pins
 * its search_path; SECURITY DEFINER is used exactly where intended, by a non-superuser owner.
 */

import { beforeAll, describe, expect, it } from 'vitest';

import { PERMISSION_DENIED, fails, newUser, useDatabase } from './fixtures';
import { MIGRATION_OWNER } from './harness';

const db = useDatabase();

type ColumnPrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'REFERENCES';
type TablePrivilege = ColumnPrivilege | 'DELETE' | 'TRUNCATE' | 'TRIGGER';

const TABLES = ([
  'calendar_sync_settings',
  'figma_files',
  'integration_connections',
  'live_activity',
  'notes',
  'notification_preferences',
  'notifications',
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
  'slack_links',
  'slack_routes',
  'task_comments',
  'task_subtasks',
  'tasks',
  'time_entries',
  'webhook_endpoints',
  'workspace_automation_settings',
  'workspace_invitations',
  'workspace_members',
  'workspaces',
] as const).toSorted();
type Table = (typeof TABLES)[number];

const ALL = '*';

/** Table-level privileges of `authenticated` (anon has none anywhere). */
const TABLE_GRANTS: Record<Table, TablePrivilege[]> = {
  // Phase 4B. Connections and file details are written by the Edge functions only.
  calendar_sync_settings: ['SELECT'],
  figma_files: ['SELECT'],
  integration_connections: ['SELECT'],
  slack_links: ['DELETE', 'SELECT'],
  slack_routes: ['DELETE', 'SELECT'],
  webhook_endpoints: ['DELETE', 'SELECT'],
  live_activity: ['SELECT'],
  notification_preferences: ['SELECT'], notifications: ['SELECT'], workspace_automation_settings: ['SELECT'],
  notes: ['DELETE', 'SELECT'],
  profiles: ['SELECT'],
  project_activity: ['SELECT'],
  project_deliverable_items: ['DELETE', 'SELECT'],
  project_deliverable_tasks: ['DELETE', 'SELECT'],
  project_deliverables: ['SELECT'],
  project_milestone_tasks: ['DELETE', 'SELECT'],
  project_milestones: ['SELECT'],
  // Column-level SELECT only: token_hash is never readable.
  project_report_links: [],
  project_reports: ['SELECT'],
  project_resources: ['DELETE', 'SELECT'],
  projects: ['DELETE', 'SELECT'],
  task_comments: ['DELETE', 'SELECT'],
  task_subtasks: ['DELETE', 'SELECT'],
  tasks: ['DELETE', 'SELECT'],
  time_entries: ['DELETE', 'SELECT'],
  workspace_invitations: [],
  workspace_members: ['SELECT'],
  workspaces: ['DELETE', 'SELECT'],
};

/** Effective column privileges of `authenticated` (table- or column-level). */
const COLUMN_GRANTS: Record<Table, Partial<Record<ColumnPrivilege, typeof ALL | string[]>>> = {
  calendar_sync_settings: {
    SELECT: ALL,
    INSERT: ['milestones', 'project_ids', 'tasks', 'user_id', 'workspace_id'],
    UPDATE: ['milestones', 'project_ids', 'tasks'],
  },
  figma_files: { SELECT: ALL },
  integration_connections: { SELECT: ALL },
  // The Slack account itself comes from signing in to Slack.
  slack_links: { SELECT: ALL, UPDATE: ['kinds'] },
  slack_routes: {
    SELECT: ALL,
    INSERT: ['active', 'channel_id', 'channel_name', 'created_by', 'events', 'id', 'project_id', 'workspace_id'],
    UPDATE: ['active', 'channel_id', 'channel_name', 'events', 'project_id'],
  },
  // Inserted with its signing secret, by the Edge function.
  webhook_endpoints: { SELECT: ALL, UPDATE: ['active', 'events', 'name', 'project_id', 'url'] },
  // Written through set_live_activity only.
  live_activity: { SELECT: ALL },
  notification_preferences: { SELECT: ALL, INSERT: ['workspace_id','user_id','config'], UPDATE: ['config'] },
  notifications: { SELECT: ALL, UPDATE: ['read_at'] },
  workspace_automation_settings: { SELECT: ALL, INSERT: ['workspace_id','enabled','events_enabled','reminders_enabled','digests_enabled'], UPDATE: ['enabled','events_enabled','reminders_enabled','digests_enabled'] },
  notes: {
    SELECT: ALL,
    INSERT: ['body', 'id', 'owner_id', 'pinned', 'project_id', 'title', 'visibility', 'workspace_id'],
    UPDATE: ['archived_at', 'body', 'pinned', 'project_id', 'title', 'visibility'],
  },
  profiles: { SELECT: ALL, UPDATE: ['display_name'] },
  // Append-only feeds and snapshots: written by triggers and SECURITY DEFINER RPCs only.
  project_activity: { SELECT: ALL },
  project_reports: { SELECT: ALL },
  project_report_links: {
    // Everything except token_hash.
    SELECT: [
      'created_at',
      'created_by',
      'expires_at',
      'id',
      'last_viewed_at',
      'report_id',
      'revoked_at',
      'revoked_by',
      'view_count',
      'workspace_id',
    ],
  },
  project_milestones: {
    SELECT: ALL,
    INSERT: [
      'created_by',
      'description',
      'id',
      'internal_notes',
      'owner_id',
      'position',
      'project_id',
      'status',
      'target_date',
      'title',
      'workspace_id',
    ],
    // completed_at is trigger-maintained; version, created_* and updated_at are never client-set.
    UPDATE: ['archived_at', 'description', 'internal_notes', 'owner_id', 'position', 'status', 'target_date', 'title'],
  },
  project_milestone_tasks: { SELECT: ALL, INSERT: ['milestone_id', 'task_id', 'workspace_id'] },
  project_deliverables: {
    SELECT: ALL,
    INSERT: [
      'created_by',
      'delivery_url',
      'description',
      'due_date',
      'id',
      'milestone_id',
      'owner_id',
      'project_id',
      'status',
      'title',
      'workspace_id',
    ],
    // delivered_at is trigger-maintained.
    UPDATE: ['archived_at', 'delivery_url', 'description', 'due_date', 'milestone_id', 'owner_id', 'status', 'title'],
  },
  project_deliverable_tasks: { SELECT: ALL, INSERT: ['deliverable_id', 'task_id', 'workspace_id'] },
  project_deliverable_items: {
    SELECT: ALL,
    INSERT: ['created_by', 'deliverable_id', 'done', 'id', 'position', 'title', 'workspace_id'],
    UPDATE: ['done', 'position', 'title'],
  },
  project_resources: {
    SELECT: ALL,
    INSERT: ['created_by', 'description', 'id', 'kind', 'project_id', 'title', 'url', 'workspace_id'],
    UPDATE: ['description', 'kind', 'title', 'url'],
  },
  projects: {
    SELECT: ALL,
    INSERT: ['created_by', 'description', 'due_date', 'id', 'lead_id', 'name', 'start_date', 'status', 'workspace_id'],
    UPDATE: ['description', 'due_date', 'lead_id', 'name', 'start_date', 'status'],
  },
  task_comments: {
    SELECT: ALL,
    INSERT: ['author_id', 'body', 'id', 'task_id', 'workspace_id'],
    UPDATE: ['body'],
  },
  task_subtasks: {
    SELECT: ALL,
    INSERT: ['created_by', 'done', 'id', 'position', 'task_id', 'title', 'workspace_id'],
    UPDATE: ['done', 'position', 'title'],
  },
  tasks: {
    SELECT: ALL,
    INSERT: [
      'assignee_id',
      'created_by',
      'description',
      'due_date',
      'estimated_minutes',
      'id',
      'priority',
      'project_id',
      'start_date',
      'status',
      'title',
      'workspace_id',
    ],
    UPDATE: [
      'assignee_id',
      'description',
      'due_date',
      'estimated_minutes',
      'priority',
      'project_id',
      'start_date',
      'status',
      'title',
    ],
  },
  time_entries: {
    SELECT: ALL,
    INSERT: [
      'active_ms',
      'application_id',
      'application_name',
      'device_id',
      'end_reason',
      'ended_at',
      'id',
      'idle_ms',
      'kind',
      'local_revision',
      'project_id',
      'recorded_at',
      'source',
      'started_at',
      'task_id',
      'user_id',
      'workspace_id',
    ],
    // Attribution only (Phase 2B); every measured column stays immutable.
    UPDATE: ['project_id', 'task_id'],
  },
  workspace_invitations: {
    // Everything except token_hash, guess_hash and guessed_in.
    SELECT: [
      'accepted_at',
      'accepted_by',
      'created_at',
      'email',
      'expires_at',
      'id',
      'invited_by',
      'revoked_at',
      'role',
      'tries',
      'workspace_id',
    ],
  },
  workspace_members: { SELECT: ALL },
  workspaces: { SELECT: ALL, UPDATE: ['name'] },
};

/** Policy commands per table (all `to authenticated`). */
const POLICY_COMMANDS: Record<Table, string[]> = {
  calendar_sync_settings: ['INSERT', 'SELECT', 'UPDATE'],
  figma_files: ['SELECT'],
  integration_connections: ['SELECT'],
  slack_links: ['DELETE', 'SELECT', 'UPDATE'],
  slack_routes: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  webhook_endpoints: ['DELETE', 'SELECT', 'UPDATE'],
  live_activity: ['SELECT'],
  notification_preferences: ['INSERT','SELECT','UPDATE'], notifications: ['SELECT','UPDATE'], workspace_automation_settings: ['INSERT','SELECT','UPDATE'],
  notes: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  profiles: ['SELECT', 'UPDATE'],
  project_activity: ['SELECT'],
  project_deliverable_items: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  project_deliverable_tasks: ['DELETE', 'INSERT', 'SELECT'],
  project_deliverables: ['INSERT', 'SELECT', 'UPDATE'],
  project_milestone_tasks: ['DELETE', 'INSERT', 'SELECT'],
  project_milestones: ['INSERT', 'SELECT', 'UPDATE'],
  project_report_links: ['SELECT'],
  project_reports: ['SELECT'],
  project_resources: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  projects: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  task_comments: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  task_subtasks: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  tasks: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  time_entries: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  workspace_invitations: ['SELECT'],
  workspace_members: ['SELECT'],
  workspaces: ['DELETE', 'SELECT', 'UPDATE'],
};

/** Functions in `public` that `authenticated` may execute: exactly the RPCs. */
const AUTHENTICATED_FUNCTIONS = [
  'automation_outcomes',
  'accept_invitation',
  'analytics_time_summary',
  'create_invitation',
  'create_project_report_link',
  'create_workspace',
  'enter_invitation_code',
  'integration_delivery_history',
  'join_workspace',
  'my_workspaces',
  'preview_project_report',
  'publish_project_report',
  'read_shared_project_report',
  'remove_member',
  'reorder_project_milestones',
  'resend_webhook_delivery',
  'revoke_invitation',
  'revoke_project_report_link',
  'set_live_activity',
  'set_member_role',
  'set_time_entry_attribution',
  'set_time_entry_visibility',
  'sync_time_entries',
].sort();

/**
 * The one function anon may execute: the read-only client report behind a share token
 * (Phase 4A). It returns an approved snapshot or null and reads nothing else for the caller.
 */
const ANON_FUNCTIONS = ['read_shared_project_report'];

/**
 * The RLS helpers policies call as the user. They live in `private`, which PostgREST does not
 * expose, so they are not `/rest/v1/rpc/*` endpoints (migration 5/5).
 */
const PRIVATE_FUNCTIONS = [
  'can_edit_deliverable',
  'can_edit_milestone',
  'can_edit_project',
  'can_edit_task',
  'has_workspace_role',
  'is_active_member',
  'is_workspace_member',
  'shares_workspace_with',
].sort();

/** Phase 4B: called by the Edge functions with the service role, after they verified the member. */
const INTEGRATION_FUNCTIONS = [
  'begin_integration_authorization',
  'take_integration_authorization',
  'save_integration_connection',
  'link_slack_member',
  'find_integration_connection',
  'disconnect_integration',
  'read_integration_token',
  'store_integration_token',
  'fail_integration_connection',
  'reseal_integration_secret',
  'claim_integration_revocations',
  'finish_integration_revocation',
  'create_webhook_endpoint',
  'rotate_webhook_secret',
  'queue_webhook_test',
  'claim_webhook_deliveries',
  'claim_slack_deliveries',
  'finish_integration_delivery',
  'pause_slack_route',
  'find_slack_route',
  'claim_calendar_syncs',
  'calendar_sync_plan',
  'record_calendar_event',
  'set_sync_calendar',
  'finish_calendar_sync',
  'find_figma_resource',
  'save_figma_file',
  'mark_figma_file_unavailable',
  'claim_figma_refreshes',
  'purge_integrations',
];
const WORKER_FUNCTIONS = ['authorize_automation_worker','claim_automation_jobs','finish_automation_job','fail_automation_job','plan_automation_jobs',...INTEGRATION_FUNCTIONS].sort();
const INTERNAL_FUNCTIONS = ['invited_address','automation_defaults','automation_config','validate_automation_preferences','automation_delivery_at','enqueue_automation','task_automation_events','automation_membership_schedule','plan_automation','automation_comment_activity','automation_settings_changed',
  // Phase 4B: the helpers and trigger functions of the integrations.
  'calendar_items',
  'calendar_settings_changed',
  'expire_integration_leases',
  'figma_files_url_changed',
  'integration_deliveries_from_notifications',
  'integration_destination_paused',
  'integration_events_from_activity',
  'integration_events_from_projects',
  'integration_events_from_tasks',
  'integration_member_left',
  'integration_person',
  'integration_tokens_queue_revocation',
  'integration_wanted',
  'member_role',
  'record_integration_event',
  'require_calendar_claim',
  'require_member',
  'slack_routes_before_update',
  'slack_routes_limit',
  'webhook_endpoints_before_update',
  // Phase 4A: the activity writers, the report builder and the task-move unlinker.
  'build_project_report',
  'project_activity_from_deliverables',
  'project_activity_from_milestones',
  'project_activity_from_projects',
  'project_activity_from_resources',
  'project_activity_from_tasks',
  'record_project_activity',
  'tasks_unlink_moved',
].sort();
const TRIGGER_FUNCTIONS = [
  'bump_version',
  'handle_new_user',
  'notes_bump_version',
  'notes_guard_owner_fields',
  'notes_owner_fixed',
  'prevent_workspace_change',
  'projects_check_lead',
  'projects_guard_delete',
  'project_deliverables_check_milestone',
  'project_deliverables_guard_fields',
  'project_deliverables_track_delivery',
  'project_links_check_project',
  'project_milestones_bump_version',
  'project_milestones_track_completion',
  'project_records_check_owner',
  'project_records_guard_archived',
  'promote_successor_owner',
  'set_updated_at',
  'task_comments_mark_edited',
  'tasks_check_assignee',
  'tasks_guard_archived_links',
  'tasks_guard_delete',
  'tasks_move_time',
  'tasks_track_completion',
  'time_entries_attribution',
  'trim_bounded_text',
].sort();

/** SECURITY DEFINER exactly where the migrations intend it (sync_time_entries is INVOKER). */
const SECURITY_DEFINER_FUNCTIONS = [
  ...INTEGRATION_FUNCTIONS,
  'integration_delivery_history',
  'resend_webhook_delivery',
  'authorize_automation_worker','automation_outcomes','claim_automation_jobs','finish_automation_job','fail_automation_job','plan_automation_jobs',
  'accept_invitation',
  'create_invitation',
  'create_project_report_link',
  'create_workspace',
  'enter_invitation_code',
  'handle_new_user',
  'join_workspace',
  'my_workspaces',
  'preview_project_report',
  'projects_guard_delete',
  'publish_project_report',
  'read_shared_project_report',
  'promote_successor_owner',
  'remove_member',
  'revoke_invitation',
  'revoke_project_report_link',
  'set_live_activity',
  'set_member_role',
  'set_time_entry_visibility',
  'tasks_guard_delete',
  'tasks_move_time',
].sort();

/** A role with no grants and no memberships: what PUBLIC (every role) can do. */
const NOBODY = 'probe_nobody';

let columnsOf: Record<string, string[]>;

beforeAll(async () => {
  await db().admin(`create role ${NOBODY} nologin noinherit`);
  const rows = await db().admin<{ table: string; column: string }>(
    `select c.relname as table, a.attname as column
       from pg_class c
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      order by 1, 2`,
  );
  columnsOf = {};
  for (const row of rows) (columnsOf[row.table] ??= []).push(row.column);
});

async function tablePrivileges(role: string): Promise<Record<string, string[]>> {
  const rows = await db().admin<{ table: string; privileges: string[] }>(
    `select c.relname as table,
            array_remove(array_agg(p.priv order by p.priv), null) as privileges
       from pg_class c
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(priv)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and has_table_privilege($1, c.oid, p.priv)
      group by c.relname`,
    [role],
  );
  return Object.fromEntries(rows.map((row) => [row.table, row.privileges]));
}

async function columnPrivileges(role: string): Promise<Record<string, Record<string, string[]>>> {
  const rows = await db().admin<{ table: string; priv: string; columns: string[] }>(
    `select c.relname as table, p.priv, array_agg(a.attname::text order by a.attname) as columns
       from pg_class c
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) as p(priv)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and has_column_privilege($1, c.oid, a.attnum, p.priv)
      group by c.relname, p.priv`,
    [role],
  );
  const result: Record<string, Record<string, string[]>> = {};
  for (const row of rows) (result[row.table] ??= {})[row.priv] = row.columns;
  return result;
}

interface FunctionInfo {
  name: string;
  security_definer: boolean;
  config: string[] | null;
  owner: string;
  owner_is_superuser: boolean;
  is_trigger: boolean;
  anon: boolean;
  authenticated: boolean;
  nobody: boolean;
}

async function functions(schema: 'public' | 'private' = 'public'): Promise<FunctionInfo[]> {
  return db().admin<FunctionInfo & Record<string, unknown>>(
    `select p.proname as name, p.prosecdef as security_definer, p.proconfig as config,
            r.rolname as owner, r.rolsuper as owner_is_superuser,
            p.prorettype = 'trigger'::regtype as is_trigger,
            has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
            has_function_privilege('${NOBODY}', p.oid, 'EXECUTE') as nobody
       from pg_proc p
       join pg_roles r on r.oid = p.proowner
      where p.pronamespace = $1::regnamespace
      order by p.proname`,
    [schema],
  );
}

describe('tables', () => {
  it('public contains exactly the tested tables, and no views, sequences or foreign tables', async () => {
    const rows = await db().admin<{ name: string; kind: string }>(
      `select relname as name, relkind::text as kind from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm', 'S', 'f')
        order by 1`,
    );
    expect(rows).toEqual(TABLES.map((name) => ({ name, kind: 'r' })));
  });

  it('every table has row level security enabled', async () => {
    const rows = await db().admin<{ name: string; rls: boolean }>(
      `select relname as name, relrowsecurity as rls from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') order by 1`,
    );
    expect(rows).toEqual(TABLES.map((name) => ({ name, rls: true })));
  });

  it('every policy applies to authenticated only, with the intended commands', async () => {
    const rows = await db().admin<{ table: string; roles: string; cmd: string; qual: string | null; with_check: string | null }>(
      `select tablename as table, roles::text as roles, cmd, qual, with_check
         from pg_policies where schemaname = 'public' order by 1, 3`,
    );
    for (const row of rows) {
      expect(row.roles, `${row.table} ${row.cmd}`).toBe('{authenticated}');
      // No policy is unconditionally true.
      expect(row.qual?.trim(), `${row.table} ${row.cmd}`).not.toBe('true');
      expect(row.with_check?.trim(), `${row.table} ${row.cmd}`).not.toBe('true');
    }
    const commands: Record<string, string[]> = {};
    for (const row of rows) (commands[row.table] ??= []).push(row.cmd);
    for (const list of Object.values(commands)) list.sort();
    expect(commands).toEqual(POLICY_COMMANDS);
  });

  it('policies evaluate auth.uid() once per statement, as (select auth.uid())', async () => {
    const rows = await db().admin<{ name: string; qual: string | null; with_check: string | null }>(
      `select tablename || '.' || policyname as name, qual, with_check
         from pg_policies where schemaname = 'public' order by 1`,
    );
    for (const row of rows) {
      for (const expression of [row.qual, row.with_check]) {
        // Postgres prints a scalar subquery as `( SELECT auth.uid() AS uid)`.
        expect(expression ?? '', row.name).not.toMatch(/(?<!SELECT )auth\.uid\(\)/);
      }
    }
  });

  it('every foreign key has an index leading with its columns', async () => {
    const rows = await db().admin<{ name: string }>(
      `select c.conrelid::regclass::text || '.' || c.conname as name
         from pg_constraint c
        where c.contype = 'f' and c.connamespace = 'public'::regnamespace
          and not exists (
            select 1 from pg_index i
             where i.indrelid = c.conrelid
               and (select array_agg(k order by k)
                      from unnest((string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)]) k)
                 = (select array_agg(k order by k) from unnest(c.conkey) k))
        order by 1`,
    );
    expect(rows).toEqual([]);
  });

  it('anon and PUBLIC hold no privilege on any table or column', async () => {
    for (const role of ['anon', NOBODY]) {
      expect(await tablePrivileges(role), role).toEqual({});
      expect(await columnPrivileges(role), role).toEqual({});
    }
  });

  it('authenticated holds exactly the intended table-level privileges', async () => {
    const actual = await tablePrivileges('authenticated');
    const expected = Object.fromEntries(
      Object.entries(TABLE_GRANTS)
        .filter(([, privileges]) => privileges.length > 0)
        .map(([table, privileges]) => [table, [...privileges].sort()]),
    );
    expect(actual).toEqual(expected);
  });

  it('authenticated holds exactly the intended column privileges', async () => {
    const expected: Record<string, Record<string, string[]>> = {};
    for (const table of TABLES) {
      const columns = columnsOf[table] ?? [];
      for (const [privilege, grant] of Object.entries(COLUMN_GRANTS[table])) {
        const list = grant === ALL ? [...columns] : [...grant];
        // The expectation itself must name real columns.
        for (const column of list) expect(columns, `${table}.${column}`).toContain(column);
        (expected[table] ??= {})[privilege] = list.sort();
      }
    }
    expect(await columnPrivileges('authenticated')).toEqual(expected);
  });

  it('measured time-entry columns are never updatable and invitation token hashes never readable', async () => {
    const rows = await db().admin<{ column: string; update: boolean }>(
      `select a.attname::text as column, has_column_privilege('authenticated', 'public.time_entries', a.attname, 'UPDATE') as update
         from pg_attribute a
        where a.attrelid = 'public.time_entries'::regclass and a.attnum > 0 and not a.attisdropped
        order by 1`,
    );
    expect(rows.filter((r) => r.update).map((r) => r.column)).toEqual(['project_id', 'task_id']);
    for (const column of ['token_hash', 'guess_hash']) {
      const [hash] = await db().admin<{ hash_select: boolean }>(
        `select has_column_privilege('authenticated', 'public.workspace_invitations', $1, 'SELECT') as hash_select`,
        [column],
      );
      expect(hash, column).toEqual({ hash_select: false });
    }
    const [link] = await db().admin<{ hash_select: boolean }>(
      `select has_column_privilege('authenticated', 'public.project_report_links', 'token_hash', 'SELECT') as hash_select`,
    );
    expect(link).toEqual({ hash_select: false });
  });

  it('trigger-maintained, version and ownership columns of the project tables are not client-updatable', async () => {
    const rows = await db().admin<{ name: string; update: boolean }>(
      `select t || '.' || c as name, has_column_privilege('authenticated', ('public.' || t)::regclass, c, 'UPDATE') as update
         from (values ('project_milestones', 'completed_at'), ('project_deliverables', 'delivered_at'),
                      ('project_milestones', 'version'), ('project_deliverables', 'version'),
                      ('project_resources', 'created_by'), ('project_milestones', 'project_id'),
                      ('project_deliverables', 'project_id'), ('project_resources', 'project_id')) as v(t, c)`,
    );
    expect(rows.filter((r) => r.update)).toEqual([]);
  });

  it('auth.users is not readable or writable by clients', async () => {
    const rows = await db().admin<{ role: string; any: boolean }>(
      `select r as role,
              has_table_privilege(r, 'auth.users', 'SELECT') or has_any_column_privilege(r, 'auth.users', 'SELECT')
              or has_table_privilege(r, 'auth.users', 'INSERT') or has_table_privilege(r, 'auth.users', 'UPDATE')
              or has_table_privilege(r, 'auth.users', 'DELETE') as any
         from unnest(array['anon', 'authenticated']) as r`,
    );
    expect(rows).toEqual([
      { role: 'anon', any: false },
      { role: 'authenticated', any: false },
    ]);
  });
});

describe('functions', () => {
  it('anon executes only the share-link reader, and PUBLIC no function in public', async () => {
    const list = await functions();
    expect(list.filter((fn) => fn.anon).map((fn) => fn.name)).toEqual(ANON_FUNCTIONS);
    expect(list.filter((fn) => fn.nobody).map((fn) => fn.name)).toEqual([]);
  });

  it('authenticated executes exactly the intended functions (no trigger functions)', async () => {
    const list = await functions();
    expect(list.filter((fn) => fn.authenticated).map((fn) => fn.name).sort()).toEqual(AUTHENTICATED_FUNCTIONS);
    expect(list.filter((fn) => fn.is_trigger).map((fn) => fn.name).sort()).toEqual(TRIGGER_FUNCTIONS);
    // Every function is accounted for.
    expect(list.map((fn) => fn.name).sort()).toEqual([...AUTHENTICATED_FUNCTIONS, ...TRIGGER_FUNCTIONS, ...WORKER_FUNCTIONS].sort());
  });

  it('SECURITY DEFINER exactly where intended, owned by the non-superuser migration owner', async () => {
    const list = await functions();
    expect(list.filter((fn) => fn.security_definer).map((fn) => fn.name).sort()).toEqual(SECURITY_DEFINER_FUNCTIONS);
    for (const fn of list) {
      expect(fn.owner, fn.name).toBe(MIGRATION_OWNER);
      expect(fn.owner_is_superuser, fn.name).toBe(false);
    }
  });

  it('every function pins an empty search_path (SECURITY DEFINER ones above all)', async () => {
    for (const fn of await functions()) {
      expect(fn.config ?? [], fn.name).toContain('search_path=""');
    }
  });

  it('the RLS helpers live in private: authenticated executes exactly them, anon and PUBLIC none', async () => {
    const list = await functions('private');
    expect(list.map((fn) => fn.name).sort()).toEqual([...PRIVATE_FUNCTIONS,...INTERNAL_FUNCTIONS].sort());
    for (const fn of list.filter(fn=>INTERNAL_FUNCTIONS.includes(fn.name))) {
      expect(fn.authenticated,fn.name).toBe(false); expect(fn.anon,fn.name).toBe(false); expect(fn.nobody,fn.name).toBe(false);
      expect(fn.config??[],fn.name).toContain('search_path=""');
    }
    for (const fn of list.filter(fn=>PRIVATE_FUNCTIONS.includes(fn.name))) {
      expect(fn.authenticated, fn.name).toBe(true);
      expect(fn.anon, fn.name).toBe(false);
      expect(fn.nobody, fn.name).toBe(false);
      expect(fn.security_definer, fn.name).toBe(true);
      expect(fn.config ?? [], fn.name).toContain('search_path=""');
      expect(fn.owner, fn.name).toBe(MIGRATION_OWNER);
    }
    const objects = await db().admin<{ name: string }>(
      `select relname as name from pg_class where relnamespace = 'private'::regnamespace and relkind in ('r','p') order by relname`,
    );
    expect(objects).toEqual(['automation_attempts','automation_jobs','automation_schedules','automation_worker_keys',
      // Phase 4B: tokens and signing secrets (encrypted), OAuth states, calendar links and the outbox.
      'calendar_links','calendar_syncs','integration_attempts','integration_authorizations','integration_deliveries','integration_events','integration_revocations','integration_tokens',
      'task_automation_state','webhook_secrets'].map(name=>({name})));
    // Every privilege, table- or column-level, for each client role and PUBLIC: a stray write grant
    // on the outbox would let a client queue forged notices.
    const exposed = await db().admin<{ relname: string; role: string }>(
      `select c.relname, r.role from pg_class c
        cross join unnest(array['anon', 'authenticated', '${NOBODY}']) as r(role)
        where c.relnamespace = 'private'::regnamespace and c.relkind in ('r', 'p')
          and (not c.relrowsecurity
            or has_table_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
        order by 1, 2`,
    );
    expect(exposed).toEqual([]);
    // No policy at all: RLS with no policy is what keeps the private tables closed.
    expect(await db().admin(`select tablename, policyname from pg_policies where schemaname = 'private'`)).toEqual([]);
  });

  it('the RLS helpers are not callable under public (no /rest/v1/rpc endpoint)', async () => {
    const user = await newUser(db(), 'rpc-prober');
    for (const name of PRIVATE_FUNCTIONS) {
      const outcome = await db().query(user, `select public.${name}(null)`);
      expect(outcome.ok, name).toBe(false);
      if (!outcome.ok) expect(outcome.error.code, name).toBe('42883');
    }
  });

  it('trigger functions cannot be called directly', async () => {
    const user = await newUser(db(), 'caller');
    for (const name of TRIGGER_FUNCTIONS) {
      const outcome = await db().query(user, `select public.${name}()`);
      expect(outcome.ok, name).toBe(false);
    }
  });
});

describe('schemas', () => {
  it('clients may use but not create objects in public or auth', async () => {
    const rows = await db().admin<{ role: string; schema: string; usage: boolean; create: boolean }>(
      `select r as role, s as schema,
              has_schema_privilege(r, s, 'USAGE') as usage,
              has_schema_privilege(r, s, 'CREATE') as create
         from unnest(array['anon', 'authenticated']) as r, unnest(array['auth', 'private', 'public']) as s
        order by 1, 2`,
    );
    expect(rows).toEqual([
      { role: 'anon', schema: 'auth', usage: true, create: false },
      { role: 'anon', schema: 'private', usage: false, create: false },
      { role: 'anon', schema: 'public', usage: true, create: false },
      { role: 'authenticated', schema: 'auth', usage: true, create: false },
      { role: 'authenticated', schema: 'private', usage: true, create: false },
      { role: 'authenticated', schema: 'public', usage: true, create: false },
    ]);
    const user = await newUser(db(), 'builder');
    fails(await db().query(user, `create table public.sneaky (id int)`), '42501', PERMISSION_DENIED);
    fails(
      await db().query(user, `create function public.sneaky() returns int language sql as 'select 1'`),
      '42501',
      PERMISSION_DENIED,
    );
  });
});

