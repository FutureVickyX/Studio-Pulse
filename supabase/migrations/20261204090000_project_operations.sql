-- Studio Pulse Phase 4A — 15: project operations (milestones, deliverables, resources, project
-- activity and client reports).
--
-- Additive only. No existing table, column, enum or policy is replaced or relaxed, and nothing
-- here touches time_entries, sync_time_entries or the workspace roles the desktop depends on.
--  1. project_milestones: planned / in progress / completed, a responsible member, a target date,
--     internal notes (never in a client report), an order and archiving. completed_at follows
--     the status; nothing completes a milestone because its date passed. Reordering does not
--     bump the version, so an open edit does not conflict with someone else's reorder.
--  2. project_deliverables with five statuses, an optional milestone of the same project, a
--     responsible member, a due date, a delivery link and delivered_at, plus an internal
--     checklist (project_deliverable_items). The responsible member may update their own
--     deliverable but not reassign, move or archive it.
--  3. Milestones and deliverables link to existing tasks of the same project
--     (project_milestone_tasks, project_deliverable_tasks); a task moved to another project
--     leaves those links. Progress is counted from the linked rows, never stored.
--  4. project_resources: external http(s) links only, without credentials, whitespace or
--     control characters. Any member adds; the creator or a project editor changes or removes.
--  5. An archived project is read-only for its milestones, deliverables, task links,
--     checklists and resources (22023), and a linked task cannot leave it (moved or deleted).
--     An archived milestone or deliverable is read-only, with its task links and checklist,
--     until an editor restores it. The project delete guard also counts these and client reports.
--  6. project_activity: an append-only feed written only by triggers and the report RPCs, for
--     status changes, completed tasks, milestone and deliverable changes, resources and client
--     reports. Text edits, reorders and checklists write nothing. Rows hold ids and short titles,
--     never time figures or note content. Clients read it and cannot write it.
--  7. Client reports: preview_project_report builds a snapshot server-side from the selected
--     milestones, deliverables and shared notes; publish_project_report stores it only if it is
--     still exactly what the approver previewed (40001 otherwise), under an id the client chose,
--     so a repeat after a lost response returns the same report. Approved snapshots are
--     immutable. create_project_report_link returns a random token once and stores its sha256;
--     links expire (at most 90 days; up to a day more, from a client clock running ahead, is
--     clamped to 90) and can be revoked.
--  8. read_shared_project_report(token) is the only function anon may execute. It returns the
--     approved snapshot of a live link, or null for an unknown, expired or revoked token.
--  9. The new tables join supabase_realtime, except project_report_links (its token hashes
--     stay off the wire).
-- Tests: tests/integration/supabase/project-operations.test.ts, plus privileges, anon and the
-- schema suite (tests/unit/database/schema.test.ts).

-- ---------------------------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------------------------

create type public.milestone_status as enum ('planned', 'in_progress', 'completed');
create type public.deliverable_status as enum
  ('planned', 'in_progress', 'internal_review', 'ready_for_delivery', 'delivered');
create type public.project_resource_kind as enum
  ('figma', 'framer', 'google_drive', 'github', 'reference', 'other');

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- Who may plan a project: an owner/admin, or the project's lead as an active member. The same
-- rule as the projects_update policy.
create function private.can_edit_project(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.projects p
    where p.id = p_project_id
      and (
        private.has_workspace_role(p.workspace_id, array['owner', 'admin']::public.workspace_role[])
        or (p.lead_id = auth.uid() and private.is_workspace_member(p.workspace_id))
      )
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Milestones
-- ---------------------------------------------------------------------------------------------

create table public.project_milestones (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 4000),
  internal_notes text not null default '' check (char_length(internal_notes) <= 4000),
  status public.milestone_status not null default 'planned',
  target_date date,
  owner_id uuid references public.profiles (id) on delete set null,
  position integer not null default 0 check (position >= 0),
  completed_at timestamptz,
  archived_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);

create index project_milestones_project on public.project_milestones (project_id, workspace_id, position);
create index project_milestones_workspace on public.project_milestones (workspace_id);
create index project_milestones_owner on public.project_milestones (owner_id) where owner_id is not null;
create index project_milestones_created_by on public.project_milestones (created_by) where created_by is not null;

create table public.project_milestone_tasks (
  milestone_id uuid not null,
  task_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (milestone_id, task_id),
  foreign key (milestone_id, workspace_id)
    references public.project_milestones (id, workspace_id) on delete cascade,
  foreign key (task_id, workspace_id) references public.tasks (id, workspace_id) on delete cascade
);

create index project_milestone_tasks_milestone on public.project_milestone_tasks (milestone_id, workspace_id);
create index project_milestone_tasks_task on public.project_milestone_tasks (task_id, workspace_id);
create index project_milestone_tasks_workspace on public.project_milestone_tasks (workspace_id);

-- ---------------------------------------------------------------------------------------------
-- 2. Deliverables and their checklist
-- ---------------------------------------------------------------------------------------------

create table public.project_deliverables (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  milestone_id uuid,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 4000),
  status public.deliverable_status not null default 'planned',
  owner_id uuid references public.profiles (id) on delete set null,
  due_date date,
  -- http(s) only; no credentials (nothing with '@' or '\' before the path), whitespace or
  -- control characters. The same rule as project_resources.url and the web client.
  delivery_url text check (
    delivery_url is null
    or (char_length(delivery_url) <= 2048
        and delivery_url ~* '^https?://[^[:space:][:cntrl:]/?#@\\]+([/?#][^[:space:][:cntrl:]]*)?$')
  ),
  delivered_at timestamptz,
  archived_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade,
  foreign key (milestone_id, workspace_id)
    references public.project_milestones (id, workspace_id) on delete set null (milestone_id)
);

create index project_deliverables_project on public.project_deliverables (project_id, workspace_id);
create index project_deliverables_workspace on public.project_deliverables (workspace_id);
create index project_deliverables_milestone on public.project_deliverables (milestone_id, workspace_id)
  where milestone_id is not null;
create index project_deliverables_owner on public.project_deliverables (owner_id) where owner_id is not null;
create index project_deliverables_created_by on public.project_deliverables (created_by)
  where created_by is not null;

create table public.project_deliverable_tasks (
  deliverable_id uuid not null,
  task_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (deliverable_id, task_id),
  foreign key (deliverable_id, workspace_id)
    references public.project_deliverables (id, workspace_id) on delete cascade,
  foreign key (task_id, workspace_id) references public.tasks (id, workspace_id) on delete cascade
);

