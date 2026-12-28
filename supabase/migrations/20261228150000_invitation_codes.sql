-- Invitation codes people can read out: 6 digits instead of 64 characters.
--
-- Six digits can be guessed, so a code is worth nothing on its own:
--   * it is looked up only among the invitations waiting for the caller's own, confirmed address
--     (from auth.users, because a token can still name an address the account no longer has);
--   * every wrong try counts against each of those invitations, and after ten they stop working.
-- An invalid code is answered with null, because an exception would roll the count back. A caller
-- must not be able to do that either, so:
--   * it returns one value (of a table, PostgREST's "exactly one row" would roll back);
--   * it answers only its own address: a GraphQL request, say, could fail on purpose after it;
--   * the API never lets a request ask for a rollback. That is the default, now written down.
--
-- Nobody can fill the million codes for somebody else's address either: a new invitation replaces
-- the one waiting in the same workspace, one account can have five waiting for one address, and a
-- code that fits two invitations joins neither.
--
-- Long codes made before this keep working through accept_invitation until they expire. It takes
-- nothing else any more: a short code there would not be counted.

alter table public.workspace_invitations
  add column failed_attempts integer not null default 0 check (failed_attempts >= 0);
-- Owners and admins see that an invitation stopped working (the policy stays the same).
grant select (failed_attempts) on public.workspace_invitations to authenticated;

create or replace function public.create_invitation(
  p_workspace_id uuid,
  p_email text,
  p_role public.workspace_role default 'member'
)
returns table (invitation_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  -- 32 random bits (the first 8 hex digits of a v4 UUID) spread over a million codes.
  v_code text := lpad(
    ((('x' || left(gen_random_uuid()::text, 8))::bit(32)::bigint & 4294967295) % 1000000)::text, 6, '0');
  v_email text := lower(btrim(p_email));
  v_expires timestamptz;
begin
  if p_role = 'owner' then
    raise exception 'invitations cannot grant ownership' using errcode = '42501';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin']::public.workspace_role[]) then
    raise exception 'only owners and admins can invite' using errcode = '42501';
  end if;
  if p_role = 'admin'
     and not private.has_workspace_role(p_workspace_id, array['owner']::public.workspace_role[]) then
    raise exception 'only owners can invite admins' using errcode = '42501';
  end if;
  -- One at a time per account, so the count below can't be outrun.
  perform pg_advisory_xact_lock(hashtextextended('create_invitation:' || auth.uid()::text, 0));
  update public.workspace_invitations i
  set revoked_at = now()
  where i.workspace_id = p_workspace_id and i.email = v_email
    and i.accepted_at is null and i.revoked_at is null;
  if (select count(*) from public.workspace_invitations i
      where i.invited_by = auth.uid() and i.email = v_email
        and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()) >= 5 then
    raise exception 'too many invitations are waiting for this address' using errcode = '54000';
  end if;
  insert into public.workspace_invitations as i (id, workspace_id, email, role, token_hash, invited_by)
  values (
    v_id, p_workspace_id, v_email, p_role,
    encode(sha256(convert_to(v_id::text || ':' || v_code, 'UTF8')), 'hex'),
    auth.uid()
  )
  returning i.expires_at into v_expires;
  return query select v_id, v_code, v_expires;
end;
$$;

create function public.join_workspace(p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_tries constant integer := 10;
  -- "482 913" and "482-913" are the same code.
  v_code text := regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g');
  v_email text;
  v_waiting uuid[];
  v_matches uuid[];
  v_invitation public.workspace_invitations;
begin
  if auth.uid() is null then
    raise exception 'sign in to join a workspace' using errcode = '28000';
  end if;
  if coalesce(nullif(current_setting('request.path', true), ''), '/rpc/join_workspace') not like '%/rpc/join_workspace' then
    raise exception 'call join_workspace directly' using errcode = '42501';
  end if;
  select lower(btrim(u.email)) into v_email
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'confirm your email address first' using errcode = '42501';
  end if;
  -- Not a code: nothing was guessed.
  if v_code !~ '^[0-9]{6}$' then
    return null;
  end if;

  -- Locked in one order, so tries made at the same time are counted one after the other.
  select array_agg(w.id) into v_waiting
  from (
    select i.id
    from public.workspace_invitations i
    where i.email = v_email and i.accepted_at is null and i.revoked_at is null
      and i.expires_at > now() and i.failed_attempts < c_tries
    order by i.id
    for update
  ) w;

  select coalesce(array_agg(i.id), '{}') into v_matches
  from public.workspace_invitations i
  where i.id = any (v_waiting)
    and i.token_hash = encode(sha256(convert_to(i.id::text || ':' || v_code, 'UTF8')), 'hex');
  if cardinality(v_matches) <> 1 then
    update public.workspace_invitations
    set failed_attempts = failed_attempts + 1
    where id = any (v_waiting);
    return null;
  end if;
  select * into v_invitation from public.workspace_invitations i where i.id = v_matches[1];

  insert into public.workspace_members as m (workspace_id, user_id, role)
  values (v_invitation.workspace_id, auth.uid(), v_invitation.role)
  on conflict (workspace_id, user_id) do update
    set status = 'active',
        -- Re-joining after removal takes the invited role; an active member keeps their role.
        role = case when m.status = 'removed' then excluded.role else m.role end;
  update public.workspace_invitations
  set accepted_at = now(), accepted_by = auth.uid()
  where id = v_invitation.id;
  return v_invitation.workspace_id;
end;
$$;

revoke execute on function public.join_workspace(text) from public, anon;
grant execute on function public.join_workspace(text) to authenticated;

-- For the long codes only, and by the account's own confirmed address, like join_workspace.
create or replace function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invitation public.workspace_invitations;
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'sign in to accept an invitation' using errcode = '28000';
  end if;
  if coalesce(p_token, '') ~ '^[0-9a-f]{64}$' then
    select * into v_invitation
    from public.workspace_invitations
    where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    for update;
  end if;
  if v_invitation.id is null
     or v_invitation.revoked_at is not null
     or v_invitation.accepted_at is not null
     or v_invitation.expires_at <= now() then
    raise exception 'this invitation is invalid or has expired' using errcode = 'P0002';
  end if;
  select lower(btrim(u.email)) into v_email
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'confirm your email address first' using errcode = '42501';
  end if;
  if v_invitation.email <> v_email then
    raise exception 'this invitation was sent to a different email address' using errcode = '42501';
  end if;
  insert into public.workspace_members as m (workspace_id, user_id, role)
  values (v_invitation.workspace_id, auth.uid(), v_invitation.role)
  on conflict (workspace_id, user_id) do update
    set status = 'active',
        -- Re-joining after removal takes the invited role; an active member keeps their role.
        role = case when m.status = 'removed' then excluded.role else m.role end;
  update public.workspace_invitations
  set accepted_at = now(), accepted_by = auth.uid()
  where id = v_invitation.id;
  return v_invitation.workspace_id;
end;
$$;

-- PostgREST's "db-tx-end": `Prefer: tx=rollback` would undo the count and still show the answer.
do $$
begin
  if exists (select from pg_catalog.pg_roles where rolname = 'authenticator') then
    alter role authenticator set pgrst.db_tx_end = 'commit';
    notify pgrst, 'reload config';
  end if;
end;
$$;

-- join_workspace looks invitations up by address.
create index workspace_invitations_waiting on public.workspace_invitations (email)
  where accepted_at is null and revoked_at is null;
