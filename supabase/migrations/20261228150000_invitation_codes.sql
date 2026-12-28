-- Invitation codes people can read out: 6 digits instead of 64 characters.
--
-- Six digits can be guessed, so a code is worth nothing on its own:
--   * it is looked up only among the invitations waiting for the caller's own, confirmed address
--     (from auth.users, because a token can still name an address the account no longer has);
--   * every try counts against each of those invitations, and after ten they stop working.
--
-- Whoever learns the answer must not be able to undo the count, and a caller can make a request
-- fail on purpose (with a filter in its address, for example), or just time it. So it takes two:
--   1. enter_invitation_code saves the guess and counts it. It doesn't look whether it is right.
--   2. join_workspace answers about the saved guess, if an earlier transaction saved it: by then
--      the count can't be undone. Undoing or repeating the answer only gives the same one again.
--
-- Nobody can fill the million codes for somebody else's address either: a new invitation replaces
-- the one waiting in the same workspace, one account can have five waiting for one address, and a
-- code that fits two invitations joins neither.
--
-- Long codes made before this keep working through accept_invitation until they expire. It takes
-- nothing else any more: a short code there would not be counted.

alter table public.workspace_invitations
  add column tries integer not null default 0 check (tries >= 0),
  -- The last code entered, hashed like token_hash, and the transaction that saved it.
  add column guess_hash text,
  add column guessed_in bigint;
-- Owners and admins see that an invitation stopped working (the policy stays the same).
grant select (tries) on public.workspace_invitations to authenticated;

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

-- The caller's address, for finding the invitations sent to it.
create function private.invited_address()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'sign in to join a workspace' using errcode = '28000';
  end if;
  select lower(btrim(u.email)) into v_email
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'confirm your email address first' using errcode = '42501';
  end if;
  return v_email;
end;
$$;

revoke execute on function private.invited_address() from public;

create function public.enter_invitation_code(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := private.invited_address();
  -- "482 913" and "482-913" are the same code. Anything that isn't one guesses nothing.
  v_code text := substring(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g') from '^[0-9]{6}$');
begin
  update public.workspace_invitations i
  set tries = i.tries + (v_code is not null)::integer,
      guess_hash = encode(sha256(convert_to(i.id::text || ':' || v_code, 'UTF8')), 'hex'),
      guessed_in = pg_current_xact_id()::text::bigint
  from (
    -- Locked in one order, so tries made at the same time are counted one after the other.
    select w.id
    from public.workspace_invitations w
    where w.email = v_email and w.accepted_at is null and w.revoked_at is null
      and w.expires_at > now() and w.tries < 10
    order by w.id
    for update
  ) waiting
  where i.id = waiting.id;
end;
$$;

-- The workspace, or null when the code entered last isn't valid.
create function public.join_workspace()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := private.invited_address();
  v_matches uuid[];
  v_invitation public.workspace_invitations;
begin
  select array_agg(m.id) into v_matches
  from (
    select i.id
    from public.workspace_invitations i
    where i.email = v_email and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
      and i.guess_hash = i.token_hash
      and i.guessed_in <> pg_current_xact_id()::text::bigint
    order by i.id
    for update
  ) m;
  if coalesce(cardinality(v_matches), 0) <> 1 then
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

revoke execute on function public.enter_invitation_code(text), public.join_workspace() from public, anon;
grant execute on function public.enter_invitation_code(text), public.join_workspace() to authenticated;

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

-- Both look invitations up by address.
create index workspace_invitations_waiting on public.workspace_invitations (email)
  where accepted_at is null and revoked_at is null;