create index project_deliverable_tasks_deliverable on public.project_deliverable_tasks (deliverable_id, workspace_id);
create index project_deliverable_tasks_task on public.project_deliverable_tasks (task_id, workspace_id);
create index project_deliverable_tasks_workspace on public.project_deliverable_tasks (workspace_id);

create table public.project_deliverable_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  deliverable_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  done boolean not null default false,
  position integer not null default 0 check (position >= 0),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (deliverable_id, workspace_id)
    references public.project_deliverables (id, workspace_id) on delete cascade
);

create index project_deliverable_items_deliverable
  on public.project_deliverable_items (deliverable_id, workspace_id, position);
create index project_deliverable_items_workspace on public.project_deliverable_items (workspace_id);
create index project_deliverable_items_created_by on public.project_deliverable_items (created_by)
  where created_by is not null;

-- ---------------------------------------------------------------------------------------------
-- 3. Resources
-- ---------------------------------------------------------------------------------------------

create table public.project_resources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  url text not null check (
    char_length(url) <= 2048
    and url ~* '^https?://[^[:space:][:cntrl:]/?#@\\]+([/?#][^[:space:][:cntrl:]]*)?$'
  ),
  kind public.project_resource_kind not null default 'other',
  description text not null default '' check (char_length(description) <= 2000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);

create index project_resources_project on public.project_resources (project_id, workspace_id, created_at);
create index project_resources_workspace on public.project_resources (workspace_id);
create index project_resources_created_by on public.project_resources (created_by) where created_by is not null;

-- ---------------------------------------------------------------------------------------------
-- 4. Project activity (append-only; written by triggers and the report RPCs)
-- ---------------------------------------------------------------------------------------------

create table public.project_activity (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  actor_id uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in (
    'project_status_changed',
    'task_completed',
    'milestone_created', 'milestone_status_changed', 'milestone_rescheduled',
    'milestone_archived', 'milestone_restored',
    'deliverable_created', 'deliverable_status_changed', 'deliverable_rescheduled',
    'deliverable_archived', 'deliverable_restored',
    'resource_added', 'resource_removed',
    'report_published', 'report_link_created', 'report_link_revoked'
  )),
  -- The milestone, deliverable, resource, task, report or link the row is about. No foreign
  -- key: the feed keeps its history (with the title in the payload) after a subject is removed.
  subject_id uuid,
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 2000),
  created_at timestamptz not null default now(),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);

create index project_activity_project on public.project_activity (project_id, workspace_id, created_at desc, id desc);
create index project_activity_workspace on public.project_activity (workspace_id);
create index project_activity_actor on public.project_activity (actor_id) where actor_id is not null;

-- ---------------------------------------------------------------------------------------------
-- 5. Client reports and share links
-- ---------------------------------------------------------------------------------------------

create table public.project_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  snapshot jsonb not null
    check (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 300000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade
);

create index project_reports_project on public.project_reports (project_id, workspace_id, created_at desc);
create index project_reports_workspace on public.project_reports (workspace_id);
create index project_reports_created_by on public.project_reports (created_by) where created_by is not null;

create table public.project_report_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  report_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_viewed_at timestamptz,
  view_count integer not null default 0 check (view_count >= 0),
  check (expires_at > created_at),
  foreign key (report_id, workspace_id) references public.project_reports (id, workspace_id) on delete cascade
);

create index project_report_links_report on public.project_report_links (report_id, workspace_id);
create index project_report_links_workspace on public.project_report_links (workspace_id);
create index project_report_links_created_by on public.project_report_links (created_by)
  where created_by is not null;
create index project_report_links_revoked_by on public.project_report_links (revoked_by)
  where revoked_by is not null;

-- ---------------------------------------------------------------------------------------------
-- Helpers that read the new tables
-- ---------------------------------------------------------------------------------------------

create function private.can_edit_milestone(p_milestone_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.project_milestones m
    where m.id = p_milestone_id and private.can_edit_project(m.project_id)
  );
$$;

-- A deliverable's editors: the project's editors and its responsible member.
create function private.can_edit_deliverable(p_deliverable_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.project_deliverables d
    where d.id = p_deliverable_id
      and (
        private.can_edit_project(d.project_id)
        or (d.owner_id = auth.uid() and private.is_workspace_member(d.workspace_id))
      )
  );
$$;

create function private.record_project_activity(
  p_workspace_id uuid,
  p_project_id uuid,
  p_kind text,
  p_subject_id uuid,
  p_payload jsonb
)
returns void
language sql
set search_path = ''
as $$
  insert into public.project_activity (workspace_id, project_id, actor_id, kind, subject_id, payload)
  values (p_workspace_id, p_project_id, auth.uid(), p_kind, p_subject_id, coalesce(p_payload, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------------------------
-- Trigger functions (validation)
-- ---------------------------------------------------------------------------------------------

-- An archived project is read-only for its planning records; an archived milestone or
-- deliverable is read-only for itself, its task links and its checklist until an editor restores
-- it (archived_at back to null, the one change it accepts). Writes made by other triggers or by
-- foreign-key actions (pg_trigger_depth() > 1), such as a cascade when the project or workspace
-- is deleted, a former member's profile being removed, or tasks_unlink_moved when a task moves
-- between active projects, are not refused.
create function public.project_records_guard_archived()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_project uuid;
  v_record text;
  v_archived boolean := false;
begin
  if pg_trigger_depth() = 1 then
    if tg_table_name in ('project_deliverable_items', 'project_deliverable_tasks') then
      if tg_op = 'DELETE' then
        select d.project_id, d.archived_at is not null into v_project, v_archived
        from public.project_deliverables d where d.id = old.deliverable_id;
      else
        select d.project_id, d.archived_at is not null into v_project, v_archived
        from public.project_deliverables d where d.id = new.deliverable_id;
      end if;
      v_record := 'deliverable';
    elsif tg_table_name = 'project_milestone_tasks' then
      if tg_op = 'DELETE' then
        select m.project_id, m.archived_at is not null into v_project, v_archived
        from public.project_milestones m where m.id = old.milestone_id;
      else
        select m.project_id, m.archived_at is not null into v_project, v_archived
        from public.project_milestones m where m.id = new.milestone_id;
      end if;
      v_record := 'milestone';
    elsif tg_op = 'DELETE' then
      v_project := old.project_id;
    else
      v_project := new.project_id;
      -- Nested so that archived_at is only read on the tables that have it.
      if tg_op = 'UPDATE' and tg_table_name in ('project_milestones', 'project_deliverables') then
        v_archived := old.archived_at is not null and new.archived_at is not null;
        v_record := case tg_table_name when 'project_milestones' then 'milestone' else 'deliverable' end;
      end if;
    end if;
    if exists (select 1 from public.projects p where p.id = v_project and p.status = 'archived') then
      raise exception 'this project is archived; restore it to make changes' using errcode = '22023';
    end if;
    if v_archived then
      raise exception 'this % is archived; restore it to make changes', v_record using errcode = '22023';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- A responsible member must be an active member when named or changed.
create function public.project_records_check_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.owner_id is not null
     and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id)
     and not private.is_active_member(new.workspace_id, new.owner_id) then
    raise exception 'the responsible member must be an active member of this workspace'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Like bump_version, except that a change of position alone (a reorder) keeps the version.
create function public.project_milestones_bump_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.title, new.description, new.internal_notes, new.status, new.target_date, new.owner_id,
      new.archived_at)
     is distinct from
     (old.title, old.description, old.internal_notes, old.status, old.target_date, old.owner_id,
      old.archived_at) then
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  return new;
end;
$$;

