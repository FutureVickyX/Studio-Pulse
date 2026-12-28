-- Studio Pulse Phase 4B — 17: external integrations (outgoing webhooks, Slack, Google Calendar,
-- Figma).
--
-- Additive only. No existing table, column, policy or function is replaced or relaxed. The new
-- triggers on projects, tasks, project_activity, notifications and workspace_members cannot fail
-- the write that fires them.
--  1. integration_connections says which provider is connected, for a workspace (Slack) or for one
--     member (Google Calendar, Figma). Tokens are in private.integration_tokens, encrypted by the
--     Edge functions with a key the database never sees. Deleting a token queues its revocation.
--  2. private.integration_authorizations holds the OAuth states: only a hash, single use, ten
--     minutes, tied to the member who started.
--  3. webhook_endpoints and slack_routes say which events go where. Owners and admins only.
--  4. An outbox: private.integration_events (a small snapshot, kept 30 days), _deliveries (one per
--     destination, with claims, leases and backoff) and _attempts. An event is stored only when a
--     destination wants it.
--  5. slack_links sends a member's own notifications to their own Slack account: it reuses the
--     rows Phase 3 already creates after preferences and quiet hours.
--  6. calendar_sync_settings, private.calendar_syncs and private.calendar_links: one member's
--     deadlines in one Google calendar. The plan compares what should be there with what was last
--     written, and event IDs derive from the row and a generation, so a repeat makes no duplicate.
--  7. figma_files: the name, type and last edit of a linked file.
-- Functions whose first argument is p_user are called by the Edge functions after they verified
-- that member's session. They check the member's role themselves and only service_role may run them.
-- Tests: tests/integration/supabase/integrations*.test.ts, plus privileges, anon and the schema
-- suite (tests/unit/database/schema.test.ts).

-- ---------------------------------------------------------------------------------------------
-- 1. Connections and tokens
-- ---------------------------------------------------------------------------------------------

create table public.integration_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in ('slack', 'google_calendar', 'figma')),
  -- Null for the workspace's own connection (Slack); otherwise the member it belongs to.
  user_id uuid references public.profiles (id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'needs_reconnect', 'disconnected')),
  error_code text check (error_code in ('revoked', 'refresh_failed', 'missing_scope', 'account_inactive', 'unreadable')),
  account_label text check (char_length(account_label) between 1 and 200),
  -- The provider's own ID for what is connected (a Slack workspace). Not a secret.
  external_id text check (char_length(external_id) between 1 and 200),
  connected_by uuid references auth.users (id) on delete set null,
  connected_at timestamptz not null default now(),
  last_success_at timestamptz,
  updated_at timestamptz not null default now(),
  unique nulls not distinct (workspace_id, provider, user_id),
  check ((provider = 'slack') = (user_id is null))
);
create index integration_connections_user on public.integration_connections (user_id) where user_id is not null;
create index integration_connections_connected_by on public.integration_connections (connected_by)
  where connected_by is not null;

-- secret is ciphertext. The owner is repeated here because it is part of what the ciphertext is
-- bound to, and the connection row is already gone when a cascade deletes this one.
create table private.integration_tokens (
  connection_id uuid primary key references public.integration_connections (id) on delete cascade,
  provider text not null,
  workspace_id uuid not null,
  user_id uuid,
  external_id text,
  secret text not null check (octet_length(secret) between 1 and 8192),
  scopes text not null default '' check (char_length(scopes) <= 2000),
  expires_at timestamptz,
  -- One refresh at a time: a provider that rotates refresh tokens accepts each only once.
  refresh_claim uuid,
  refresh_until timestamptz,
  updated_at timestamptz not null default now()
);

create table private.integration_revocations (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('slack', 'google_calendar')),
  workspace_id uuid not null,
  user_id uuid,
  external_id text,
  secret text not null,
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index integration_revocations_due on private.integration_revocations (run_after);

create table private.integration_authorizations (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  purpose text not null check (purpose in ('slack', 'slack_link', 'google_calendar', 'figma')),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  secret text not null check (octet_length(secret) between 1 and 8192),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);
create index integration_authorizations_user on private.integration_authorizations (user_id, created_at);
create index integration_authorizations_workspace on private.integration_authorizations (workspace_id);

-- ---------------------------------------------------------------------------------------------
-- 2. Destinations: webhooks and Slack
-- ---------------------------------------------------------------------------------------------

create table public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Null: every project, and tasks without one.
  project_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- https on the default port, a lowercase public DNS name (no IP address: the last label starts
  -- with a letter), no user information and no fragment. The worker also checks where it resolves.
  url text not null check (
    char_length(url) <= 2048
    and url ~ '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]([a-z0-9-]{0,61}[a-z0-9])?([/?][^[:space:][:cntrl:]#\\]*)?$'
    and url !~ '^https://([a-z0-9-]+[.])*(localhost|local|localdomain|internal|intranet|lan|arpa|onion|test|invalid)([/?]|$)'
  ),
  events text[] not null check (
    cardinality(events) between 1 and 30
    and array_position(events, null) is null
    and events <@ array[
      'project.created', 'project.status_changed',
      'task.created', 'task.assigned', 'task.status_changed', 'task.completed',
      'task.due_date_changed', 'task.deleted',
      'milestone.created', 'milestone.status_changed', 'milestone.rescheduled',
      'milestone.archived', 'milestone.restored',
      'deliverable.created', 'deliverable.status_changed', 'deliverable.rescheduled',
      'deliverable.archived', 'deliverable.restored']::text[]
  ),
  active boolean not null default true,
  -- Why the worker paused it; null while it is active or when a person paused it.
  paused_reason text check (paused_reason in ('gone', 'failing')),
  failure_count integer not null default 0 check (failure_count >= 0),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);
create index webhook_endpoints_workspace on public.webhook_endpoints (workspace_id) where active;
create index webhook_endpoints_project on public.webhook_endpoints (project_id, workspace_id) where project_id is not null;
create index webhook_endpoints_created_by on public.webhook_endpoints (created_by) where created_by is not null;

create table private.webhook_secrets (
  endpoint_id uuid primary key references public.webhook_endpoints (id) on delete cascade,
  secret text not null check (octet_length(secret) between 1 and 2048),
  previous_secret text,
  previous_until timestamptz,
  updated_at timestamptz not null default now(),
  check ((previous_secret is null) = (previous_until is null))
);

create table public.slack_routes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid,
  channel_id text not null check (channel_id ~ '^[CG][A-Z0-9]{2,30}$'),
  channel_name text not null check (char_length(channel_name) between 1 and 100),
  events text[] not null check (
    cardinality(events) between 1 and 30
    and array_position(events, null) is null
    and events <@ array[
      'project.created', 'project.status_changed',
      'task.created', 'task.assigned', 'task.status_changed', 'task.completed',
      'task.due_date_changed', 'task.deleted',
      'milestone.created', 'milestone.status_changed', 'milestone.rescheduled',
      'milestone.archived', 'milestone.restored',
      'deliverable.created', 'deliverable.status_changed', 'deliverable.rescheduled',
      'deliverable.archived', 'deliverable.restored']::text[]
  ),
  active boolean not null default true,
  error_code text check (error_code in ('channel_not_found', 'not_in_channel', 'is_archived', 'restricted')),
  last_success_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (workspace_id, project_id, channel_id),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);
create index slack_routes_project on public.slack_routes (project_id, workspace_id) where project_id is not null;
create index slack_routes_created_by on public.slack_routes (created_by) where created_by is not null;

-- A member's own Slack account, proven by signing in to Slack. Never typed in or set for someone else.
create table public.slack_links (
  workspace_id uuid not null,
  user_id uuid not null,
  slack_user_id text not null check (slack_user_id ~ '^[UW][A-Z0-9]{2,30}$'),
  kinds text[] not null default array['assigned', 'review', 'due_soon', 'due_today', 'overdue']::text[] check (
    array_position(kinds, null) is null
    and kinds <@ array['assigned', 'review', 'completed', 'due_soon', 'due_today', 'overdue',
      'awaiting_review', 'inactive', 'daily', 'weekly']::text[]
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id),
  foreign key (workspace_id, user_id) references public.workspace_members (workspace_id, user_id) on delete cascade
);
create index slack_links_user on public.slack_links (user_id);

-- ---------------------------------------------------------------------------------------------
-- 3. Google Calendar and Figma
-- ---------------------------------------------------------------------------------------------

create table public.calendar_sync_settings (
  workspace_id uuid not null,
  user_id uuid not null default auth.uid(),
  tasks text not null default 'mine' check (tasks in ('none', 'mine', 'all')),
  milestones boolean not null default false,
  -- Null: every project, and tasks without one.
  project_ids uuid[] check (cardinality(project_ids) between 1 and 200 and array_position(project_ids, null) is null),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id),
  foreign key (workspace_id, user_id) references public.workspace_members (workspace_id, user_id) on delete cascade
);
create index calendar_sync_settings_user on public.calendar_sync_settings (user_id);

create table private.calendar_syncs (
  connection_id uuid primary key references public.integration_connections (id) on delete cascade,
  calendar_id text check (char_length(calendar_id) between 1 and 1000),
  -- When the calendar was last confirmed to exist for the connected account.
  verified_at timestamptz,
  next_run_at timestamptz not null default now(),
  claim_token uuid,
  lease_until timestamptz,
  failures integer not null default 0,
  last_error text
);
create index calendar_syncs_due on private.calendar_syncs (next_run_at);

