import { NOTIFICATION_KINDS } from './automation';
/**
 * A runtime description of the remote schema, tied to the hand-written `Database` type in both
 * directions:
 *
 * - at compile time, the assertions at the bottom of this file fail `tsc` if a table, column,
 *   nullability, default, enum, relationship or function signature here differs from
 *   `src/types.ts`;
 * - at test time, `tests/unit/database/schema.test.ts` applies `supabase/migrations/*.sql` to a
 *   real Postgres (PGlite) and compares the catalog with this description.
 *
 * Together: migrations ⇄ this file ⇄ `Database`. Exported because the enum value lists are useful
 * to callers (pickers, validation); the column descriptions are mainly for that test.
 */

import type { Database, Json, TimeEntryEndReason } from './types';

// ---------------------------------------------------------------------------------------------
// Enums and constrained text values
// ---------------------------------------------------------------------------------------------

/** Postgres enum values, in declaration order (same shape as the generator's `Constants`). */
export const Constants = {
  public: {
    Enums: {
      workspace_role: ['owner', 'admin', 'member'],
      membership_status: ['active', 'removed'],
      time_entry_visibility: ['private', 'admins'],
      project_status: ['planning', 'active', 'on_hold', 'completed', 'archived'],
      task_status: ['inbox', 'todo', 'in_progress', 'in_review', 'done', 'archived'],
      task_priority: ['low', 'normal', 'high', 'urgent'],
      note_visibility: ['private', 'workspace'],
      milestone_status: ['planned', 'in_progress', 'completed'],
      deliverable_status: ['planned', 'in_progress', 'internal_review', 'ready_for_delivery', 'delivered'],
      project_resource_kind: ['figma', 'framer', 'google_drive', 'github', 'reference', 'other'],
    },
  },
} as const;

/** `project_activity.kind` (CHECK constraint), in the order the migration lists them. */
export const PROJECT_ACTIVITY_KINDS = [
  'project_status_changed',
  'task_completed',
  'milestone_created',
  'milestone_status_changed',
  'milestone_rescheduled',
  'milestone_archived',
  'milestone_restored',
  'deliverable_created',
  'deliverable_status_changed',
  'deliverable_rescheduled',
  'deliverable_archived',
  'deliverable_restored',
  'resource_added',
  'resource_removed',
  'report_published',
  'report_link_created',
  'report_link_revoked',
] as const;

/** `time_entries.kind` (CHECK constraint). */
export const TIME_ENTRY_KINDS = ['active', 'idle'] as const;
/** `time_entries.end_reason` (CHECK constraint), in the order the migration lists them. */
export const TIME_ENTRY_END_REASONS = [
  'appSwitch',
  'becameIdle',
  'inputResumed',
  'untracked',
  'sessionAway',
  'paused',
  'disabled',
  'timeGap',
  'clockChange',
  'shutdown',
  'recovered',
  'settingsChanged',
] as const;
/** `time_entries.source` (CHECK constraint): only automatic tracker intervals are stored. */
export const TIME_ENTRY_SOURCES = ['automatic'] as const;
/** `sync_time_entries` result statuses (fixed by the function body). */
export const SYNC_ENTRY_STATUSES = ['synced', 'rejected'] as const;

// ---------------------------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------------------------

type EnumName = keyof Database['public']['Enums'];
type ScalarType = 'uuid' | 'text' | 'timestamptz' | 'date' | 'bigint' | 'integer' | 'boolean' | 'jsonb';
type BaseType = ScalarType | `enum:${EnumName}`;
/** Postgres type of a column or argument; `enum:<name>` for enums, a `[]` suffix for arrays. */
export type ColumnType = BaseType | `${BaseType}[]`;

export interface ColumnSpec {
  readonly type: ColumnType;
  readonly nullable: boolean;
  /** Has a column default (or, for a function argument, a parameter default). */
  readonly hasDefault: boolean;
  /** Allowed values of a text column restricted by `CHECK (col IN (...))` / `= '...'`. */
  readonly values?: readonly string[];
}

