-- MintonMatch v2 — 0005 share links last until the session is closed
-- A link belongs to the session that was active when it was created. It stops working when that
-- session is closed or replaced, when the owner revokes it, or after 24 hours (safety cap for a
-- session nobody closed). Signatures and grants from 0004 are unchanged.

-- Links from 0004 have no session: they read as expired and are swept on the next create.
alter table public.share_links add column session_id uuid;

create or replace function private.create_share_link(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_club_id    uuid;
  v_session_id uuid;
  v_expires    timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_token_hash is null or char_length(p_token_hash) < 32 then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;
  select c.id into v_club_id from public.clubs c where c.owner_id = v_uid;
  if v_club_id is null then
    return jsonb_build_object('ok', false, 'code', 'club_not_found');
  end if;
  select cs.session_id into v_session_id
    from public.club_sessions cs
   where cs.club_id = v_club_id and cs.status = 'active';
  if v_session_id is null then
    return jsonb_build_object('ok', false, 'code', 'no_active_session');
  end if;

  delete from public.share_links s
   where s.club_id = v_club_id
     and (s.expires_at <= now() or s.session_id is distinct from v_session_id);
  insert into public.share_links (token_hash, club_id, session_id, expires_at)
  values (p_token_hash, v_club_id, v_session_id, now() + interval '24 hours')
  returning expires_at into v_expires;

  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

-- Anyone with the token: club name + session snapshot, or NULL when missing, expired or closed.
create or replace function private.read_shared_board(p_token_hash text)
returns jsonb
language sql
security definer
set search_path = ''
stable
as $$
  select jsonb_build_object(
           'club_name', c.name,
           'expires_at', s.expires_at,
           'state', cs.state,
           'version', cs.version)
    from public.share_links s
    join public.clubs c on c.id = s.club_id
    join public.club_sessions cs on cs.club_id = s.club_id
                                and cs.session_id = s.session_id
                                and cs.status = 'active'
   where s.token_hash = p_token_hash
     and s.expires_at > now();
$$;