-- generation goes up with each removal, because Google never lets a deleted event's ID be used again.
-- hash is what the event holds, as private.calendar_items computes it, and null when there is none.
-- From before a request is sent until its answer is recorded it is 'adding' or 'changing', so a lost
-- answer is always made good. refused is content Google wouldn't take: it isn't sent again until it
-- changes.
create table private.calendar_links (
  connection_id uuid not null references private.calendar_syncs (connection_id) on delete cascade,
  source_kind text not null check (source_kind in ('task', 'milestone')),
  source_id uuid not null,
  generation integer not null default 0 check (generation >= 0),
  hash text,
  refused text,
  updated_at timestamptz not null default now(),
  primary key (connection_id, source_kind, source_id)
);

create table public.figma_files (
  resource_id uuid primary key,
  workspace_id uuid not null,
  file_key text not null check (file_key ~ '^[A-Za-z0-9]{10,128}$'),
  name text not null check (char_length(name) between 1 and 300),
  editor_type text check (char_length(editor_type) <= 40),
  last_edited_at timestamptz,
  status text not null default 'ok' check (status in ('ok', 'unavailable')),
  -- The member whose Figma access the details came from.
  linked_by uuid not null references public.profiles (id) on delete cascade,
  fetched_at timestamptz not null default now(),
  next_refresh_at timestamptz not null default now() + interval '6 hours',
  foreign key (resource_id, workspace_id) references public.project_resources (id, workspace_id) on delete cascade
);
create index figma_files_resource on public.figma_files (resource_id, workspace_id);
create index figma_files_linked_by on public.figma_files (linked_by, workspace_id);
create index figma_files_refresh on public.figma_files (next_refresh_at);

-- ---------------------------------------------------------------------------------------------
-- 4. The outbox
-- ---------------------------------------------------------------------------------------------

create table private.integration_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid,
  kind text not null,
  subject_id uuid,
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 8000),
  created_at timestamptz not null default now()
);
create index integration_events_workspace on private.integration_events (workspace_id);
create index integration_events_created on private.integration_events (created_at);

create table private.integration_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  event_id uuid references private.integration_events (id) on delete cascade,
  notification_id uuid unique references public.notifications (id) on delete cascade,
  endpoint_id uuid references public.webhook_endpoints (id) on delete cascade,
  route_id uuid references public.slack_routes (id) on delete cascade,
  recipient_id uuid references public.profiles (id) on delete cascade,
  state text not null default 'pending'
    check (state in ('pending', 'processing', 'retry', 'delivered', 'failed', 'skipped')),
  attempts integer not null default 0,
  tries_left integer not null default 7 check (tries_left between 0 and 7),
  run_after timestamptz not null default now(),
  claim_token uuid,
  lease_until timestamptz,
  last_status integer,
  last_error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (event_id, endpoint_id),
  unique (event_id, route_id),
  check (num_nonnulls(endpoint_id, route_id, recipient_id) = 1),
  check ((recipient_id is null) = (event_id is not null) and (recipient_id is null) = (notification_id is null)),
  check ((state = 'processing') = (claim_token is not null) and (claim_token is null) = (lease_until is null))
);
create index integration_deliveries_due on private.integration_deliveries (run_after)
  where state in ('pending', 'processing', 'retry');
create index integration_deliveries_endpoint on private.integration_deliveries (endpoint_id, created_at desc)
  where endpoint_id is not null;
create index integration_deliveries_route on private.integration_deliveries (route_id, created_at desc)
  where route_id is not null;
create index integration_deliveries_recipient on private.integration_deliveries (recipient_id)
  where recipient_id is not null;
create index integration_deliveries_workspace on private.integration_deliveries (workspace_id);

create table private.integration_attempts (
  delivery_id uuid not null references private.integration_deliveries (id) on delete cascade,
  attempt integer not null,
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  outcome text,
  status integer,
  error text,
  primary key (delivery_id, attempt)
);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- The role of a member the Edge function has verified; null for anyone who is not an active member.
create function private.member_role(p_user uuid, p_workspace uuid)
returns public.workspace_role
language sql stable security definer
set search_path = ''
as $$
  select role from public.workspace_members
  where workspace_id = p_workspace and user_id = p_user and status = 'active';
$$;

create function private.require_member(p_user uuid, p_workspace uuid, p_admin boolean)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.workspace_role := private.member_role(p_user, p_workspace);
begin
  if v_role is null then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  if p_admin and v_role not in ('owner', 'admin') then
    raise exception 'only owners and admins can manage this integration' using errcode = '42501';
  end if;
end;
$$;

create function private.integration_person(p_user uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('id', id, 'name', display_name) from public.profiles where id = p_user;
$$;

create function private.integration_wanted(p_workspace uuid, p_project uuid, p_kind text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.webhook_endpoints e
    where e.workspace_id = p_workspace and e.active and p_kind = any (e.events)
      and (e.project_id is null or e.project_id = p_project)
  ) or exists (
    select 1 from public.slack_routes r
    join public.integration_connections c
      on c.workspace_id = r.workspace_id and c.provider = 'slack' and c.status <> 'disconnected'
    where r.workspace_id = p_workspace and r.active and p_kind = any (r.events)
      and (r.project_id is null or r.project_id = p_project)
  );
$$;

-- Stores an event and one delivery per destination. The rows it points at are locked against
-- deletion (destinations being deleted are skipped), because a foreign key fails only at the end
-- of the statement, outside the caller's exception block, and would then fail the member's write.
-- A role change or a removal holds the workspace row for a moment. This waits for it at most half a
-- second, which is less than the server's deadlock check, and then the event is lost with a warning.
create function private.record_integration_event(
  p_workspace uuid, p_project uuid, p_kind text, p_subject uuid, p_data jsonb)
returns void
language plpgsql security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
declare
  v_event uuid;
begin
  perform 1 from public.workspaces where id = p_workspace for key share;
  if not found then
    return;
  end if;
  insert into private.integration_events (workspace_id, project_id, kind, subject_id, data)
  values (p_workspace, p_project, p_kind, p_subject,
    p_data || jsonb_build_object(
      'project', (select jsonb_build_object('id', id, 'name', name, 'status', status)
                  from public.projects where id = p_project),
      'actor', private.integration_person(auth.uid())))
  returning id into v_event;

  insert into private.integration_deliveries (workspace_id, event_id, endpoint_id)
  select p_workspace, v_event, e.id from public.webhook_endpoints e
  where e.workspace_id = p_workspace and e.active and p_kind = any (e.events)
    and (e.project_id is null or e.project_id = p_project)
  for key share skip locked;

  insert into private.integration_deliveries (workspace_id, event_id, route_id)
  select p_workspace, v_event, r.id from public.slack_routes r
  where r.workspace_id = p_workspace and r.active and p_kind = any (r.events)
    and (r.project_id is null or r.project_id = p_project)
    and exists (select 1 from public.integration_connections c
                where c.workspace_id = p_workspace and c.provider = 'slack' and c.status <> 'disconnected')
  for key share skip locked;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Trigger functions. Every one that watches a member's own write catches everything: an
-- integration may miss an event, but it may not fail the save. The warning holds no row data.
-- ---------------------------------------------------------------------------------------------

create function private.integration_events_from_tasks()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.tasks;
  v_change jsonb;
  v_kind text;
  v_data jsonb;
begin
  t := case when tg_op = 'DELETE' then old else new end;
  for v_kind, v_change in
    select k, c from (values
      ('task.created', null::jsonb, tg_op = 'INSERT'),
      ('task.deleted', null, tg_op = 'DELETE'),
      ('task.assigned', null,
        (tg_op = 'INSERT' and new.assignee_id is not null)
        or (tg_op = 'UPDATE' and new.assignee_id is not null and new.assignee_id is distinct from old.assignee_id)),
      ('task.completed', null,
        tg_op = 'UPDATE' and new.status = 'done' and old.status <> 'done'),
      ('task.status_changed',
        case when tg_op = 'UPDATE' then jsonb_build_object('from', old.status, 'to', new.status) end,
        tg_op = 'UPDATE' and new.status <> old.status and new.status <> 'done'),
      ('task.due_date_changed',
        case when tg_op = 'UPDATE' then jsonb_build_object('from', old.due_date, 'to', new.due_date) end,
        tg_op = 'UPDATE' and new.due_date is distinct from old.due_date)
    ) as events (k, c, happened)
    where happened
  loop
    if private.integration_wanted(t.workspace_id, t.project_id, v_kind) then
      v_data := jsonb_build_object('task', jsonb_build_object('id', t.id, 'title', t.title,
        'status', t.status, 'priority', t.priority, 'dueDate', t.due_date,
        'assignee', private.integration_person(t.assignee_id)));
      if v_change is not null then
        v_data := v_data || jsonb_build_object('change', v_change);
      end if;
      perform private.record_integration_event(t.workspace_id, t.project_id, v_kind, t.id, v_data);
    end if;
  end loop;
  return null;
exception when others then
  raise warning 'integration event not recorded (%)', sqlstate;
  return null;
end;
$$;

create function private.integration_events_from_projects()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.integration_wanted(new.workspace_id, new.id, 'project.created') then
    perform private.record_integration_event(new.workspace_id, new.id, 'project.created', new.id, '{}');
  end if;
  return null;
exception when others then
  raise warning 'integration event not recorded (%)', sqlstate;
  return null;
end;
$$;

-- Project status, milestones and deliverables: the activity feed already decided what happened.
create function private.integration_events_from_activity()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_data jsonb := '{}';
begin
  if new.kind !~ '^(project_status_|milestone_|deliverable_)' then
    return null;
  end if;
  v_kind := regexp_replace(new.kind, '_', '.');
  if not private.integration_wanted(new.workspace_id, new.project_id, v_kind) then
    return null;
  end if;
  if v_kind like 'milestone.%' then
    select jsonb_build_object('milestone', jsonb_build_object('id', id, 'title', title,
      'status', status, 'targetDate', target_date)) into v_data
    from public.project_milestones where id = new.subject_id;
  elsif v_kind like 'deliverable.%' then
    select jsonb_build_object('deliverable', jsonb_build_object('id', id, 'title', title,
      'status', status, 'dueDate', due_date)) into v_data
    from public.project_deliverables where id = new.subject_id;
  end if;
  if new.payload ? 'from' or new.payload ? 'to' then
    v_data := v_data || jsonb_build_object('change',
      jsonb_build_object('from', new.payload -> 'from', 'to', new.payload -> 'to'));
  end if;
  perform private.record_integration_event(new.workspace_id, new.project_id, v_kind, new.subject_id, v_data);
  return null;
exception when others then
  raise warning 'integration event not recorded (%)', sqlstate;
  return null;
end;
$$;

-- A notification goes to the recipient's own Slack account when they linked one and chose its kind.
create function private.integration_deliveries_from_notifications()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into private.integration_deliveries (workspace_id, notification_id, recipient_id)
  select new.workspace_id, new.id, l.user_id
  from public.slack_links l
  join public.integration_connections c
    on c.workspace_id = l.workspace_id and c.provider = 'slack' and c.status <> 'disconnected'
  where l.workspace_id = new.workspace_id and l.user_id = new.recipient_id and new.kind = any (l.kinds);
  return null;
exception when others then
  raise warning 'slack notice not queued (%)', sqlstate;
  return null;
end;
$$;

-- Leaving a workspace ends the member's own connections in it. Deleting a token queues its revocation.
create function private.integration_member_left()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_workspace uuid := old.workspace_id;
  v_user uuid := old.user_id;
begin
  if tg_op = 'UPDATE' and new.status = 'active' then
    return null;
  end if;
  delete from public.integration_connections where workspace_id = v_workspace and user_id = v_user;
  delete from public.slack_links where workspace_id = v_workspace and user_id = v_user;
  delete from public.calendar_sync_settings where workspace_id = v_workspace and user_id = v_user;
  delete from public.figma_files where workspace_id = v_workspace and linked_by = v_user;
  delete from private.integration_authorizations where workspace_id = v_workspace and user_id = v_user;
  return null;
exception when others then
  raise warning 'integrations of a former member not removed (%)', sqlstate;
  return null;
end;
$$;

-- Figma has no way to revoke a token, so only the others are queued.
create function private.integration_tokens_queue_revocation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.provider in ('slack', 'google_calendar') then
    insert into private.integration_revocations (provider, workspace_id, user_id, external_id, secret)
    values (old.provider, old.workspace_id, old.user_id, old.external_id, old.secret);
  end if;
  return old;
end;
$$;

create function private.webhook_endpoints_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.name := btrim(new.name);
  if (new.active and not old.active) or new.url <> old.url then
    new.failure_count := 0;
    new.paused_reason := null;
  end if;
  return new;
end;
$$;

create function private.slack_routes_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.active and not old.active) or new.channel_id <> old.channel_id then
    new.error_code := null;
  end if;
  return new;