-- completed_at / delivered_at follow the status, like tasks.completed_at. A date passing never
-- changes a status.
create function public.project_milestones_track_completion()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  elsif tg_op = 'UPDATE' then
    new.completed_at := old.completed_at;
  end if;
  return new;
end;
$$;

create function public.project_deliverables_track_delivery()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'delivered' and (tg_op = 'INSERT' or old.status <> 'delivered') then
    new.delivered_at := now();
  elsif new.status <> 'delivered' then
    new.delivered_at := null;
  elsif tg_op = 'UPDATE' then
    new.delivered_at := old.delivered_at;
  end if;
  return new;
end;
$$;

-- A deliverable's milestone belongs to the same project and is not archived when chosen.
create function public.project_deliverables_check_milestone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.milestone_id is not null
     and (tg_op = 'INSERT' or new.milestone_id is distinct from old.milestone_id)
     and not exists (
       select 1 from public.project_milestones m
       where m.id = new.milestone_id and m.project_id = new.project_id and m.archived_at is null
     ) then
    raise exception 'the milestone must be an active milestone of the same project'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

-- The responsible member (not a project editor) may update their deliverable, but not hand it
-- to someone else, move it to another milestone, or archive or restore it.
create function public.project_deliverables_guard_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  if (new.owner_id is distinct from old.owner_id
      or new.milestone_id is distinct from old.milestone_id
      or new.archived_at is distinct from old.archived_at)
     and not private.can_edit_project(old.project_id) then
    raise exception 'only the project lead or an owner or admin can reassign, move or archive a deliverable'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Only tasks of the milestone's or deliverable's own project can be linked. An archived project,
-- milestone or deliverable is refused before this, by the archived guard (it fires first).
create function public.project_links_check_project()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_project uuid;
begin
  if tg_table_name = 'project_milestone_tasks' then
    select m.project_id into v_project from public.project_milestones m where m.id = new.milestone_id;
  else
    select d.project_id into v_project from public.project_deliverables d where d.id = new.deliverable_id;
  end if;
  if not exists (select 1 from public.tasks t where t.id = new.task_id and t.project_id = v_project) then
    raise exception 'only tasks of the same project can be linked' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- A task leaving an archived project (moved or deleted) would take its milestone and deliverable
-- links with it: tasks_unlink_moved and the foreign-key cascade write at depth 2, past the
-- archived guard. So the task stays until the project is restored. Only at depth 1, so deleting
-- the workspace still cascades; an unlinked task moves and deletes as before. SECURITY INVOKER:
-- whoever may change a task is a member, and members read every link.
create function public.tasks_guard_archived_links()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- UPDATE OF fires whenever project_id is in the SET list, changed or not.
    if new.project_id is not distinct from old.project_id then
      return new;
    end if;
  end if;
  if pg_trigger_depth() = 1
     and exists (select 1 from public.projects p where p.id = old.project_id and p.status = 'archived')
     and (exists (select 1 from public.project_milestone_tasks l where l.task_id = old.id)
          or exists (select 1 from public.project_deliverable_tasks l where l.task_id = old.id)) then
    raise exception 'this project is archived; restore it to make changes' using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Deleting a project would detach its history; with work or planning attached, archive it.
-- Replaces the Phase 2B guard (migration 8) and keeps its first check and message unchanged.
create or replace function public.projects_guard_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The workspace itself is being deleted (its projects cascade): nothing to keep.
  if not exists (select 1 from public.workspaces where id = old.workspace_id) then
    return old;
  end if;
  if exists (select 1 from public.tasks where project_id = old.id)
     or exists (select 1 from public.notes where project_id = old.id)
     or exists (select 1 from public.time_entries where project_id = old.id) then
    raise exception 'this project has tasks, notes or tracked time; archive it instead'
      using errcode = '23503';
  end if;
  if exists (select 1 from public.project_milestones where project_id = old.id)
     or exists (select 1 from public.project_deliverables where project_id = old.id)
     or exists (select 1 from public.project_resources where project_id = old.id)
     or exists (select 1 from public.project_reports where project_id = old.id) then
    raise exception 'this project has milestones, deliverables, resources or client reports; archive it instead'
      using errcode = '23503';
  end if;
  return old;
end;
$$;

-- The length limits bound the stored value: extend the trim trigger to the new tables (an
-- unlisted table would fail with CASE_NOT_FOUND, so every attached table needs a branch).
create or replace function public.trim_bounded_text()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  case tg_table_name
    when 'profiles' then new.display_name := btrim(new.display_name);
    when 'workspaces' then new.name := btrim(new.name);
    when 'projects' then new.name := btrim(new.name);
    when 'tasks' then new.title := btrim(new.title);
    when 'time_entries' then new.application_name := btrim(new.application_name);
    when 'task_subtasks' then new.title := btrim(new.title);
    when 'task_comments' then new.body := btrim(new.body);
    when 'project_milestones' then new.title := btrim(new.title);
    when 'project_deliverables' then
      new.title := btrim(new.title);
      new.delivery_url := nullif(btrim(new.delivery_url), '');
    when 'project_deliverable_items' then new.title := btrim(new.title);
    when 'project_resources' then
      new.title := btrim(new.title);
      new.url := btrim(new.url);
    when 'project_reports' then new.title := btrim(new.title);
  end case;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Trigger functions (activity). SECURITY DEFINER: clients have no write grant on the feed.
