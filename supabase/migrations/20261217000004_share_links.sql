-- MintonMatch v2 — 0004 read-only share links (1 hour)
-- The club owner issues a link; anyone holding it can read the current board until it expires.
-- Same pattern as merge tickets (0003): only the sha256 hash of the token is stored, the table
-- has no client grants, and access goes through security definer functions in `private`
-- behind thin security invoker wrappers in `public`.

create table public.share_links (
  token_hash text        primary key check (char_length(token_hash) >= 32),
  club_id    uuid        not null references public.clubs (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index share_links_club_id_idx on public.share_links (club_id);

alter table public.share_links enable row level security;
revoke all on table public.share_links from anon, authenticated;

-- Owner: create a link valid for 1 hour (also sweeps the club's expired links).
create or replace function private.create_share_link(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_club_id uuid;
  v_expires timestamptz;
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

  delete from public.share_links s where s.club_id = v_club_id and s.expires_at <= now();
  insert into public.share_links (token_hash, club_id, expires_at)
  values (p_token_hash, v_club_id, now() + interval '1 hour')
  returning expires_at into v_expires;

  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

-- Owner: revoke every share link of the caller's club. Returns the number removed.
create or replace function private.revoke_share_links()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_count integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  delete from public.share_links s
   using public.clubs c
   where s.club_id = c.id and c.owner_id = v_uid;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Anyone with the token: club name + session snapshot, or NULL when missing/expired.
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
           'version', coalesce(cs.version, 0))
    from public.share_links s
    join public.clubs c on c.id = s.club_id
    left join public.club_sessions cs on cs.club_id = s.club_id
   where s.token_hash = p_token_hash
     and s.expires_at > now();
$$;

create or replace function public.create_share_link(p_token_hash text)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.create_share_link(p_token_hash); $$;

create or replace function public.revoke_share_links()
returns integer language sql security invoker set search_path = ''
as $$ select private.revoke_share_links(); $$;

create or replace function public.read_shared_board(p_token_hash text)
returns jsonb language sql security invoker set search_path = '' stable
as $$ select private.read_shared_board(p_token_hash); $$;

-- anon needs schema usage only to reach private.read_shared_board through its wrapper;
-- every other private function already has EXECUTE revoked from anon (0003).
grant usage on schema private to anon;

revoke execute on function public.create_share_link(text)   from public, anon;
revoke execute on function public.revoke_share_links()      from public, anon;
revoke execute on function public.read_shared_board(text)   from public;
revoke execute on function private.create_share_link(text)  from public, anon;
revoke execute on function private.revoke_share_links()     from public, anon;
revoke execute on function private.read_shared_board(text)  from public;

grant execute on function public.create_share_link(text)   to authenticated;
grant execute on function public.revoke_share_links()      to authenticated;
grant execute on function public.read_shared_board(text)   to anon, authenticated;
grant execute on function private.create_share_link(text)  to authenticated;
grant execute on function private.revoke_share_links()     to authenticated;
grant execute on function private.read_shared_board(text)  to anon, authenticated;