end;
$$;

-- What was waiting for a paused destination is not sent later in one burst. An admin can resend it.
create function private.integration_destination_paused()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update private.integration_deliveries
  set state = 'skipped', last_error = 'paused', finished_at = now(), claim_token = null, lease_until = null
  where state in ('pending', 'retry')
    and ((tg_table_name = 'webhook_endpoints' and endpoint_id = new.id)
      or (tg_table_name = 'slack_routes' and route_id = new.id));
  return null;
end;
$$;

create function private.slack_routes_limit()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.slack_routes where workspace_id = new.workspace_id) >= 50 then
    raise exception 'a workspace can have up to 50 Slack channels' using errcode = '54000';
  end if;
  return new;
end;
$$;

create function private.calendar_settings_changed()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update private.calendar_syncs s set next_run_at = now()
  from public.integration_connections c
  where c.id = s.connection_id and c.provider = 'google_calendar'
    and c.workspace_id = new.workspace_id and c.user_id = new.user_id;
  return null;
end;
$$;

-- Details belong to the address they were read from.
create function private.figma_files_url_changed()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from public.figma_files where resource_id = new.id;
  return null;
end;
$$;

create trigger tasks_integration_events after insert or update or delete on public.tasks
  for each row execute function private.integration_events_from_tasks();
create trigger projects_integration_events after insert on public.projects
  for each row execute function private.integration_events_from_projects();
create trigger project_activity_integration_events after insert on public.project_activity
  for each row execute function private.integration_events_from_activity();
create trigger notifications_integration_deliveries after insert on public.notifications
  for each row execute function private.integration_deliveries_from_notifications();
create trigger workspace_members_integrations after update of status or delete on public.workspace_members
  for each row execute function private.integration_member_left();
create trigger integration_tokens_revocation before delete on private.integration_tokens
  for each row execute function private.integration_tokens_queue_revocation();

create trigger integration_connections_updated_at before update on public.integration_connections
  for each row execute function public.set_updated_at();
create trigger webhook_endpoints_updated_at before update on public.webhook_endpoints
  for each row execute function public.set_updated_at();
create trigger webhook_endpoints_workspace_fixed before update on public.webhook_endpoints
  for each row execute function public.prevent_workspace_change();
create trigger webhook_endpoints_state before update on public.webhook_endpoints
  for each row execute function private.webhook_endpoints_before_update();
create trigger webhook_endpoints_paused after update of active on public.webhook_endpoints
  for each row when (old.active and not new.active) execute function private.integration_destination_paused();
create trigger slack_routes_limit before insert on public.slack_routes
  for each row execute function private.slack_routes_limit();
create trigger slack_routes_updated_at before update on public.slack_routes
  for each row execute function public.set_updated_at();
create trigger slack_routes_workspace_fixed before update on public.slack_routes
  for each row execute function public.prevent_workspace_change();
create trigger slack_routes_state before update on public.slack_routes
  for each row execute function private.slack_routes_before_update();
create trigger slack_routes_paused after update of active on public.slack_routes
  for each row when (old.active and not new.active) execute function private.integration_destination_paused();
create trigger slack_links_updated_at before update on public.slack_links
  for each row execute function public.set_updated_at();
create trigger calendar_sync_settings_updated_at before update on public.calendar_sync_settings
  for each row execute function public.set_updated_at();
create trigger calendar_sync_settings_changed after insert or update on public.calendar_sync_settings
  for each row execute function private.calendar_settings_changed();
create trigger project_resources_figma after update of url on public.project_resources
  for each row when (old.url is distinct from new.url) execute function private.figma_files_url_changed();

-- ---------------------------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------------------------

alter table public.integration_connections enable row level security;
alter table public.webhook_endpoints enable row level security;
alter table public.slack_routes enable row level security;
alter table public.slack_links enable row level security;
alter table public.calendar_sync_settings enable row level security;
alter table public.figma_files enable row level security;
alter table private.integration_tokens enable row level security;
alter table private.integration_revocations enable row level security;
alter table private.integration_authorizations enable row level security;
alter table private.webhook_secrets enable row level security;
alter table private.calendar_syncs enable row level security;
alter table private.calendar_links enable row level security;
alter table private.integration_events enable row level security;
alter table private.integration_deliveries enable row level security;
alter table private.integration_attempts enable row level security;

-- Members see that the workspace uses Slack; a personal connection is that member's own.
create policy integration_connections_select on public.integration_connections for select to authenticated
  using (private.is_workspace_member(workspace_id) and (user_id is null or user_id = (select auth.uid())));

-- A webhook address can itself hold a secret, so only the people who manage it see it.
create policy webhook_endpoints_select on public.webhook_endpoints for select to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));
create policy webhook_endpoints_update on public.webhook_endpoints for update to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  with check (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));
create policy webhook_endpoints_delete on public.webhook_endpoints for delete to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));

create policy slack_routes_select on public.slack_routes for select to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));
create policy slack_routes_insert on public.slack_routes for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[])
  );
create policy slack_routes_update on public.slack_routes for update to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  with check (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));
create policy slack_routes_delete on public.slack_routes for delete to authenticated
  using (private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]));

create policy slack_links_select on public.slack_links for select to authenticated
  using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));
create policy slack_links_update on public.slack_links for update to authenticated
  using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id))
  with check (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));