-- ---------------------------------------------------------------------------------------------

create function private.project_activity_from_projects()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    perform private.record_project_activity(new.workspace_id, new.id, 'project_status_changed', new.id,
      jsonb_build_object('title', new.name, 'from', old.status, 'to', new.status));
  end if;
  return null;
end;
$$;

create function private.project_activity_from_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.project_id is not null
     and new.status = 'done'
     and (tg_op = 'INSERT' or old.status is distinct from 'done') then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'task_completed', new.id,
      jsonb_build_object('title', new.title));
  end if;
  return null;
end;
$$;

create function private.project_activity_from_milestones()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'milestone_created', new.id,
      jsonb_build_object('title', new.title));
    return null;
  end if;
  if new.archived_at is not null and old.archived_at is null then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'milestone_archived', new.id,
      jsonb_build_object('title', new.title));
  elsif new.archived_at is null and old.archived_at is not null then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'milestone_restored', new.id,
      jsonb_build_object('title', new.title));
  end if;
  if new.status is distinct from old.status then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'milestone_status_changed', new.id,
      jsonb_build_object('title', new.title, 'from', old.status, 'to', new.status));
  end if;
  if new.target_date is distinct from old.target_date then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'milestone_rescheduled', new.id,
      jsonb_build_object('title', new.title, 'from', old.target_date, 'to', new.target_date));
  end if;
  return null;
end;
$$;

create function private.project_activity_from_deliverables()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'deliverable_created', new.id,
      jsonb_build_object('title', new.title));
    return null;
  end if;
  if new.archived_at is not null and old.archived_at is null then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'deliverable_archived', new.id,
      jsonb_build_object('title', new.title));
  elsif new.archived_at is null and old.archived_at is not null then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'deliverable_restored', new.id,
      jsonb_build_object('title', new.title));
  end if;
  if new.status is distinct from old.status then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'deliverable_status_changed', new.id,
      jsonb_build_object('title', new.title, 'from', old.status, 'to', new.status));
  end if;
  if new.due_date is distinct from old.due_date then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'deliverable_rescheduled', new.id,
      jsonb_build_object('title', new.title, 'from', old.due_date, 'to', new.due_date));
  end if;
  return null;
end;
$$;

-- A removal is recorded only when someone removes the link itself, not when the project or
-- workspace is deleted. pg_trigger_depth() cannot tell the two apart here: AFTER triggers queued
-- by a foreign-key cascade fire at the end of the outer statement, at depth 1. The project is
-- gone by then, so its existence is the test.
create function private.project_activity_from_resources()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.record_project_activity(new.workspace_id, new.project_id, 'resource_added', new.id,
      jsonb_build_object('title', new.title, 'kind', new.kind));
  elsif exists (select 1 from public.projects p where p.id = old.project_id) then
    perform private.record_project_activity(old.workspace_id, old.project_id, 'resource_removed', old.id,
      jsonb_build_object('title', old.title, 'kind', old.kind));
  end if;
  return null;
end;
$$;

-- A task moved to another project leaves the milestones and deliverables of its old project
-- (archived ones included; out of an archived project, tasks_guard_archived_links refuses first).
create function private.tasks_unlink_moved()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.project_id is distinct from old.project_id then
    delete from public.project_milestone_tasks l
    using public.project_milestones m
    where l.task_id = new.id and m.id = l.milestone_id
      and m.project_id is distinct from new.project_id;
    delete from public.project_deliverable_tasks l
    using public.project_deliverables d
    where l.task_id = new.id and d.id = l.deliverable_id
      and d.project_id is distinct from new.project_id;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Triggers (BEFORE triggers fire in name order: the archived guard first)
-- ---------------------------------------------------------------------------------------------

create trigger project_milestones_archived_guard before insert or update on public.project_milestones
  for each row execute function public.project_records_guard_archived();
create trigger project_milestones_check_owner before insert or update of owner_id on public.project_milestones
  for each row execute function public.project_records_check_owner();
create trigger project_milestones_completion before insert or update on public.project_milestones
  for each row execute function public.project_milestones_track_completion();
create trigger project_milestones_trim before insert or update of title on public.project_milestones
  for each row execute function public.trim_bounded_text();
create trigger project_milestones_updated_at before update on public.project_milestones
  for each row execute function public.set_updated_at();
create trigger project_milestones_version before update on public.project_milestones
  for each row execute function public.project_milestones_bump_version();
create trigger project_milestones_workspace_fixed before update on public.project_milestones
  for each row execute function public.prevent_workspace_change();
create trigger project_milestones_activity after insert or update on public.project_milestones
  for each row execute function private.project_activity_from_milestones();

create trigger project_milestone_tasks_archived_guard before insert or delete on public.project_milestone_tasks
  for each row execute function public.project_records_guard_archived();
create trigger project_milestone_tasks_check before insert on public.project_milestone_tasks
  for each row execute function public.project_links_check_project();

create trigger project_deliverables_archived_guard before insert or update on public.project_deliverables
  for each row execute function public.project_records_guard_archived();
create trigger project_deliverables_check_milestone before insert or update of milestone_id on public.project_deliverables
  for each row execute function public.project_deliverables_check_milestone();
create trigger project_deliverables_check_owner before insert or update of owner_id on public.project_deliverables
  for each row execute function public.project_records_check_owner();
create trigger project_deliverables_delivery before insert or update on public.project_deliverables
  for each row execute function public.project_deliverables_track_delivery();
create trigger project_deliverables_guard_fields before update on public.project_deliverables
  for each row execute function public.project_deliverables_guard_fields();
create trigger project_deliverables_trim before insert or update of title, delivery_url on public.project_deliverables
  for each row execute function public.trim_bounded_text();
create trigger project_deliverables_updated_at before update on public.project_deliverables
  for each row execute function public.set_updated_at();
create trigger project_deliverables_version before update on public.project_deliverables
  for each row execute function public.bump_version();
create trigger project_deliverables_workspace_fixed before update on public.project_deliverables
  for each row execute function public.prevent_workspace_change();
create trigger project_deliverables_activity after insert or update on public.project_deliverables
  for each row execute function private.project_activity_from_deliverables();

create trigger project_deliverable_tasks_archived_guard before insert or delete on public.project_deliverable_tasks
  for each row execute function public.project_records_guard_archived();
