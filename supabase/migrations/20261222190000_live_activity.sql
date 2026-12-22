-- Studio Pulse: what is being recorded right now.
--
-- time_entries holds closed intervals only, so an open one could not be seen in the workspace
-- until it ended. live_activity holds one row per person and device: the interval that device is
-- recording at this moment, or nulls when it isn't recording. The desktop app writes the row when
-- it changes and repeats it every 30 seconds while something is recorded. Clients count the
-- seconds themselves from started_at, so nothing is sent per second.
--
--   * It is a preview, not a record. When the interval closes it is uploaded to time_entries
--     under the same id (entry_id), which is how readers avoid counting it twice.
--   * Who may read it is exactly who may read that person's time_entries.
--   * A row is readable for 90 seconds after it was last written: a computer that sleeps, crashes,
--     goes offline or signs out stops showing as live by itself.
--   * uploaded_at says when this device last uploaded closed intervals. It tells open pages to
--     read time again, once per upload. time_entries itself stays out of Realtime: a backlog or a
--     deleted workspace would send every subscriber one message per row.

create table public.live_activity (
  -- Realtime sends the primary key of a deleted row to every subscriber, so it must say nothing.
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_id uuid not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  entry_id uuid,
  application_id text check (application_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  application_name text check (char_length(btrim(application_name)) between 1 and 80 and char_length(application_name) <= 80),
  kind text check (kind in ('active', 'idle')),
  started_at timestamptz,
  uploaded_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (user_id, device_id),
  -- All of the interval, or none of it.
  check (num_nulls(entry_id, application_id, application_name, kind, started_at) in (0, 5))
);

create index live_activity_workspace on public.live_activity (workspace_id);

-- For open pages: "my entries that arrived since uploaded_at", whenever they were recorded.
create index time_entries_user_created on public.time_entries (user_id, created_at);

alter table public.live_activity enable row level security;

-- The same people as time_entries_select, while the row is fresh.
create policy live_activity_select on public.live_activity for select to authenticated
  using (
    updated_at > now() - interval '90 seconds'
    and (
      user_id = (select auth.uid())
      or (
        private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[])
        and exists (
          select 1 from public.workspaces w
          where w.id = workspace_id and w.time_entry_visibility = 'admins'
        )
      )
    )
  );

-- Written through set_live_activity only.
revoke all on public.live_activity from anon, authenticated;
grant select on public.live_activity to authenticated;

-- ---------------------------------------------------------------------------------------------
-- set_live_activity: this device's row, as the signed-in user. p_interval is null when nothing is
-- being recorded. SECURITY DEFINER because clients have no write access to the table; it only
-- ever touches the caller's own row.
-- ---------------------------------------------------------------------------------------------

create function public.set_live_activity(
  p_workspace_id uuid, p_device_id uuid, p_interval jsonb, p_uploaded boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started timestamptz;
begin
  if auth.uid() is null then
    raise exception 'sign in to share live activity' using errcode = '28000';
  end if;
  if not private.is_workspace_member(p_workspace_id) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  if p_interval is not null and jsonb_typeof(p_interval) not in ('object', 'null') then
    raise exception 'the interval must be a JSON object or null' using errcode = '22023';
  end if;
  v_started := (p_interval ->> 'startedAt')::timestamptz;
  -- time_entries accepts no interval longer than this either.
  if v_started < now() - interval '31 days' then
    raise exception 'the interval started too long ago' using errcode = '22023';
  end if;
  -- A device's clock may be wrong by hours. Anything later ('infinity' too) isn't a clock.
  if v_started > now() + interval '1 day' then
    raise exception 'the interval starts in the future' using errcode = '22023';
  end if;

  insert into public.live_activity as l (
    user_id, device_id, workspace_id, entry_id, application_id, application_name, kind,
    started_at, uploaded_at, updated_at)
  values (
    auth.uid(),
    p_device_id,
    p_workspace_id,
    (p_interval ->> 'entryId')::uuid,
    p_interval ->> 'applicationId',
    btrim(p_interval ->> 'applicationName'),
    p_interval ->> 'kind',
    v_started,
    case when p_uploaded then now() end,
    now()
  )
  on conflict (user_id, device_id) do update set
    workspace_id = excluded.workspace_id,
    entry_id = excluded.entry_id,
    application_id = excluded.application_id,
    application_name = excluded.application_name,
    kind = excluded.kind,
    started_at = excluded.started_at,
    uploaded_at = coalesce(excluded.uploaded_at, l.uploaded_at),
    updated_at = excluded.updated_at;
end;
$$;

revoke execute on function public.set_live_activity(uuid, uuid, jsonb, boolean) from public, anon;
grant execute on function public.set_live_activity(uuid, uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Realtime (Supabase only; Realtime applies each subscriber's RLS). Rows are cleared by an
-- update. They are deleted only with their workspace or account, and that event, which reaches
-- every subscriber, carries nothing but the random id.
-- ---------------------------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.live_activity;
  end if;
end;
$$;