create policy slack_links_delete on public.slack_links for delete to authenticated
  using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));

create policy calendar_sync_settings_select on public.calendar_sync_settings for select to authenticated
  using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));
create policy calendar_sync_settings_insert on public.calendar_sync_settings for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));
create policy calendar_sync_settings_update on public.calendar_sync_settings for update to authenticated
  using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id))
  with check (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));

create policy figma_files_select on public.figma_files for select to authenticated
  using (private.is_workspace_member(workspace_id));

revoke all on public.integration_connections, public.webhook_endpoints, public.slack_routes,
  public.slack_links, public.calendar_sync_settings, public.figma_files
from public, anon, authenticated;
grant select on public.integration_connections, public.webhook_endpoints, public.slack_routes,
  public.slack_links, public.calendar_sync_settings, public.figma_files
to authenticated;
-- An endpoint is created with its signing secret, so only the Edge function inserts one.
grant update (name, url, events, project_id, active), delete on public.webhook_endpoints to authenticated;
grant insert (id, workspace_id, project_id, channel_id, channel_name, events, active, created_by),
  update (channel_id, channel_name, events, project_id, active), delete
on public.slack_routes to authenticated;
grant update (kinds), delete on public.slack_links to authenticated;
grant insert (workspace_id, user_id, tasks, milestones, project_ids), update (tasks, milestones, project_ids)
on public.calendar_sync_settings to authenticated;

revoke all on private.integration_tokens, private.integration_revocations, private.integration_authorizations,
  private.webhook_secrets, private.calendar_syncs, private.calendar_links, private.integration_events,
  private.integration_deliveries, private.integration_attempts
from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- RPCs for owners and admins (their own session)
-- ---------------------------------------------------------------------------------------------

-- The last 50 deliveries of one webhook or Slack channel. Never a response body.
create function public.integration_delivery_history(p_endpoint_id uuid default null, p_route_id uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
begin
  if num_nonnulls(p_endpoint_id, p_route_id) <> 1 then
    raise exception 'choose one webhook or one channel' using errcode = '22023';
  end if;
  select workspace_id into v_workspace from public.webhook_endpoints where id = p_endpoint_id;
  if p_route_id is not null then
    select workspace_id into v_workspace from public.slack_routes where id = p_route_id;
  end if;
  if v_workspace is null
     or not private.has_workspace_role(v_workspace, array['owner', 'admin']::public.workspace_role[]) then
    raise exception 'only owners and admins can see deliveries' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(row order by created desc, id) from (
      select d.id, d.created_at as created, jsonb_build_object(
        'id', d.id, 'eventId', d.event_id, 'kind', e.kind,
        'title', coalesce(e.data #>> '{task,title}', e.data #>> '{milestone,title}',
          e.data #>> '{deliverable,title}', e.data #>> '{project,name}'),
        'state', d.state, 'attempts', d.attempts, 'status', d.last_status, 'error', d.last_error,
        'createdAt', d.created_at, 'finishedAt', d.finished_at,
        'nextAttemptAt', case when d.state in ('pending', 'retry') then d.run_after end) as row
      from private.integration_deliveries d
      join private.integration_events e on e.id = d.event_id
      where (p_endpoint_id is not null and d.endpoint_id = p_endpoint_id)
         or (p_route_id is not null and d.route_id = p_route_id)
      order by d.created_at desc, d.id limit 50
    ) recent), '[]'::jsonb);
end;
$$;