/** NOT NULL, no default: required on insert. */
function req<T extends ColumnType>(type: T) {
  return { type, nullable: false, hasDefault: false } as const;
}
/** NOT NULL with a default. */
function dflt<T extends ColumnType>(type: T) {
  return { type, nullable: false, hasDefault: true } as const;
}
/** Nullable, no default. */
function opt<T extends ColumnType>(type: T) {
  return { type, nullable: true, hasDefault: false } as const;
}
/** Nullable with a default (e.g. `created_by uuid default auth.uid()`). */
function optDflt<T extends ColumnType>(type: T) {
  return { type, nullable: true, hasDefault: true } as const;
}
function oneOf<C extends ColumnSpec, const V extends readonly string[]>(column: C, values: V) {
  return { ...column, values } as C & { readonly values: V };
}

/** Every table in `public`, every column in declaration order. */
export const TABLE_COLUMNS = {
  notification_preferences: {
    workspace_id: req('uuid'),
    user_id: dflt('uuid'),
    config: dflt('jsonb'),
    updated_at: dflt('timestamptz'),
  },
  workspace_automation_settings: {
    workspace_id: req('uuid'),
    enabled: dflt('boolean'),
    events_enabled: dflt('boolean'),
    reminders_enabled: dflt('boolean'),
    digests_enabled: dflt('boolean'),
    updated_at: dflt('timestamptz'),
  },
  notifications: {
    id: req('uuid'),
    workspace_id: req('uuid'),
    recipient_id: req('uuid'),
    kind: oneOf(req('text'), NOTIFICATION_KINDS),
    title: req('text'),
    task_id: opt('uuid'),
    project_id: opt('uuid'),
    payload: dflt('jsonb'),
    created_at: dflt('timestamptz'),
    read_at: opt('timestamptz'),
  },
  profiles: {
    id: req('uuid'),
    display_name: req('text'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  workspaces: {
    id: dflt('uuid'),
    name: req('text'),
    time_entry_visibility: dflt('enum:time_entry_visibility'),
    created_by: opt('uuid'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  workspace_members: {
    workspace_id: req('uuid'),
    user_id: req('uuid'),
    role: dflt('enum:workspace_role'),
    status: dflt('enum:membership_status'),
    joined_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  workspace_invitations: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    email: req('text'),
    role: dflt('enum:workspace_role'),
    token_hash: req('text'),
    invited_by: opt('uuid'),
    expires_at: dflt('timestamptz'),
    accepted_at: opt('timestamptz'),
    accepted_by: opt('uuid'),
    revoked_at: opt('timestamptz'),
    created_at: dflt('timestamptz'),
  },
  projects: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    name: req('text'),
    description: dflt('text'),
    status: dflt('enum:project_status'),
    created_by: optDflt('uuid'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
    lead_id: opt('uuid'),
    start_date: opt('date'),
    due_date: opt('date'),
    version: dflt('integer'),
  },
  tasks: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: opt('uuid'),
    title: req('text'),
    description: dflt('text'),
    status: dflt('enum:task_status'),
    priority: dflt('enum:task_priority'),
    assignee_id: opt('uuid'),
    created_by: optDflt('uuid'),
    due_date: opt('date'),
    start_date: opt('date'),
    estimated_minutes: opt('integer'),
    completed_at: opt('timestamptz'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
    version: dflt('integer'),
  },
  notes: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    owner_id: dflt('uuid'),
    project_id: opt('uuid'),
    title: dflt('text'),
    body: dflt('text'),
    visibility: dflt('enum:note_visibility'),
    pinned: dflt('boolean'),
    version: dflt('integer'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
    archived_at: opt('timestamptz'),
  },
  time_entries: {
    id: req('uuid'),
    workspace_id: req('uuid'),
    user_id: dflt('uuid'),
    device_id: req('uuid'),
    application_id: req('text'),
    application_name: req('text'),
    kind: oneOf(req('text'), TIME_ENTRY_KINDS),
    started_at: req('timestamptz'),
    ended_at: req('timestamptz'),
    active_ms: req('bigint'),
    idle_ms: req('bigint'),
    end_reason: oneOf(req('text'), TIME_ENTRY_END_REASONS),
    source: oneOf(dflt('text'), TIME_ENTRY_SOURCES),
    project_id: opt('uuid'),
    task_id: opt('uuid'),
    local_revision: dflt('integer'),
    recorded_at: req('timestamptz'),
    created_at: dflt('timestamptz'),
  },
  live_activity: {
    id: dflt('uuid'),
    user_id: req('uuid'),
    device_id: req('uuid'),
    workspace_id: req('uuid'),
    entry_id: opt('uuid'),
    application_id: opt('text'),
    application_name: opt('text'),
    kind: oneOf(opt('text'), TIME_ENTRY_KINDS),
    started_at: opt('timestamptz'),
    uploaded_at: opt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  task_subtasks: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    task_id: req('uuid'),
    title: req('text'),
    done: dflt('boolean'),
    position: dflt('integer'),
    created_by: optDflt('uuid'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  task_comments: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    task_id: req('uuid'),
    author_id: dflt('uuid'),
    body: req('text'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
    edited_at: opt('timestamptz'),
  },
  project_milestones: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: req('uuid'),
    title: req('text'),
    description: dflt('text'),
    internal_notes: dflt('text'),
    status: dflt('enum:milestone_status'),
    target_date: opt('date'),
    owner_id: opt('uuid'),
    position: dflt('integer'),
    completed_at: opt('timestamptz'),
    archived_at: opt('timestamptz'),
    created_by: optDflt('uuid'),
    version: dflt('integer'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  project_milestone_tasks: {
    milestone_id: req('uuid'),
    task_id: req('uuid'),
    workspace_id: req('uuid'),
    created_at: dflt('timestamptz'),
  },
  project_deliverables: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: req('uuid'),
    milestone_id: opt('uuid'),
    title: req('text'),
    description: dflt('text'),
    status: dflt('enum:deliverable_status'),
    owner_id: opt('uuid'),
    due_date: opt('date'),
    delivery_url: opt('text'),
    delivered_at: opt('timestamptz'),
    archived_at: opt('timestamptz'),
    created_by: optDflt('uuid'),
    version: dflt('integer'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  project_deliverable_tasks: {
    deliverable_id: req('uuid'),
    task_id: req('uuid'),
    workspace_id: req('uuid'),
    created_at: dflt('timestamptz'),
  },
  project_deliverable_items: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    deliverable_id: req('uuid'),
    title: req('text'),
    done: dflt('boolean'),
    position: dflt('integer'),
    created_by: optDflt('uuid'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  project_resources: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: req('uuid'),
    title: req('text'),
    url: req('text'),
    kind: dflt('enum:project_resource_kind'),
    description: dflt('text'),
    created_by: optDflt('uuid'),
    version: dflt('integer'),
    created_at: dflt('timestamptz'),
    updated_at: dflt('timestamptz'),
  },
  project_activity: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: req('uuid'),
    actor_id: opt('uuid'),
    kind: oneOf(req('text'), PROJECT_ACTIVITY_KINDS),
    subject_id: opt('uuid'),
    payload: dflt('jsonb'),
    created_at: dflt('timestamptz'),
  },
  project_reports: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    project_id: req('uuid'),
    title: req('text'),
    snapshot: req('jsonb'),
    created_by: optDflt('uuid'),
    created_at: dflt('timestamptz'),
  },
  project_report_links: {
    id: dflt('uuid'),
    workspace_id: req('uuid'),
    report_id: req('uuid'),
    token_hash: req('text'),
    expires_at: req('timestamptz'),
    revoked_at: opt('timestamptz'),
    revoked_by: opt('uuid'),
    created_by: optDflt('uuid'),
    created_at: dflt('timestamptz'),
    last_viewed_at: opt('timestamptz'),
    view_count: dflt('integer'),
  },
} as const satisfies Record<string, Record<string, ColumnSpec>>;

export type TableName = keyof typeof TABLE_COLUMNS;

// ---------------------------------------------------------------------------------------------
// Relationships (foreign keys), sorted by constraint name within each table
// ---------------------------------------------------------------------------------------------

export interface RelationshipSpec {
  readonly foreignKeyName: string;
  readonly columns: readonly string[];
  readonly isOneToOne: boolean;
  /** Table name without schema; `users` is `auth.users`. */
  readonly referencedRelation: string;
  readonly referencedColumns: readonly string[];
}

function fk<
  const N extends string,
  const C extends readonly string[],
  const O extends boolean,
  const R extends string,
  const RC extends readonly string[],
>(foreignKeyName: N, columns: C, referencedRelation: R, referencedColumns: RC, isOneToOne: O) {
  return { foreignKeyName, columns, isOneToOne, referencedRelation, referencedColumns } as const;
}

export const TABLE_RELATIONSHIPS = {
  notification_preferences: [
    fk('notification_preferences_user_id_fkey', ['user_id'], 'profiles', ['id'], false),
    fk('notification_preferences_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  workspace_automation_settings: [
    fk('workspace_automation_settings_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], true),
  ],
  notifications: [
    fk('notifications_project_id_fkey', ['project_id'], 'projects', ['id'], false),
    fk('notifications_recipient_id_fkey', ['recipient_id'], 'profiles', ['id'], false),
    fk('notifications_task_id_fkey', ['task_id'], 'tasks', ['id'], false),
    fk('notifications_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  profiles: [fk('profiles_id_fkey', ['id'], 'users', ['id'], true)],
  workspaces: [fk('workspaces_created_by_fkey', ['created_by'], 'users', ['id'], false)],
  workspace_members: [
    fk('workspace_members_user_id_fkey', ['user_id'], 'profiles', ['id'], false),
    fk('workspace_members_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  workspace_invitations: [
    fk('workspace_invitations_accepted_by_fkey', ['accepted_by'], 'users', ['id'], false),
    fk('workspace_invitations_invited_by_fkey', ['invited_by'], 'users', ['id'], false),
    fk('workspace_invitations_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  projects: [
    fk('projects_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('projects_lead_id_fkey', ['lead_id'], 'profiles', ['id'], false),
    fk('projects_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  tasks: [
    fk('tasks_assignee_id_fkey', ['assignee_id'], 'profiles', ['id'], false),
    fk('tasks_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('tasks_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
    fk('tasks_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  notes: [
    fk('notes_owner_id_fkey', ['owner_id'], 'profiles', ['id'], false),
    fk('notes_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
    fk('notes_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  time_entries: [
    fk('time_entries_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
    fk('time_entries_task_id_workspace_id_fkey', ['task_id', 'workspace_id'], 'tasks', ['id', 'workspace_id'], false),
    fk('time_entries_user_id_fkey', ['user_id'], 'profiles', ['id'], false),
    fk('time_entries_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  live_activity: [
    fk('live_activity_user_id_fkey', ['user_id'], 'profiles', ['id'], false),
    fk('live_activity_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  task_subtasks: [
    fk('task_subtasks_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('task_subtasks_task_id_workspace_id_fkey', ['task_id', 'workspace_id'], 'tasks', ['id', 'workspace_id'], false),
    fk('task_subtasks_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  task_comments: [
    fk('task_comments_author_id_fkey', ['author_id'], 'profiles', ['id'], false),
    fk('task_comments_task_id_workspace_id_fkey', ['task_id', 'workspace_id'], 'tasks', ['id', 'workspace_id'], false),
    fk('task_comments_workspace_id_fkey', ['workspace_id'], 'workspaces', ['id'], false),
  ],
  project_milestones: [
    fk('project_milestones_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_milestones_owner_id_fkey', ['owner_id'], 'profiles', ['id'], false),
    fk('project_milestones_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
  ],
  project_milestone_tasks: [
    fk('project_milestone_tasks_milestone_id_workspace_id_fkey', ['milestone_id', 'workspace_id'], 'project_milestones', ['id', 'workspace_id'], false),
    fk('project_milestone_tasks_task_id_workspace_id_fkey', ['task_id', 'workspace_id'], 'tasks', ['id', 'workspace_id'], false),
  ],
  project_deliverables: [
    fk('project_deliverables_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_deliverables_milestone_id_workspace_id_fkey', ['milestone_id', 'workspace_id'], 'project_milestones', ['id', 'workspace_id'], false),
    fk('project_deliverables_owner_id_fkey', ['owner_id'], 'profiles', ['id'], false),
    fk('project_deliverables_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
  ],
  project_deliverable_tasks: [
    fk('project_deliverable_tasks_deliverable_id_workspace_id_fkey', ['deliverable_id', 'workspace_id'], 'project_deliverables', ['id', 'workspace_id'], false),
    fk('project_deliverable_tasks_task_id_workspace_id_fkey', ['task_id', 'workspace_id'], 'tasks', ['id', 'workspace_id'], false),
  ],
  project_deliverable_items: [
    fk('project_deliverable_items_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_deliverable_items_deliverable_id_workspace_id_fkey', ['deliverable_id', 'workspace_id'], 'project_deliverables', ['id', 'workspace_id'], false),
  ],
  project_resources: [
    fk('project_resources_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_resources_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
  ],
  project_activity: [
    fk('project_activity_actor_id_fkey', ['actor_id'], 'profiles', ['id'], false),
    fk('project_activity_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
  ],
  project_reports: [
    fk('project_reports_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_reports_project_id_workspace_id_fkey', ['project_id', 'workspace_id'], 'projects', ['id', 'workspace_id'], false),
  ],
  project_report_links: [
    fk('project_report_links_created_by_fkey', ['created_by'], 'users', ['id'], false),
    fk('project_report_links_report_id_workspace_id_fkey', ['report_id', 'workspace_id'], 'project_reports', ['id', 'workspace_id'], false),
    fk('project_report_links_revoked_by_fkey', ['revoked_by'], 'users', ['id'], false),
  ],
} as const satisfies Record<TableName, readonly RelationshipSpec[]>;

// ---------------------------------------------------------------------------------------------
// Functions callable through the API (trigger functions excluded)
// ---------------------------------------------------------------------------------------------

export type ReturnSpec =
  | { readonly kind: 'void' }
  | { readonly kind: 'scalar'; readonly type: ColumnType }
  /** A single row of a table (`RETURNS public.<table>`). */
  | { readonly kind: 'row'; readonly table: TableName }
  /** `RETURNS TABLE (...)`: a set of records. */
  | { readonly kind: 'table'; readonly columns: Readonly<Record<string, ColumnSpec>> };

export interface FunctionSpec {
  /** Arguments in declaration order; `hasDefault` marks parameters with a default. */
  readonly args: Readonly<Record<string, ColumnSpec>>;
  readonly returns: ReturnSpec;
  /** SECURITY DEFINER (runs with the owner's rights; must check the caller itself). */
  readonly securityDefiner: boolean;
}

/** Every non-trigger function in `public`, with its argument names in declaration order. */
export const FUNCTIONS = {
  claim_automation_jobs: { args: { p_limit: dflt('integer') }, returns: { kind: 'scalar', type: 'jsonb' }, securityDefiner: true },
  finish_automation_job: { args: { p_id: req('uuid'), p_token: req('uuid'), p_summary: optDflt('jsonb') }, returns: { kind: 'scalar', type: 'text' }, securityDefiner: true },
  fail_automation_job: { args: { p_id: req('uuid'), p_token: req('uuid'), p_code: req('text') }, returns: { kind: 'void' }, securityDefiner: true },
  authorize_automation_worker: { args: { p_credential: req('text') }, returns: { kind: 'scalar', type: 'boolean' }, securityDefiner: true },
  plan_automation_jobs: { args: { p_limit: dflt('integer') }, returns: { kind: 'scalar', type: 'integer' }, securityDefiner: true },
  automation_outcomes: { args: { p_workspace_id: req('uuid') }, returns: { kind: 'scalar', type: 'jsonb' }, securityDefiner: true },
  accept_invitation: {
    args: { p_token: req('text') },
    returns: { kind: 'scalar', type: 'uuid' },
    securityDefiner: true,
  },
  analytics_time_summary: {
    args: {
      p_workspace_id: req('uuid'),
      p_to: req('date'),
      p_time_zone: req('text'),
      p_from: optDflt('date'),
      p_bucket: oneOf(optDflt('text'), ['day', 'week', 'month']),
      p_user_ids: optDflt('uuid[]'),
      p_project_id: optDflt('uuid'),
      p_unattributed: optDflt('boolean'),
      p_application_id: optDflt('text'),
    },
    returns: {
      kind: 'table',
      columns: {
        dimension: oneOf(req('text'), ['total', 'period', 'member', 'project', 'task', 'application']),
        bucket_start: opt('date'),
        user_id: opt('uuid'),
        application_id: opt('text'),
        application_name: opt('text'),
        project_id: opt('uuid'),
        task_id: opt('uuid'),
        unattributed: opt('boolean'),
        active_ms: req('bigint'),
        idle_ms: req('bigint'),
        entry_count: req('integer'),
        overlap_ms: req('bigint'),
        teammates_visible: opt('boolean'),
      },
    },
    // SECURITY INVOKER: RLS on time_entries decides whose time is counted.
    securityDefiner: false,
  },
  create_invitation: {
    args: { p_workspace_id: req('uuid'), p_email: req('text'), p_role: dflt('enum:workspace_role') },
    returns: {
      kind: 'table',
      columns: { invitation_id: req('uuid'), token: req('text'), expires_at: req('timestamptz') },
    },
    securityDefiner: true,
  },
  create_workspace: {
    args: { p_name: req('text') },
    returns: { kind: 'row', table: 'workspaces' },
    securityDefiner: true,
  },
  my_workspaces: {
    args: {},
    returns: {
      kind: 'table',
      columns: {
        workspace_id: req('uuid'),
        name: req('text'),
        role: req('enum:workspace_role'),
        time_entry_visibility: req('enum:time_entry_visibility'),
        joined_at: req('timestamptz'),
      },
    },
    securityDefiner: true,
  },
  remove_member: {
    args: { p_workspace_id: req('uuid'), p_user_id: req('uuid') },
    returns: { kind: 'void' },
    securityDefiner: true,
  },
  revoke_invitation: {
    args: { p_invitation_id: req('uuid') },
    returns: { kind: 'void' },
    securityDefiner: true,
  },
  set_member_role: {
    args: { p_workspace_id: req('uuid'), p_user_id: req('uuid'), p_role: req('enum:workspace_role') },
    returns: { kind: 'void' },
    securityDefiner: true,
  },
  set_time_entry_attribution: {
    args: { p_entry_ids: req('uuid[]'), p_project_id: optDflt('uuid'), p_task_id: optDflt('uuid') },
    returns: { kind: 'scalar', type: 'integer' },
    // SECURITY INVOKER: RLS limits the update to the caller's own entries.
    securityDefiner: false,
  },
  set_time_entry_visibility: {
    args: { p_workspace_id: req('uuid'), p_visibility: req('enum:time_entry_visibility') },
    returns: { kind: 'void' },
    securityDefiner: true,
  },
  sync_time_entries: {
    args: { p_workspace_id: req('uuid'), p_entries: req('jsonb') },
    returns: {
      kind: 'table',
      columns: {
        entry_id: opt('uuid'),
        status: oneOf(req('text'), SYNC_ENTRY_STATUSES),
        detail: opt('text'),
      },
    },
    // SECURITY INVOKER: every insert is checked by RLS as the calling user.
    securityDefiner: false,
  },
  set_live_activity: {
    args: { p_workspace_id: req('uuid'), p_device_id: req('uuid'), p_interval: req('jsonb'), p_uploaded: req('boolean') },
    returns: { kind: 'void' },
    // Clients can't write live_activity; this writes the caller's own row.
    securityDefiner: true,
  },
  reorder_project_milestones: {
    args: { p_project_id: req('uuid'), p_milestone_ids: req('uuid[]') },
    returns: { kind: 'void' },
    // SECURITY INVOKER: RLS decides which milestones the caller may move.
    securityDefiner: false,
  },
  preview_project_report: {
    args: { p_project_id: req('uuid'), p_options: req('jsonb') },
    returns: { kind: 'scalar', type: 'jsonb' },
    securityDefiner: true,
  },
  publish_project_report: {
    args: { p_project_id: req('uuid'), p_options: req('jsonb'), p_expected: req('jsonb'), p_report_id: req('uuid') },
    returns: { kind: 'scalar', type: 'uuid' },
    securityDefiner: true,
  },
  create_project_report_link: {
    args: { p_report_id: req('uuid'), p_expires_at: req('timestamptz') },
    returns: {
      kind: 'table',
      columns: { link_id: req('uuid'), token: req('text'), expires_at: req('timestamptz') },
    },
    securityDefiner: true,
  },
  revoke_project_report_link: {
    args: { p_link_id: req('uuid') },
    returns: { kind: 'void' },
    securityDefiner: true,
  },
  read_shared_project_report: {
    args: { p_token: req('text') },
    returns: { kind: 'scalar', type: 'jsonb' },
    // The one function anon may execute: it checks the token itself.
    securityDefiner: true,
  },
} as const satisfies Record<string, FunctionSpec>;

export type FunctionName = keyof typeof FUNCTIONS;

// ---------------------------------------------------------------------------------------------
// Compile-time cross-checks: this description ⇄ the `Database` type. A mismatch fails `tsc` with
// the offending table/function names in the error message.
// ---------------------------------------------------------------------------------------------

type Equals<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Simplify<T> = { [K in keyof T]: T[K] };
/** `T` must be `never`; otherwise the error message names what is in `T`. */
type ExpectNever<T extends never> = T;
type ExpectTrue<T extends true> = T;
type Failing<R> = { [K in keyof R]: R[K] extends true ? never : K }[keyof R];
type DeepMutable<T> = T extends readonly unknown[] | object ? { -readonly [K in keyof T]: DeepMutable<T[K]> } : T;

type Schema = Database['public'];

type TsBase<T> = T extends 'uuid' | 'text' | 'timestamptz' | 'date'
  ? string
  : T extends 'bigint' | 'integer'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends 'jsonb'
        ? Json
        : T extends `enum:${infer E extends EnumName}`
          ? Schema['Enums'][E]
          : never;
type TsType<T> = T extends `${infer B}[]` ? TsBase<B>[] : TsBase<T>;
type ValueOf<C> = C extends { readonly values: readonly (infer V)[] } ? V : C extends { readonly type: infer T } ? TsType<T> : never;
type Nullable<C> = C extends { readonly nullable: true } ? null : never;
type IsRequired<C> = C extends { readonly nullable: false; readonly hasDefault: false } ? true : false;

type RowOf<S> = { -readonly [K in keyof S]: ValueOf<S[K]> | Nullable<S[K]> };
type InsertOf<S> = Simplify<
  { -readonly [K in keyof S as IsRequired<S[K]> extends true ? K : never]: ValueOf<S[K]> | Nullable<S[K]> } & {
    -readonly [K in keyof S as IsRequired<S[K]> extends true ? never : K]?: ValueOf<S[K]> | Nullable<S[K]>;
  }
>;
type UpdateOf<S> = { -readonly [K in keyof S]?: ValueOf<S[K]> | Nullable<S[K]> };

type Columns = typeof TABLE_COLUMNS;

type _TableNames = ExpectTrue<Equals<keyof Schema['Tables'], TableName>>;
type _Rows = ExpectNever<Failing<{ [T in TableName]: Equals<Schema['Tables'][T]['Row'], RowOf<Columns[T]>> }>>;
type _Inserts = ExpectNever<Failing<{ [T in TableName]: Equals<Schema['Tables'][T]['Insert'], InsertOf<Columns[T]>> }>>;
type _Updates = ExpectNever<Failing<{ [T in TableName]: Equals<Schema['Tables'][T]['Update'], UpdateOf<Columns[T]>> }>>;
type _Relationships = ExpectNever<
  Failing<{
    [T in TableName]: Equals<Schema['Tables'][T]['Relationships'], DeepMutable<(typeof TABLE_RELATIONSHIPS)[T]>>;
  }>
>;
type _Enums = ExpectNever<
  Failing<{ [E in EnumName]: Equals<Schema['Enums'][E], (typeof Constants)['public']['Enums'][E][number]> }>
>;
type _EnumNames = ExpectTrue<Equals<EnumName, keyof (typeof Constants)['public']['Enums']>>;
type _EndReasons = ExpectTrue<Equals<TimeEntryEndReason, (typeof TIME_ENTRY_END_REASONS)[number]>>;

type Functions = typeof FUNCTIONS;
type ArgsOf<A> = keyof A extends never ? never : InsertOf<A>;
type ReturnsOf<R> = R extends { readonly kind: 'void' }
  ? undefined
  : R extends { readonly kind: 'scalar'; readonly type: infer T }
    ? TsType<T>
    : R extends { readonly kind: 'row'; readonly table: infer T extends TableName }
      ? Schema['Tables'][T]['Row']
      : R extends { readonly kind: 'table'; readonly columns: infer C }
        ? RowOf<C>[]
        : never;

type _FunctionNames = ExpectTrue<Equals<keyof Schema['Functions'], FunctionName>>;
type _FunctionArgs = ExpectNever<
  Failing<{ [F in FunctionName]: Equals<Schema['Functions'][F]['Args'], ArgsOf<Functions[F]['args']>> }>
>;
type _FunctionReturns = ExpectNever<
  Failing<{ [F in FunctionName]: Equals<Schema['Functions'][F]['Returns'], ReturnsOf<Functions[F]['returns']>> }>
>;

/** Referenced so `noUnusedLocals` keeps the assertions without exporting them. */
export type SchemaAssertions = [
  _TableNames,
  _Rows,
  _Inserts,
  _Updates,
  _Relationships,
  _Enums,
  _EnumNames,
  _EndReasons,
  _FunctionNames,
  _FunctionArgs,
  _FunctionReturns,
];