create trigger project_deliverable_tasks_check before insert on public.project_deliverable_tasks
  for each row execute function public.project_links_check_project();

create trigger project_deliverable_items_archived_guard before insert or update or delete on public.project_deliverable_items
  for each row execute function public.project_records_guard_archived();
create trigger project_deliverable_items_trim before insert or update of title on public.project_deliverable_items
  for each row execute function public.trim_bounded_text();
create trigger project_deliverable_items_updated_at before update on public.project_deliverable_items
  for each row execute function public.set_updated_at();

create trigger project_resources_archived_guard before insert or update or delete on public.project_resources
  for each row execute function public.project_records_guard_archived();
create trigger project_resources_trim before insert or update of title, url on public.project_resources
  for each row execute function public.trim_bounded_text();
create trigger project_resources_updated_at before update on public.project_resources
  for each row execute function public.set_updated_at();
create trigger project_resources_version before update on public.project_resources
  for each row execute function public.bump_version();
create trigger project_resources_workspace_fixed before update on public.project_resources
  for each row execute function public.prevent_workspace_change();
create trigger project_resources_activity after insert or delete on public.project_resources
  for each row execute function private.project_activity_from_resources();

create trigger projects_activity after update of status on public.projects
  for each row execute function private.project_activity_from_projects();
create trigger tasks_project_activity after insert or update of status on public.tasks
  for each row execute function private.project_activity_from_tasks();
create trigger tasks_unlink_moved after update of project_id on public.tasks
  for each row execute function private.tasks_unlink_moved();
create trigger tasks_archived_links_guard before update of project_id or delete on public.tasks
  for each row execute function public.tasks_guard_archived_links();

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------

alter table public.project_milestones enable row level security;
alter table public.project_milestone_tasks enable row level security;
alter table public.project_deliverables enable row level security;
alter table public.project_deliverable_tasks enable row level security;
alter table public.project_deliverable_items enable row level security;
alter table public.project_resources enable row level security;
alter table public.project_activity enable row level security;
alter table public.project_reports enable row level security;
alter table public.project_report_links enable row level security;

-- Milestones: members read; the project's editors plan. Archived, never deleted by clients.
create policy project_milestones_select on public.project_milestones for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_milestones_insert on public.project_milestones for insert to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and created_by = (select auth.uid())
    and private.can_edit_project(project_id)
  );
create policy project_milestones_update on public.project_milestones for update to authenticated
  using (private.can_edit_project(project_id))
  with check (private.can_edit_project(project_id));

create policy project_milestone_tasks_select on public.project_milestone_tasks for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_milestone_tasks_insert on public.project_milestone_tasks for insert to authenticated
  with check (private.is_workspace_member(workspace_id) and private.can_edit_milestone(milestone_id));
create policy project_milestone_tasks_delete on public.project_milestone_tasks for delete to authenticated
  using (private.can_edit_milestone(milestone_id));

-- Deliverables: members read; the project's editors create; editors and the responsible
-- member update (project_deliverables_guard_fields limits what the latter may change).
create policy project_deliverables_select on public.project_deliverables for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_deliverables_insert on public.project_deliverables for insert to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and created_by = (select auth.uid())
    and private.can_edit_project(project_id)
  );
create policy project_deliverables_update on public.project_deliverables for update to authenticated
  using (
    private.can_edit_project(project_id)
    or (owner_id = (select auth.uid()) and private.is_workspace_member(workspace_id))
  )
  with check (
    private.can_edit_project(project_id)
    or (owner_id = (select auth.uid()) and private.is_workspace_member(workspace_id))
  );

create policy project_deliverable_tasks_select on public.project_deliverable_tasks for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_deliverable_tasks_insert on public.project_deliverable_tasks for insert to authenticated
  with check (private.is_workspace_member(workspace_id) and private.can_edit_deliverable(deliverable_id));
create policy project_deliverable_tasks_delete on public.project_deliverable_tasks for delete to authenticated
  using (private.can_edit_deliverable(deliverable_id));

create policy project_deliverable_items_select on public.project_deliverable_items for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_deliverable_items_insert on public.project_deliverable_items for insert to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and created_by = (select auth.uid())
    and private.can_edit_deliverable(deliverable_id)
  );
create policy project_deliverable_items_update on public.project_deliverable_items for update to authenticated
  using (private.can_edit_deliverable(deliverable_id))
  with check (private.can_edit_deliverable(deliverable_id));
create policy project_deliverable_items_delete on public.project_deliverable_items for delete to authenticated
  using (private.can_edit_deliverable(deliverable_id));

-- Resources: members read and add links as themselves; the creator or a project editor
-- changes or removes them.
create policy project_resources_select on public.project_resources for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_resources_insert on public.project_resources for insert to authenticated
  with check (private.is_workspace_member(workspace_id) and created_by = (select auth.uid()));
create policy project_resources_update on public.project_resources for update to authenticated
  using (
    private.is_workspace_member(workspace_id)
    and (created_by = (select auth.uid()) or private.can_edit_project(project_id))
  )
  with check (
    private.is_workspace_member(workspace_id)
    and (created_by = (select auth.uid()) or private.can_edit_project(project_id))
  );
create policy project_resources_delete on public.project_resources for delete to authenticated
  using (
    private.is_workspace_member(workspace_id)
    and (created_by = (select auth.uid()) or private.can_edit_project(project_id))
  );

-- Activity, reports and links: members read; every write goes through a trigger or an RPC.
create policy project_activity_select on public.project_activity for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_reports_select on public.project_reports for select to authenticated
  using (private.is_workspace_member(workspace_id));