-- Sends a finished webhook delivery again, with the same event ID.
create function public.resend_webhook_delivery(p_delivery_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  d private.integration_deliveries;
  v_active boolean;
begin
  select * into d from private.integration_deliveries where id = p_delivery_id and endpoint_id is not null for update;
  if not found
     or not private.has_workspace_role(d.workspace_id, array['owner', 'admin']::public.workspace_role[]) then
    raise exception 'only owners and admins can resend a delivery' using errcode = '42501';
  end if;
  if d.state not in ('delivered', 'failed', 'skipped') then
    raise exception 'this delivery is still being sent' using errcode = '22023';
  end if;
  select active into v_active from public.webhook_endpoints where id = d.endpoint_id;
  if not v_active then
    raise exception 'resume this webhook before sending again' using errcode = '22023';
  end if;
  update private.integration_deliveries
  set state = 'pending', tries_left = 7, run_after = now(), finished_at = null, last_error = null
  where id = d.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- RPCs for the Edge functions: connecting
-- ---------------------------------------------------------------------------------------------

create function public.begin_integration_authorization(
  p_user uuid, p_workspace uuid, p_purpose text, p_state_hash text, p_secret text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_member(p_user, p_workspace, p_purpose = 'slack');
  if p_purpose = 'slack_link' and not exists (
    select 1 from public.integration_connections
    where workspace_id = p_workspace and provider = 'slack' and status <> 'disconnected') then
    raise exception 'connect Slack to this workspace first' using errcode = '22023';
  end if;
  delete from private.integration_authorizations
  where expires_at <= now()
     or state_hash in (select state_hash from private.integration_authorizations
                       where user_id = p_user order by created_at desc, state_hash offset 4);
  insert into private.integration_authorizations (state_hash, purpose, workspace_id, user_id, secret)
  values (p_state_hash, p_purpose, p_workspace, p_user, p_secret);
end;
$$;

-- Single use: the row is gone whatever the answer. Null when it is unknown, expired or not theirs.
create function public.take_integration_authorization(p_user uuid, p_state_hash text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  a private.integration_authorizations;
begin
  delete from private.integration_authorizations where state_hash = p_state_hash returning * into a;
  if a.state_hash is null or a.expires_at <= now() or a.user_id is distinct from p_user then
    return null;
  end if;
  return jsonb_build_object('purpose', a.purpose, 'workspaceId', a.workspace_id, 'secret', a.secret);
end;
$$;

create function public.save_integration_connection(
  p_user uuid, p_workspace uuid, p_provider text, p_secret text, p_scopes text,
  p_expires_at timestamptz, p_external_id text, p_label text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid := case when p_provider <> 'slack' then p_user end;
  c public.integration_connections;
begin
  perform private.require_member(p_user, p_workspace, p_provider = 'slack');
  insert into public.integration_connections as i (workspace_id, provider, user_id, connected_by)
  values (p_workspace, p_provider, v_owner, p_user)
  on conflict (workspace_id, provider, user_id) do update set connected_by = excluded.connected_by
  returning * into c;
  -- Another Slack workspace: its channels and people mean nothing in the new one.
  if c.external_id is distinct from p_external_id and c.external_id is not null then
    delete from public.slack_routes where workspace_id = p_workspace;
    delete from public.slack_links where workspace_id = p_workspace;
    delete from private.integration_tokens where connection_id = c.id;
  end if;
  update public.integration_connections
  set status = 'active', error_code = null, external_id = p_external_id,
      account_label = nullif(left(btrim(p_label), 200), ''), connected_at = now()
  where id = c.id;
  insert into private.integration_tokens as t
    (connection_id, provider, workspace_id, user_id, external_id, secret, scopes, expires_at)
  values (c.id, p_provider, p_workspace, v_owner, p_external_id, p_secret, coalesce(p_scopes, ''), p_expires_at)
  on conflict (connection_id) do update set
    external_id = excluded.external_id, secret = excluded.secret, scopes = excluded.scopes,
    expires_at = excluded.expires_at, refresh_claim = null, refresh_until = null, updated_at = now();
  if p_provider = 'google_calendar' then
    -- The account may be another one, so the calendar is confirmed again before it is used.
    insert into private.calendar_syncs (connection_id) values (c.id)
    on conflict (connection_id) do update set
      verified_at = null, next_run_at = now(), failures = 0, claim_token = null, lease_until = null;
  end if;
  return c.id;
end;
$$;

create function public.link_slack_member(p_user uuid, p_workspace uuid, p_slack_user text, p_team text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_member(p_user, p_workspace, false);
  if not exists (
    select 1 from public.integration_connections
    where workspace_id = p_workspace and provider = 'slack' and status <> 'disconnected'
      and external_id = p_team) then
    raise exception 'sign in with the Slack workspace that is connected here' using errcode = '22023';
  end if;
  insert into public.slack_links (workspace_id, user_id, slack_user_id) values (p_workspace, p_user, p_slack_user)
  on conflict (workspace_id, user_id) do update set slack_user_id = excluded.slack_user_id;
end;
$$;

-- The member's usable connection: their own, or the workspace's Slack for an owner or admin.
create function public.find_integration_connection(p_user uuid, p_workspace uuid, p_provider text)
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform private.require_member(p_user, p_workspace, p_provider = 'slack');
  return (
    select id from public.integration_connections
    where workspace_id = p_workspace and provider = p_provider and status = 'active'
      and user_id is not distinct from case when p_provider <> 'slack' then p_user end);
end;
$$;

create function public.disconnect_integration(p_user uuid, p_workspace uuid, p_provider text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_connection uuid;
begin
  perform private.require_member(p_user, p_workspace, p_provider = 'slack');
  update public.integration_connections
  set status = 'disconnected', error_code = null
  where workspace_id = p_workspace and provider = p_provider
    and user_id is not distinct from case when p_provider <> 'slack' then p_user end
  returning id into v_connection;
  delete from private.integration_tokens where connection_id = v_connection;
  if p_provider = 'slack' then
    update private.integration_deliveries
    set state = 'skipped', last_error = 'paused', finished_at = now()
    where workspace_id = p_workspace and endpoint_id is null and state in ('pending', 'retry');
  elsif p_provider = 'figma' then
    delete from public.figma_files where workspace_id = p_workspace and linked_by = p_user;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- RPCs for the Edge functions: tokens
-- ---------------------------------------------------------------------------------------------

-- With p_refresh, also claims the right to refresh it; claim is null while another run holds it.
create function public.read_integration_token(p_connection uuid, p_refresh boolean default false)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  t private.integration_tokens;
  v_claim uuid;
begin
  select k.* into t from private.integration_tokens k
  join public.integration_connections c on c.id = k.connection_id and c.status = 'active'
  where k.connection_id = p_connection for update of k;
  if t.connection_id is null then
    return null;
  end if;
  if p_refresh and (t.refresh_until is null or t.refresh_until <= now()) then
    v_claim := gen_random_uuid();
    update private.integration_tokens
    set refresh_claim = v_claim, refresh_until = now() + interval '1 minute' where connection_id = p_connection;
  end if;
  return jsonb_build_object('connectionId', t.connection_id, 'provider', t.provider, 'workspaceId', t.workspace_id,
    'userId', t.user_id, 'externalId', t.external_id, 'secret', t.secret, 'scopes', t.scopes,
    'expiresAt', t.expires_at, 'claim', v_claim);
end;
$$;

create function public.store_integration_token(
  p_connection uuid, p_claim uuid, p_secret text, p_expires_at timestamptz)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  update private.integration_tokens
  set secret = p_secret, expires_at = p_expires_at, refresh_claim = null, refresh_until = null, updated_at = now()
  where connection_id = p_connection and refresh_claim = p_claim;
  return found;
end;
$$;

-- Only while the token that failed is still the stored one: a reconnect in the meantime wins.
create function public.fail_integration_connection(p_connection uuid, p_secret text, p_code text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.integration_connections c
  set status = 'needs_reconnect', error_code = p_code
  where c.id = p_connection and c.status = 'active'
    and exists (select 1 from private.integration_tokens t where t.connection_id = c.id and t.secret = p_secret);
  return found;
end;
$$;

-- Replaces a ciphertext made with the previous encryption key. Compare and swap.
create function public.reseal_integration_secret(p_kind text, p_id uuid, p_old text, p_new text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_kind = 'token' then
    update private.integration_tokens set secret = p_new where connection_id = p_id and secret = p_old;
  elsif p_kind = 'webhook' then
    update private.webhook_secrets
    set secret = case when secret = p_old then p_new else secret end,
        previous_secret = case when previous_secret = p_old then p_new else previous_secret end
    where endpoint_id = p_id and p_old in (secret, previous_secret);
  else
    raise exception 'unknown secret kind' using errcode = '22023';
  end if;
  return found;
end;
$$;

-- Tokens to revoke at the provider. A token another active connection still relies on is dropped
-- from the queue instead: Slack gives one token per workspace and app, and Google revokes a
-- person's whole grant.
create function public.claim_integration_revocations(p_limit integer default 10)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  delete from private.integration_revocations r
  where r.attempts >= 6 or exists (
    select 1 from public.integration_connections c
    where c.provider = r.provider and c.status = 'active'
      and ((r.provider = 'slack' and c.external_id = r.external_id)
        or (r.provider = 'google_calendar' and c.user_id = r.user_id)));
  with picked as (
    select id from private.integration_revocations where run_after <= now()
    order by run_after limit least(greatest(p_limit, 1), 50) for update skip locked
  ), claimed as (
    update private.integration_revocations r
    set attempts = attempts + 1, run_after = now() + make_interval(mins => (5 * power(3, r.attempts))::integer)
    from picked where r.id = picked.id returning r.*
  )
  select jsonb_agg(jsonb_build_object('id', id, 'provider', provider, 'workspaceId', workspace_id,
    'userId', user_id, 'secret', secret)) into v_result from claimed;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

create function public.finish_integration_revocation(p_id uuid)
returns void
language sql security definer
set search_path = ''
as $$
  delete from private.integration_revocations where id = p_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- RPCs for the Edge functions: webhooks and deliveries
-- ---------------------------------------------------------------------------------------------

create function public.create_webhook_endpoint(
  p_user uuid, p_workspace uuid, p_id uuid, p_name text, p_url text, p_events text[], p_project uuid, p_secret text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_member(p_user, p_workspace, true);
  if (select count(*) from public.webhook_endpoints where workspace_id = p_workspace) >= 20 then
    raise exception 'a workspace can have up to 20 webhooks' using errcode = '54000';
  end if;
  insert into public.webhook_endpoints (id, workspace_id, project_id, name, url, events, created_by)
  values (p_id, p_workspace, p_project, btrim(p_name), p_url, p_events, p_user);
  insert into private.webhook_secrets (endpoint_id, secret) values (p_id, p_secret);
end;
$$;

-- The old secret keeps signing beside the new one for a day, so a receiver can change over.
create function public.rotate_webhook_secret(p_user uuid, p_endpoint uuid, p_secret text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_member(p_user, (select workspace_id from public.webhook_endpoints where id = p_endpoint), true);
  update private.webhook_secrets
  set previous_secret = secret, previous_until = now() + interval '24 hours', secret = p_secret, updated_at = now()
  where endpoint_id = p_endpoint;
end;
$$;

-- One attempt, straight away, also while the webhook is paused.
create function public.queue_webhook_test(p_user uuid, p_endpoint uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.webhook_endpoints;
  v_event uuid;
  v_delivery uuid;
begin
  select * into e from public.webhook_endpoints where id = p_endpoint for key share;
  perform private.require_member(p_user, e.workspace_id, true);
  if (select count(*) from private.integration_deliveries d
      join private.integration_events v on v.id = d.event_id
      where d.endpoint_id = p_endpoint and v.kind = 'webhook.test' and d.created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'wait a few minutes before sending another test' using errcode = '54000';
  end if;
  insert into private.integration_events (workspace_id, kind, data)
  values (e.workspace_id, 'webhook.test', jsonb_build_object('actor', private.integration_person(p_user)))
  returning id into v_event;
  insert into private.integration_deliveries (workspace_id, event_id, endpoint_id, tries_left)
  values (e.workspace_id, v_event, p_endpoint, 1) returning id into v_delivery;
  return v_delivery;
end;
$$;

-- Ends what a run that died left behind and nobody should send any more: a delivery without tries
-- left, or one whose destination was paused or disconnected since. The rest is claimed again.
create function private.expire_integration_leases()
returns void
language sql security definer
set search_path = ''
as $$
  update private.integration_deliveries d
  set state = case when d.tries_left = 0 then 'failed' else 'skipped' end,
      last_error = case when d.tries_left = 0 then 'interrupted' else 'paused' end,
      finished_at = now(), claim_token = null, lease_until = null
  where d.state = 'processing' and d.lease_until <= now()
    and (d.tries_left = 0
      or exists (select 1 from public.webhook_endpoints e where e.id = d.endpoint_id and not e.active)
      or exists (select 1 from public.slack_routes r where r.id = d.route_id and not r.active)
      or (d.endpoint_id is null and not exists (
        select 1 from public.integration_connections c
        where c.workspace_id = d.workspace_id and c.provider = 'slack' and c.status <> 'disconnected')));
$$;

-- Due deliveries, at most five at a time for one webhook. Whoever has the least under way comes
-- first, by workspace and then by address, so a backlog or a slow receiver holds up nobody else.
-- "due" is tested again while locking: the ranking may be older than another run's claim.
create function public.claim_webhook_deliveries(p_limit integer default 10, p_only uuid default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.expire_integration_leases();
  with waiting as (
    select d.id, d.workspace_id, d.run_after, x.under_way as busy,
      row_number() over (partition by d.endpoint_id order by x.under_way desc, d.run_after, d.created_at, d.id) as place
    from private.integration_deliveries d
    join private.integration_events v on v.id = d.event_id
    join public.webhook_endpoints e on e.id = d.endpoint_id
    cross join lateral (select d.state = 'processing' and d.lease_until > now() as under_way) x
    where d.state in ('pending', 'processing', 'retry') and (p_only is null or d.id = p_only)
      and (x.under_way or (d.tries_left > 0 and (e.active or v.kind = 'webhook.test')
        and (d.state = 'processing' or d.run_after <= now())))
  ), ranked as (
    select id, run_after, busy, place,
      row_number() over (partition by workspace_id order by busy desc, place, run_after, id) as turn
    from waiting
  -- Materialized, or a planner that expects one row works the ranking out again for each of them.
  ), best as materialized (
    select id, run_after, turn from ranked where not busy and place <= 5
  ), picked as (
    select d.id from private.integration_deliveries d
    join best r on r.id = d.id
    where d.tries_left > 0
      and ((d.state in ('pending', 'retry') and d.run_after <= now()) or (d.state = 'processing' and d.lease_until <= now()))
    order by r.turn, r.run_after, r.id limit least(greatest(p_limit, 1), 100)
    for update of d skip locked
  ), claimed as (
    update private.integration_deliveries d
    set state = 'processing', attempts = d.attempts + 1, tries_left = d.tries_left - 1,
        claim_token = gen_random_uuid(), lease_until = now() + interval '3 minutes'
    from picked where d.id = picked.id returning d.*
  ), logged as (
    insert into private.integration_attempts (delivery_id, attempt) select id, attempts from claimed
  )
  select jsonb_agg(jsonb_build_object('id', c.id, 'token', c.claim_token, 'endpointId', c.endpoint_id,
    'url', e.url, 'secret', s.secret,
    'previousSecret', case when s.previous_until > now() then s.previous_secret end,
    'eventId', v.id, 'kind', v.kind, 'workspaceId', v.workspace_id, 'createdAt', v.created_at, 'data', v.data))
  into v_result
  from claimed c
  join private.integration_events v on v.id = c.event_id
  join public.webhook_endpoints e on e.id = c.endpoint_id
  join private.webhook_secrets s on s.endpoint_id = c.endpoint_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- What is due for up to p_limit channels and people, 20 deliveries for each: the worker sends them as
-- one message. A channel that is being sent to waits, so its messages stay in order; so does a
-- workspace whose Slack asked to slow down. The workspace with the fewest under way comes first.
-- News older than a day is not sent.
create function public.claim_slack_deliveries(p_limit integer default 5)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  -- One claim at a time: the next one then sees which channels this one took.
  perform pg_advisory_xact_lock(hashtextextended('claim_slack_deliveries', 0));
  perform private.expire_integration_leases();
  update private.integration_deliveries
  set state = 'skipped', last_error = 'expired', finished_at = now(), claim_token = null, lease_until = null
  where endpoint_id is null and created_at < now() - interval '24 hours'
    and (state in ('pending', 'retry') or (state = 'processing' and lease_until <= now()));
  with waiting as (
    select d.id, d.workspace_id, coalesce(r.channel_id, d.recipient_id::text) as destination, d.created_at,
      coalesce(d.event_id, d.id) as news, d.state = 'processing' and d.lease_until > now() as busy
    from private.integration_deliveries d
    join public.integration_connections c
      on c.workspace_id = d.workspace_id and c.provider = 'slack' and c.status = 'active'
    left join public.slack_routes r on r.id = d.route_id
    where d.endpoint_id is null and d.state in ('pending', 'processing', 'retry')
      and ((d.state = 'processing' and d.lease_until > now())
        or (d.tries_left > 0 and (d.route_id is null or r.active)
          and (d.state = 'processing' or d.run_after <= now())))
  ), destinations as (
    select workspace_id, destination, bool_or(busy) as busy, min(created_at) as oldest,
      row_number() over (partition by workspace_id order by bool_or(busy) desc, min(created_at), destination) as turn
    from waiting group by workspace_id, destination
  ), chosen as (
    select workspace_id, destination from destinations o
    where not busy and not exists (
      select 1 from private.integration_deliveries w
      where w.workspace_id = o.workspace_id and w.endpoint_id is null and w.state = 'retry'
        and w.last_error = 'rate_limited' and w.run_after > now())
    order by turn, oldest, destination limit least(greatest(p_limit, 1), 50)
  ), placed as (
    -- An event that a channel gets twice, for every project and for one, stays in one message.
    select w.id, rank() over (partition by w.workspace_id, w.destination order by w.created_at, w.news) as place
    from waiting w join chosen using (workspace_id, destination)
  ), best as materialized (
    select id from placed where place <= 20
  ), picked as (
    select d.id from private.integration_deliveries d
    join best p on p.id = d.id
    where d.tries_left > 0
      and ((d.state in ('pending', 'retry') and d.run_after <= now()) or (d.state = 'processing' and d.lease_until <= now()))
    for update of d skip locked
  ), claimed as (
    update private.integration_deliveries d
    set state = 'processing', attempts = d.attempts + 1, tries_left = d.tries_left - 1,
        claim_token = gen_random_uuid(), lease_until = now() + interval '3 minutes'
    from picked where d.id = picked.id returning d.*
  ), logged as (
    insert into private.integration_attempts (delivery_id, attempt) select id, attempts from claimed
  )
  select jsonb_agg(jsonb_build_object('id', c.id, 'token', c.claim_token, 'connectionId', i.id,
    'workspaceId', c.workspace_id, 'eventId', c.event_id, 'routeId', c.route_id, 'channel', coalesce(r.channel_id, l.slack_user_id),
    'kind', coalesce(v.kind, n.kind), 'subjectId', coalesce(v.subject_id, n.task_id),
    'projectId', coalesce(v.project_id, n.project_id), 'title', n.title,
    'data', coalesce(v.data, n.payload)) order by c.created_at, coalesce(c.event_id, c.id))
  into v_result
  from claimed c
  join public.integration_connections i on i.workspace_id = c.workspace_id and i.provider = 'slack'
  left join private.integration_events v on v.id = c.event_id
  left join public.slack_routes r on r.id = c.route_id
  left join public.notifications n on n.id = c.notification_id
  left join public.slack_links l on l.workspace_id = c.workspace_id and l.user_id = c.recipient_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- Records what happened. A retry waits 1 min, 5 min, 30 min, 2 h, 6 h, then 12 h, or longer when the
-- receiver asked for it. An endpoint is paused when it answers 410 Gone, or after three deliveries
-- in a row used up all their tries.
create function public.finish_integration_delivery(
  p_id uuid, p_token uuid, p_outcome text, p_status integer default null, p_error text default null,
  p_retry_after integer default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  d private.integration_deliveries;
  v_state text;
  v_test boolean;
  v_wait integer;
  v_limited boolean;
begin
  if p_outcome is null or p_outcome not in ('delivered', 'retry', 'failed') then
    raise exception 'invalid delivery outcome' using errcode = '22023';
  end if;
  if p_error is not null and p_error !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid error code' using errcode = '22023';
  end if;
  select * into d from private.integration_deliveries where id = p_id for update;
  if not found or d.state <> 'processing' or d.claim_token is distinct from p_token then
    raise exception 'delivery claim expired' using errcode = '40001';
  end if;
  -- Being told by Slack to wait costs no try. The claim's 24-hour rule ends it.
  v_limited := d.endpoint_id is null and p_outcome = 'retry' and p_error is not distinct from 'rate_limited';
  v_state := case when p_outcome = 'retry' and d.tries_left = 0 and not v_limited then 'failed' else p_outcome end;
  if v_state = 'retry' and (exists (
      select 1 from public.webhook_endpoints where id = d.endpoint_id and not active
      union all select 1 from public.slack_routes where id = d.route_id and not active)
    or (d.endpoint_id is null and not exists (
      select 1 from public.integration_connections c
      where c.workspace_id = d.workspace_id and c.provider = 'slack' and c.status <> 'disconnected'))) then
    v_state := 'skipped';
  end if;
  -- Slack's own waiting time is enough: a longer one would hold up the whole workspace.
  v_wait := case when v_limited then 60
    else (array[60, 300, 1800, 7200, 21600, 43200])[least(greatest(7 - d.tries_left, 1), 6)] end;
  update private.integration_deliveries
  set state = v_state, tries_left = d.tries_left + v_limited::integer,
      claim_token = null, lease_until = null, last_status = p_status,
      last_error = case when v_state = 'delivered' then null when v_state = 'skipped' then 'paused' else p_error end,
      finished_at = case when v_state <> 'retry' then now() end,
      run_after = case when v_state = 'retry'
        then now() + make_interval(secs => greatest(v_wait, least(coalesce(p_retry_after, 0), 43200))) else run_after end
  where id = d.id;
  update private.integration_attempts
  set ended_at = clock_timestamp(), outcome = p_outcome, status = p_status, error = p_error
  where delivery_id = d.id and attempt = d.attempts;

  if d.endpoint_id is not null then
    v_test := exists (select 1 from private.integration_events where id = d.event_id and kind = 'webhook.test');
    if v_state = 'delivered' then
      update public.webhook_endpoints
      set last_success_at = now(), failure_count = case when v_test then failure_count else 0 end
      where id = d.endpoint_id;
    elsif v_state = 'failed' and not v_test then
      update public.webhook_endpoints
      set last_failure_at = now(), failure_count = failure_count + 1,
          active = active and p_error is distinct from 'gone' and failure_count < 2,
          paused_reason = case when p_error = 'gone' then 'gone' when failure_count >= 2 then 'failing' else paused_reason end
      where id = d.endpoint_id and active;
    end if;
  elsif v_state = 'delivered' then
    update public.slack_routes set last_success_at = now() where id = d.route_id;
    update public.integration_connections set last_success_at = now()
    where workspace_id = d.workspace_id and provider = 'slack';
  end if;
  return v_state;
end;
$$;

create function public.pause_slack_route(p_route uuid, p_code text)
returns void
language sql security definer
set search_path = ''
as $$
  update public.slack_routes set active = false, error_code = p_code where id = p_route and active;
$$;

-- The channel of a route an owner or admin wants to test.
create function public.find_slack_route(p_user uuid, p_route uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  r public.slack_routes;
begin
  select * into r from public.slack_routes where id = p_route;
  perform private.require_member(p_user, r.workspace_id, true);
  return jsonb_build_object('workspaceId', r.workspace_id, 'channel', r.channel_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- RPCs for the Edge functions: Google Calendar
-- ---------------------------------------------------------------------------------------------

-- What a member's calendar should hold: unfinished work with a date they chose to see. The first
-- sync goes back 30 days; an event that is already there stays while its work is unfinished. Dates
-- have no limits in the tables, so one that a calendar can't hold counts as no date.
-- Raise 'v1' whenever an event's form changes: everything is then sent again.
create function private.calendar_items(p_connection uuid)
returns table (kind text, id uuid, title text, project_id uuid, project_name text, day date, hash text)
language sql stable security definer
set search_path = ''
as $$
  with settings as (
    select c.workspace_id, c.user_id, s.tasks, s.milestones, s.project_ids
    from public.integration_connections c
    join public.calendar_sync_settings s on s.workspace_id = c.workspace_id and s.user_id = c.user_id
    where c.id = p_connection
  ), items as (
    select 'task'::text as kind, t.id, t.title, t.project_id, p.name as project_name, t.due_date as day
    from settings s
    join public.tasks t on t.workspace_id = s.workspace_id
    left join public.projects p on p.id = t.project_id
    where s.tasks <> 'none' and (s.tasks = 'all' or t.assignee_id = s.user_id)
      and t.due_date is not null and t.status not in ('done', 'archived')
      and (s.project_ids is null or t.project_id = any (s.project_ids))
      and (p.id is null or p.status <> 'archived')
    union all
    select 'milestone', m.id, m.title, m.project_id, p.name, m.target_date
    from settings s
    join public.project_milestones m on m.workspace_id = s.workspace_id
    join public.projects p on p.id = m.project_id
    where s.milestones and m.target_date is not null and m.status <> 'completed' and m.archived_at is null
      and (s.project_ids is null or m.project_id = any (s.project_ids))
      and p.status <> 'archived'
  )
  select i.kind, i.id, i.title, i.project_id, i.project_name, i.day,
    md5(concat_ws(chr(31), 'v1', i.title, i.day, i.project_id, i.project_name))
  from items i
  where i.day between date '1900-01-01' and date '9999-12-30'
    and (i.day >= current_date - 30
      or exists (select 1 from private.calendar_links l
                 where l.connection_id = p_connection and l.source_kind = i.kind and l.source_id = i.id
                   and l.hash is not null));
$$;

create function public.claim_calendar_syncs(p_limit integer default 10)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  with picked as (
    select s.connection_id from private.calendar_syncs s
    join public.integration_connections c on c.id = s.connection_id and c.status = 'active'
    where s.next_run_at <= now() and (s.lease_until is null or s.lease_until <= now())
      and exists (select 1 from public.calendar_sync_settings x
                  where x.workspace_id = c.workspace_id and x.user_id = c.user_id)
    order by s.next_run_at, s.connection_id limit least(greatest(p_limit, 1), 50)
    for update of s skip locked
  ), claimed as (
    update private.calendar_syncs s set claim_token = gen_random_uuid(), lease_until = now() + interval '3 minutes'
    from picked where s.connection_id = picked.connection_id returning s.*
  )
  select jsonb_agg(jsonb_build_object('connectionId', s.connection_id, 'token', s.claim_token,
    'workspaceId', c.workspace_id, 'workspaceName', w.name, 'calendarId', s.calendar_id,
    'verify', s.verified_at is null or s.verified_at < now() - interval '1 day',
    'timeZone', private.automation_config(c.workspace_id, c.user_id) ->> 'timezone'))
  into v_result
  from claimed s
  join public.integration_connections c on c.id = s.connection_id
  join public.workspaces w on w.id = c.workspace_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

create function private.require_calendar_claim(p_connection uuid, p_token uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform 1 from private.calendar_syncs where connection_id = p_connection and claim_token = p_token for update;
  if not found then
    raise exception 'calendar sync claim expired' using errcode = '40001';
  end if;
end;
$$;

-- The next changes to make, up to p_limit of each. Empty lists mean the calendar is up to date.
-- What it hands out is marked first: an item whose event may be there although its answer was lost
-- is then written again if it is still wanted, and removed if it isn't.
create function public.calendar_sync_plan(p_connection uuid, p_token uuid, p_limit integer default 50)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_write jsonb;
  v_remove jsonb;
begin
  perform private.require_calendar_claim(p_connection, p_token);
  -- Without a calendar there is no event, whatever a run that couldn't make one has marked.
  delete from private.calendar_links l
  where l.connection_id = p_connection and (
    exists (select 1 from private.calendar_syncs s where s.connection_id = p_connection and s.calendar_id is null)
    or (l.hash is null
      and not exists (select 1 from public.tasks t where l.source_kind = 'task' and t.id = l.source_id)
      and not exists (select 1 from public.project_milestones m where l.source_kind = 'milestone' and m.id = l.source_id)));
  with planned as (
    select i.*, coalesce(l.generation, 0) as generation, coalesce(l.hash, 'adding') <> 'adding' as known
    from private.calendar_items(p_connection) i
    left join private.calendar_links l
      on l.connection_id = p_connection and l.source_kind = i.kind and l.source_id = i.id
    where l.hash is distinct from i.hash and l.refused is distinct from i.hash
    order by i.day, i.id limit p_limit
  ), marked as (
    insert into private.calendar_links as l (connection_id, source_kind, source_id, hash)
    select p_connection, p.kind, p.id, 'adding' from planned p
    on conflict (connection_id, source_kind, source_id) do update set
      hash = case when coalesce(l.hash, 'adding') = 'adding' then 'adding' else 'changing' end, updated_at = now()
  )
  select jsonb_agg(jsonb_build_object('kind', p.kind, 'id', p.id, 'title', p.title, 'projectId', p.project_id,
    'projectName', p.project_name, 'day', p.day, 'hash', p.hash, 'generation', p.generation, 'exists', p.known))
  into v_write from planned p;
  with planned as (
    select l.source_kind, l.source_id, l.generation from private.calendar_links l
    where l.connection_id = p_connection and l.hash is not null
      and not exists (select 1 from private.calendar_items(p_connection) i where i.kind = l.source_kind and i.id = l.source_id)
    order by l.source_id limit p_limit
  ), marked as (
    update private.calendar_links l
    set hash = case when l.hash = 'adding' then 'adding' else 'changing' end, updated_at = now()
    from planned p
    where l.connection_id = p_connection and l.source_kind = p.source_kind and l.source_id = p.source_id
  )
  select jsonb_agg(jsonb_build_object('kind', p.source_kind, 'id', p.source_id, 'generation', p.generation))
  into v_remove from planned p;
  return jsonb_build_object('write', coalesce(v_write, '[]'::jsonb), 'remove', coalesce(v_remove, '[]'::jsonb));
end;
$$;

-- p_hash null: the event of this generation no longer exists, so the next one gets a new ID.
-- p_refused: Google would not take this content. Whatever event is there stays as it was.
create function public.record_calendar_event(
  p_connection uuid, p_token uuid, p_kind text, p_id uuid, p_generation integer, p_hash text,
  p_refused boolean default false)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_calendar_claim(p_connection, p_token);
  if p_refused then
    update private.calendar_links set refused = p_hash, updated_at = now()
    where connection_id = p_connection and source_kind = p_kind and source_id = p_id;
    return;
  end if;
  insert into private.calendar_links (connection_id, source_kind, source_id, generation, hash)
  values (p_connection, p_kind, p_id, case when p_hash is null then p_generation + 1 else p_generation end, p_hash)
  on conflict (connection_id, source_kind, source_id) do update set
    generation = excluded.generation, hash = excluded.hash, refused = null, updated_at = now();
end;
$$;

-- p_calendar null: the calendar is gone, and everything in it with it.
create function public.set_sync_calendar(p_connection uuid, p_token uuid, p_calendar text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.require_calendar_claim(p_connection, p_token);
  if p_calendar is null then
    delete from private.calendar_links where connection_id = p_connection;
  end if;
  update private.calendar_syncs
  set calendar_id = p_calendar, verified_at = case when p_calendar is not null then now() end
  where connection_id = p_connection;
end;
$$;

create function public.finish_calendar_sync(
  p_connection uuid, p_token uuid, p_error text default null, p_retry_after integer default null, p_more boolean default false)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_error is not null and p_error !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid error code' using errcode = '22023';
  end if;
  perform private.require_calendar_claim(p_connection, p_token);
  update private.calendar_syncs
  set claim_token = null, lease_until = null, last_error = p_error,
      failures = case when p_error is null then 0 else failures + 1 end,
      next_run_at = now() + case
        when p_error is not null then make_interval(secs => greatest(
          least(3600, 60 * power(2, least(failures, 6))::integer), least(coalesce(p_retry_after, 0), 21600)))
        when p_more then interval '0'
        else interval '50 seconds' end
  where connection_id = p_connection;
  if p_error is null and not p_more then
    -- Every five minutes is enough to show when it last worked.
    update public.integration_connections set last_success_at = now()
    where id = p_connection and (last_success_at is null or last_success_at < now() - interval '5 minutes');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- RPCs for the Edge functions: Figma
-- ---------------------------------------------------------------------------------------------

-- The link a member wants details for. The same people who may edit it: whoever added it, the
-- project's lead, owners and admins.
create function public.find_figma_resource(p_user uuid, p_resource uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  r public.project_resources;
  p public.projects;
begin
  select * into r from public.project_resources where id = p_resource;
  perform private.require_member(p_user, r.workspace_id, false);
  select * into p from public.projects where id = r.project_id;
  if r.created_by is distinct from p_user and p.lead_id is distinct from p_user
     and private.member_role(p_user, r.workspace_id) = 'member' then
    raise exception 'only the person who added this link or a project editor can do this' using errcode = '42501';
  end if;
  return jsonb_build_object('workspaceId', r.workspace_id, 'url', r.url, 'connectionId', (
    select id from public.integration_connections
    where workspace_id = r.workspace_id and provider = 'figma' and user_id = p_user and status = 'active'));
end;
$$;

create function public.save_figma_file(
  p_resource uuid, p_connection uuid, p_url text, p_key text, p_name text, p_editor text, p_edited timestamptz)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.figma_files as f
    (resource_id, workspace_id, file_key, name, editor_type, last_edited_at, linked_by)
  select r.id, r.workspace_id, p_key, left(p_name, 300), left(p_editor, 40), p_edited, c.user_id
  from public.project_resources r
  join public.integration_connections c
    on c.id = p_connection and c.workspace_id = r.workspace_id and c.provider = 'figma' and c.status = 'active'
  where r.id = p_resource and r.url = p_url
  on conflict (resource_id) do update set
    file_key = excluded.file_key, name = excluded.name, editor_type = excluded.editor_type,
    last_edited_at = excluded.last_edited_at, linked_by = excluded.linked_by, status = 'ok',
    fetched_at = now(), next_refresh_at = now() + interval '6 hours';
  update public.integration_connections set last_success_at = now() where id = p_connection and found;
  return exists (select 1 from public.figma_files where resource_id = p_resource and file_key = p_key and status = 'ok');
end;
$$;

-- Only for the member whose access the details were read with: that someone else's Figma account
-- can't open the file says nothing about the file.
create function public.mark_figma_file_unavailable(p_resource uuid, p_connection uuid, p_url text)
returns void
language sql security definer
set search_path = ''
as $$
  update public.figma_files f set status = 'unavailable', fetched_at = now()
  from public.project_resources r, public.integration_connections c
  where r.id = f.resource_id and f.resource_id = p_resource and r.url = p_url
    and c.id = p_connection and c.user_id = f.linked_by;
$$;

-- Files not read for six hours, a few per person. The next time is set first, so a failure waits
-- for the next round instead of repeating every minute.
create function public.claim_figma_refreshes(p_limit integer default 20)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  with ranked as (
    select f.resource_id, c.id as connection_id,
      row_number() over (partition by c.id order by f.next_refresh_at, f.resource_id) as place
    from public.figma_files f
    join public.integration_connections c
      on c.workspace_id = f.workspace_id and c.user_id = f.linked_by and c.provider = 'figma' and c.status = 'active'
    where f.next_refresh_at <= now()
  ), picked as (
    select f.resource_id, r.connection_id from public.figma_files f
    join ranked r on r.resource_id = f.resource_id and r.place <= 5
    where f.next_refresh_at <= now()
    order by f.next_refresh_at, f.resource_id limit least(greatest(p_limit, 1), 100)
    for update of f skip locked
  ), claimed as (
    update public.figma_files f set next_refresh_at = now() + interval '6 hours'
    from picked where f.resource_id = picked.resource_id returning f.resource_id, picked.connection_id
  )
  select jsonb_agg(jsonb_build_object('resourceId', c.resource_id, 'connectionId', c.connection_id, 'url', r.url))
  into v_result from claimed c join public.project_resources r on r.id = c.resource_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Upkeep
-- ---------------------------------------------------------------------------------------------

create function public.purge_integrations()
returns void
language sql security definer
set search_path = ''
as $$
  delete from private.integration_events where id in (
    select e.id from private.integration_events e
    where e.created_at < now() - interval '30 days'
      and not exists (select 1 from private.integration_deliveries d
                      where d.event_id = e.id and d.state in ('pending', 'processing', 'retry'))
    order by e.created_at limit 1000);
  delete from private.integration_deliveries where id in (
    select id from private.integration_deliveries
    where notification_id is not null and created_at < now() - interval '30 days' limit 1000);
  delete from private.integration_authorizations where expires_at <= now();
  update private.webhook_secrets set previous_secret = null, previous_until = null where previous_until <= now();
$$;

-- ---------------------------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------------------------

revoke execute on function
  private.member_role(uuid, uuid),
  private.require_member(uuid, uuid, boolean),
  private.integration_person(uuid),
  private.integration_wanted(uuid, uuid, text),
  private.record_integration_event(uuid, uuid, text, uuid, jsonb),
  private.integration_events_from_tasks(),
  private.integration_events_from_projects(),
  private.integration_events_from_activity(),
  private.integration_deliveries_from_notifications(),
  private.integration_member_left(),
  private.integration_tokens_queue_revocation(),
  private.webhook_endpoints_before_update(),
  private.slack_routes_before_update(),
  private.integration_destination_paused(),
  private.slack_routes_limit(),
  private.calendar_settings_changed(),
  private.figma_files_url_changed(),
  private.expire_integration_leases(),
  private.calendar_items(uuid),
  private.require_calendar_claim(uuid, uuid)
from public, anon, authenticated;

revoke execute on function
  public.integration_delivery_history(uuid, uuid),
  public.resend_webhook_delivery(uuid),
  public.begin_integration_authorization(uuid, uuid, text, text, text),
  public.take_integration_authorization(uuid, text),
  public.save_integration_connection(uuid, uuid, text, text, text, timestamptz, text, text),
  public.link_slack_member(uuid, uuid, text, text),
  public.find_integration_connection(uuid, uuid, text),
  public.disconnect_integration(uuid, uuid, text),
  public.read_integration_token(uuid, boolean),
  public.store_integration_token(uuid, uuid, text, timestamptz),
  public.fail_integration_connection(uuid, text, text),
  public.reseal_integration_secret(text, uuid, text, text),
  public.claim_integration_revocations(integer),
  public.finish_integration_revocation(uuid),
  public.create_webhook_endpoint(uuid, uuid, uuid, text, text, text[], uuid, text),
  public.rotate_webhook_secret(uuid, uuid, text),
  public.queue_webhook_test(uuid, uuid),
  public.claim_webhook_deliveries(integer, uuid),
  public.claim_slack_deliveries(integer),
  public.finish_integration_delivery(uuid, uuid, text, integer, text, integer),
  public.pause_slack_route(uuid, text),
  public.find_slack_route(uuid, uuid),
  public.claim_calendar_syncs(integer),
  public.calendar_sync_plan(uuid, uuid, integer),
  public.record_calendar_event(uuid, uuid, text, uuid, integer, text, boolean),
  public.set_sync_calendar(uuid, uuid, text),
  public.finish_calendar_sync(uuid, uuid, text, integer, boolean),
  public.find_figma_resource(uuid, uuid),
  public.save_figma_file(uuid, uuid, text, text, text, text, timestamptz),
  public.mark_figma_file_unavailable(uuid, uuid, text),
  public.claim_figma_refreshes(integer),
  public.purge_integrations()
from public, anon, authenticated;

grant execute on function
  public.integration_delivery_history(uuid, uuid),
  public.resend_webhook_delivery(uuid)
to authenticated;

grant execute on function
  public.begin_integration_authorization(uuid, uuid, text, text, text),
  public.take_integration_authorization(uuid, text),
  public.save_integration_connection(uuid, uuid, text, text, text, timestamptz, text, text),
  public.link_slack_member(uuid, uuid, text, text),
  public.find_integration_connection(uuid, uuid, text),
  public.disconnect_integration(uuid, uuid, text),
  public.read_integration_token(uuid, boolean),
  public.store_integration_token(uuid, uuid, text, timestamptz),
  public.fail_integration_connection(uuid, text, text),
  public.reseal_integration_secret(text, uuid, text, text),
  public.claim_integration_revocations(integer),
  public.finish_integration_revocation(uuid),
  public.create_webhook_endpoint(uuid, uuid, uuid, text, text, text[], uuid, text),
  public.rotate_webhook_secret(uuid, uuid, text),
  public.queue_webhook_test(uuid, uuid),
  public.claim_webhook_deliveries(integer, uuid),
  public.claim_slack_deliveries(integer),
  public.finish_integration_delivery(uuid, uuid, text, integer, text, integer),
  public.pause_slack_route(uuid, text),
  public.find_slack_route(uuid, uuid),
  public.claim_calendar_syncs(integer),
  public.calendar_sync_plan(uuid, uuid, integer),
  public.record_calendar_event(uuid, uuid, text, uuid, integer, text, boolean),
  public.set_sync_calendar(uuid, uuid, text),
  public.finish_calendar_sync(uuid, uuid, text, integer, boolean),
  public.find_figma_resource(uuid, uuid),
  public.save_figma_file(uuid, uuid, text, text, text, text, timestamptz),
  public.mark_figma_file_unavailable(uuid, uuid, text),
  public.claim_figma_refreshes(integer),
  public.purge_integrations()
to service_role;