create policy project_report_links_select on public.project_report_links for select to authenticated
  using (private.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------------------------

-- Reorders a project's active milestones. p_milestone_ids must list exactly those milestones;
-- anything else means the list changed under the caller (40001: reload and try again).
create function public.reorder_project_milestones(p_project_id uuid, p_milestone_ids uuid[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_count integer := coalesce(cardinality(p_milestone_ids), 0);
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not private.can_edit_project(p_project_id) then
    raise exception 'only the project lead or an owner or admin can reorder milestones'
      using errcode = '42501';
  end if;
  -- Refused even when nothing would move, like every other write to an archived project.
  if exists (select 1 from public.projects p where p.id = p_project_id and p.status = 'archived') then
    raise exception 'this project is archived; restore it to make changes' using errcode = '22023';
  end if;
  if v_count > 500 then
    raise exception 'too many milestones' using errcode = '54000';
  end if;
  if (select count(distinct x) from unnest(p_milestone_ids) as x) <> v_count
     or v_count <> (
       select count(*) from public.project_milestones m
       where m.project_id = p_project_id and m.archived_at is null
     )
     or exists (
       select 1 from unnest(p_milestone_ids) as x
       where not exists (
         select 1 from public.project_milestones m
         where m.id = x and m.project_id = p_project_id and m.archived_at is null
       )
     ) then
    raise exception 'the milestones changed; reload and try again' using errcode = '40001';
  end if;
  -- A milestone archived by a teammate since the check above (another statement, so another
  -- snapshot) is skipped rather than written: archived milestones are read-only (22023).
  update public.project_milestones m
  set position = (o.n - 1)::integer
  from unnest(p_milestone_ids) with ordinality as o(id, n)
  where m.id = o.id and m.project_id = p_project_id and m.archived_at is null
    and m.position is distinct from (o.n - 1)::integer;
end;
$$;

-- Builds a client report snapshot (format 1) from authoritative rows. Internal: callers check
-- who may build it. It reads only the project's name, status and dates, the selected active
-- milestones and deliverables (titles, optional descriptions, dates, statuses; a deliverable's
-- milestone title only while that milestone is active) and the selected shared notes of this
-- project. Never: internal notes, private notes, comments, people, tasks, time or applications.
create function private.build_project_report(p_project_id uuid, p_options jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_project public.projects;
  v_title text;
  v_message text;
  v_descriptions boolean;
  v_tz text;
  v_milestones uuid[];
  v_deliverables uuid[];
  v_notes uuid[];
  v_snapshot jsonb;
begin
  if p_options is null or jsonb_typeof(p_options) <> 'object' then
    raise exception 'report options must be an object' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_options) as k
    where k not in ('title', 'message', 'milestoneIds', 'deliverableIds', 'noteIds',
                    'includeDescriptions', 'timeZone')
  ) then
    raise exception 'unknown report option' using errcode = '22023';
  end if;

  select * into v_project from public.projects where id = p_project_id;
  if not found then
    raise exception 'project not found' using errcode = 'P0002';
  end if;

  v_title := btrim(coalesce(p_options ->> 'title', ''));
  if char_length(v_title) not between 1 and 200 then
    raise exception 'the report needs a title of at most 200 characters' using errcode = '22023';
  end if;
  v_message := nullif(btrim(coalesce(p_options ->> 'message', '')), '');
  if char_length(v_message) > 4000 then
    raise exception 'the message is longer than 4000 characters' using errcode = '22023';
  end if;
  if p_options ? 'includeDescriptions'
     and jsonb_typeof(p_options -> 'includeDescriptions') <> 'boolean' then
    raise exception 'includeDescriptions must be true or false' using errcode = '22023';
  end if;
  v_descriptions := coalesce((p_options ->> 'includeDescriptions')::boolean, false);
  v_tz := coalesce(p_options ->> 'timeZone', 'UTC');
  if v_tz !~ '^(UTC|[A-Za-z]+(/[A-Za-z0-9_+-]+)+)$' then
    raise exception 'unknown time zone' using errcode = '22023';
  end if;
  begin
    perform now() at time zone v_tz;
  exception when others then
    raise exception 'unknown time zone' using errcode = '22023';
  end;

  -- Each id list: an array of at most 200 (notes: 10) distinct uuids in the caller's order. The
  -- shape and length are checked before any element is read, so an oversized list costs nothing.
  if exists (
    select 1 from unnest(array['milestoneIds', 'deliverableIds', 'noteIds']) as k
    where p_options ? k and jsonb_typeof(p_options -> k) <> 'array'
  ) then
    raise exception 'selections must be lists of ids' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_options -> 'milestoneIds', '[]')) > 200
     or jsonb_array_length(coalesce(p_options -> 'deliverableIds', '[]')) > 200
     or jsonb_array_length(coalesce(p_options -> 'noteIds', '[]')) > 10 then
    raise exception 'too many items selected' using errcode = '54000';
  end if;
  if exists (
    select 1
    from unnest(array['milestoneIds', 'deliverableIds', 'noteIds']) as k,
         jsonb_array_elements(coalesce(p_options -> k, '[]')) as e
    where jsonb_typeof(e) <> 'string'
      or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'selections must be lists of ids' using errcode = '22023';
  end if;
  select coalesce(array_agg(id order by ord), '{}') into v_milestones
  from (select (x)::uuid as id, min(ord) as ord
        from jsonb_array_elements_text(coalesce(p_options -> 'milestoneIds', '[]')) with ordinality as t(x, ord)
        group by 1) s;
  select coalesce(array_agg(id order by ord), '{}') into v_deliverables
  from (select (x)::uuid as id, min(ord) as ord
        from jsonb_array_elements_text(coalesce(p_options -> 'deliverableIds', '[]')) with ordinality as t(x, ord)
        group by 1) s;
  select coalesce(array_agg(id order by ord), '{}') into v_notes
  from (select (x)::uuid as id, min(ord) as ord
        from jsonb_array_elements_text(coalesce(p_options -> 'noteIds', '[]')) with ordinality as t(x, ord)
        group by 1) s;

  if exists (
    select 1 from unnest(v_milestones) as x
    where not exists (
      select 1 from public.project_milestones m
      where m.id = x and m.project_id = p_project_id and m.archived_at is null
    )
  ) then
    raise exception 'a selected milestone is not an active milestone of this project' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_deliverables) as x
    where not exists (
      select 1 from public.project_deliverables d
      where d.id = x and d.project_id = p_project_id and d.archived_at is null
    )
  ) then
    raise exception 'a selected deliverable is not an active deliverable of this project' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_notes) as x
    where not exists (
      select 1 from public.notes n
      where n.id = x and n.project_id = p_project_id and n.visibility = 'workspace'
        and n.archived_at is null
    )
  ) then
    raise exception 'only shared notes of this project can be included' using errcode = '22023';
  end if;

  v_snapshot := jsonb_build_object(
    'formatVersion', 1,
    'title', v_title,
    'project', jsonb_build_object(
      'name', v_project.name,
      'status', v_project.status,
      'startDate', v_project.start_date,
      'dueDate', v_project.due_date
    ),
    'message', v_message,
    'milestones', jsonb_build_object(
      'completed', (
        select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'title', m.title,
          'description', case when v_descriptions and m.description <> '' then
            case when char_length(m.description) > 1000 then left(m.description, 999) || '…'
                 else m.description end end,
          'targetDate', m.target_date,
          'completedOn', (m.completed_at at time zone v_tz)::date
        )) order by m.position, m.created_at, m.id), '[]'::jsonb)
        from public.project_milestones m
        where m.id = any (v_milestones) and m.status = 'completed'
      ),
      'upcoming', (
        select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'title', m.title,
          'description', case when v_descriptions and m.description <> '' then
            case when char_length(m.description) > 1000 then left(m.description, 999) || '…'
                 else m.description end end,
          'targetDate', m.target_date,
          'status', m.status
        )) order by m.position, m.created_at, m.id), '[]'::jsonb)
        from public.project_milestones m
        where m.id = any (v_milestones) and m.status <> 'completed'
      )
    ),
    'deliverables', jsonb_build_object(
      'completed', (
        select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'title', d.title,
          'description', case when v_descriptions and d.description <> '' then
            case when char_length(d.description) > 1000 then left(d.description, 999) || '…'
                 else d.description end end,
          'milestone', m.title,
          'deliveredOn', (d.delivered_at at time zone v_tz)::date
        )) order by d.delivered_at, d.title, d.id), '[]'::jsonb)
        from public.project_deliverables d
        left join public.project_milestones m on m.id = d.milestone_id and m.archived_at is null
        where d.id = any (v_deliverables) and d.status = 'delivered'
      ),
      'pending', (
        select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'title', d.title,
          'description', case when v_descriptions and d.description <> '' then
            case when char_length(d.description) > 1000 then left(d.description, 999) || '…'
                 else d.description end end,
          'milestone', m.title,
          'status', d.status,
          'dueDate', d.due_date
        )) order by d.due_date nulls last, d.title, d.id), '[]'::jsonb)
        from public.project_deliverables d
        left join public.project_milestones m on m.id = d.milestone_id and m.archived_at is null
        where d.id = any (v_deliverables) and d.status <> 'delivered'
      )
    ),
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'title', coalesce(
          nullif(btrim(n.title), ''),
          nullif(left(btrim(regexp_replace(split_part(btrim(n.body), E'\n', 1), '^#+[[:space:]]*', '')), 120), ''),
          'Update'
        ),
        'body', case when char_length(n.body) > 4000 then left(n.body, 3999) || '…' else n.body end
      ) order by array_position(v_notes, n.id)), '[]'::jsonb)
      from public.notes n
      where n.id = any (v_notes)
    )
  );
  if octet_length(v_snapshot::text) > 300000 then
    raise exception 'the report is too large; select fewer items' using errcode = '54000';
  end if;
  return v_snapshot;
end;
$$;

-- What publishing would store, for the approver to review. Project editors only.
create function public.preview_project_report(p_project_id uuid, p_options jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not private.can_edit_project(p_project_id) then
    raise exception 'only the project lead or an owner or admin can prepare a client report'
      using errcode = '42501';
  end if;
  return private.build_project_report(p_project_id, p_options);
end;
$$;

-- Stores the approved snapshot, but only if it is exactly what the approver previewed. The
-- client picks p_report_id once per approved preview, so a repeat after a lost response returns
-- that report without rebuilding, storing or recording it again (even if the project changed
-- meanwhile). The id is refused for another caller or another project.
create function public.publish_project_report(
  p_project_id uuid,
  p_options jsonb,
  p_expected jsonb,
  p_report_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_snapshot jsonb;
  v_workspace uuid;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not private.can_edit_project(p_project_id) then
    raise exception 'only the project lead or an owner or admin can publish a client report'
      using errcode = '42501';
  end if;
  if p_report_id is null then
    raise exception 'a report id is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.project_reports r where r.id = p_report_id) then
    v_snapshot := private.build_project_report(p_project_id, p_options);
    if p_expected is null or v_snapshot is distinct from p_expected then
      raise exception 'the project changed after the preview; review the report again'
        using errcode = '40001';
    end if;
    select workspace_id into v_workspace from public.projects where id = p_project_id;
    -- No conflict target: every unique index here leads with id, and a concurrent call with the
    -- same id (a double submit) then waits for it and stores nothing, rather than failing.
    insert into public.project_reports (id, workspace_id, project_id, title, snapshot, created_by)
    values (p_report_id, v_workspace, p_project_id, v_snapshot ->> 'title', v_snapshot, auth.uid())
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      perform private.record_project_activity(v_workspace, p_project_id, 'report_published', v_id,
        jsonb_build_object('title', v_snapshot ->> 'title'));
      return v_id;
    end if;
  end if;
  -- The id is taken: a repeat by its publisher for this project gets it back.
  if exists (
    select 1 from public.project_reports r
    where r.id = p_report_id and r.project_id = p_project_id and r.created_by = auth.uid()
  ) then
    return p_report_id;
  end if;
  raise exception 'this report id is already used' using errcode = '22023';
end;
$$;

-- A share link for an approved report. The token is returned once; only its sha256 is stored.
create function public.create_project_report_link(p_report_id uuid, p_expires_at timestamptz)
returns table (link_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.project_reports;
  v_expires timestamptz;
  v_token text;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select * into v_report from public.project_reports r where r.id = p_report_id;
  if not found or not private.is_workspace_member(v_report.workspace_id) then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  if not private.can_edit_project(v_report.project_id) then
    raise exception 'only the project lead or an owner or admin can share a client report'
      using errcode = '42501';
  end if;
  -- The browser computes the expiry, so a client clock running ahead would push a 90-day choice
  -- just past the limit: up to a day over is clamped to 90 days (stored, returned and recorded).
  if p_expires_at is null
     or p_expires_at <= now() + interval '5 minutes'
     or p_expires_at > now() + interval '91 days' then
    raise exception 'a link must expire within 90 days' using errcode = '22023';
  end if;
  v_expires := least(p_expires_at, now() + interval '90 days');
  -- Serialises concurrent creators for one report: the next waits here, then its count (a new
  -- statement, so a fresh read) sees the link just added, and two calls cannot both pass the cap.
  -- NO KEY UPDATE does not block the key-share lock that the link's foreign key check takes.
  perform 1 from public.project_reports r where r.id = p_report_id for no key update;
  if (select count(*) from public.project_report_links l
      where l.report_id = p_report_id and l.revoked_at is null and l.expires_at > now()) >= 10 then
    raise exception 'this report already has 10 active links; revoke one first' using errcode = '54000';
  end if;
  -- 2 × 122 random bits from gen_random_uuid (no extension required), as for invitations.
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.project_report_links (workspace_id, report_id, token_hash, expires_at, created_by)
  values (v_report.workspace_id, p_report_id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
          v_expires, auth.uid())
  returning id into v_id;
  perform private.record_project_activity(v_report.workspace_id, v_report.project_id,
    'report_link_created', v_id,
    jsonb_build_object('title', v_report.title, 'expiresAt', v_expires));
  return query select v_id, v_token, v_expires;
end;
$$;

-- Revokes a share link at once. Revoking twice changes nothing.
create function public.revoke_project_report_link(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.project_report_links;
  v_report public.project_reports;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select * into v_link from public.project_report_links l where l.id = p_link_id;
  if not found or not private.is_workspace_member(v_link.workspace_id) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  select * into v_report from public.project_reports r where r.id = v_link.report_id;
  if not private.can_edit_project(v_report.project_id) then
    raise exception 'only the project lead or an owner or admin can revoke a link'
      using errcode = '42501';
  end if;
  if v_link.revoked_at is not null then
    return;
  end if;
  update public.project_report_links set revoked_at = now(), revoked_by = auth.uid()
  where id = p_link_id;
  perform private.record_project_activity(v_report.workspace_id, v_report.project_id,
    'report_link_revoked', p_link_id, jsonb_build_object('title', v_report.title));
end;
$$;

-- The public read path: the approved snapshot behind a live link, or null. The same null for an
-- unknown, malformed, expired or revoked token, so a caller learns nothing from the answer.
create function public.read_shared_project_report(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link_id uuid;
  v_result jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  select l.id,
         jsonb_build_object('report', r.snapshot, 'publishedAt', r.created_at, 'expiresAt', l.expires_at)
    into v_link_id, v_result
  from public.project_report_links l
  join public.project_reports r on r.id = l.report_id
  where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and l.revoked_at is null
    and l.expires_at > now();
  if v_link_id is null then
    return null;
  end if;
  -- The count stops at the integer maximum: an overflow would break the link for its client.
  update public.project_report_links
  set view_count = case when view_count < 2147483647 then view_count + 1 else view_count end,
      last_viewed_at = now()
  where id = v_link_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on public.project_milestones, public.project_milestone_tasks, public.project_deliverables,
  public.project_deliverable_tasks, public.project_deliverable_items, public.project_resources,
  public.project_activity, public.project_reports, public.project_report_links
from anon, authenticated;

grant select on public.project_milestones to authenticated;
grant insert (id, workspace_id, project_id, title, description, internal_notes, status, target_date,
  owner_id, position, created_by) on public.project_milestones to authenticated;
grant update (title, description, internal_notes, status, target_date, owner_id, position, archived_at)
  on public.project_milestones to authenticated;

grant select, delete on public.project_milestone_tasks to authenticated;
grant insert (workspace_id, milestone_id, task_id) on public.project_milestone_tasks to authenticated;

grant select on public.project_deliverables to authenticated;
grant insert (id, workspace_id, project_id, milestone_id, title, description, status, owner_id,
  due_date, delivery_url, created_by) on public.project_deliverables to authenticated;
grant update (milestone_id, title, description, status, owner_id, due_date, delivery_url, archived_at)
  on public.project_deliverables to authenticated;

grant select, delete on public.project_deliverable_tasks to authenticated;
grant insert (workspace_id, deliverable_id, task_id) on public.project_deliverable_tasks to authenticated;

grant select, delete on public.project_deliverable_items to authenticated;
grant insert (id, workspace_id, deliverable_id, title, done, position, created_by)
  on public.project_deliverable_items to authenticated;
grant update (title, done, position) on public.project_deliverable_items to authenticated;

grant select, delete on public.project_resources to authenticated;
grant insert (id, workspace_id, project_id, title, url, kind, description, created_by)
  on public.project_resources to authenticated;
grant update (title, url, kind, description) on public.project_resources to authenticated;

grant select on public.project_activity to authenticated;
grant select on public.project_reports to authenticated;
-- Everything except token_hash.
grant select (id, workspace_id, report_id, expires_at, revoked_at, revoked_by, created_by, created_at,
  last_viewed_at, view_count) on public.project_report_links to authenticated;

revoke execute on function
  public.project_records_guard_archived(),
  public.project_records_check_owner(),
  public.project_milestones_bump_version(),
  public.project_milestones_track_completion(),
  public.project_deliverables_track_delivery(),
  public.project_deliverables_check_milestone(),
  public.project_deliverables_guard_fields(),
  public.project_links_check_project(),
  public.tasks_guard_archived_links()
from public, anon, authenticated;

revoke execute on function
  private.record_project_activity(uuid, uuid, text, uuid, jsonb),
  private.build_project_report(uuid, jsonb),
  private.project_activity_from_projects(),
  private.project_activity_from_tasks(),
  private.project_activity_from_milestones(),
  private.project_activity_from_deliverables(),
  private.project_activity_from_resources(),
  private.tasks_unlink_moved()
from public, anon, authenticated;

revoke execute on function
  private.can_edit_project(uuid),
  private.can_edit_milestone(uuid),
  private.can_edit_deliverable(uuid)
from public, anon;
grant execute on function
  private.can_edit_project(uuid),
  private.can_edit_milestone(uuid),
  private.can_edit_deliverable(uuid)
to authenticated;

revoke execute on function
  public.reorder_project_milestones(uuid, uuid[]),
  public.preview_project_report(uuid, jsonb),
  public.publish_project_report(uuid, jsonb, jsonb, uuid),
  public.create_project_report_link(uuid, timestamptz),
  public.revoke_project_report_link(uuid),
  public.read_shared_project_report(text)
from public, anon;
grant execute on function
  public.reorder_project_milestones(uuid, uuid[]),
  public.preview_project_report(uuid, jsonb),
  public.publish_project_report(uuid, jsonb, jsonb, uuid),
  public.create_project_report_link(uuid, timestamptz),
  public.revoke_project_report_link(uuid)
to authenticated;
-- The single deliberate exception to "anon executes nothing": the read-only share link.
grant execute on function public.read_shared_project_report(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Realtime (Supabase only; Realtime applies each subscriber's RLS). project_report_links stays
-- out, so its token hashes never travel to subscribers.
-- ---------------------------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.project_milestones, public.project_milestone_tasks, public.project_deliverables,
        public.project_deliverable_tasks, public.project_deliverable_items, public.project_resources,
        public.project_activity, public.project_reports;
  end if;
end;
$$;
