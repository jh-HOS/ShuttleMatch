-- MintonMatch v2 — 0003 RPC functions
-- PRD v2.3 4.1.1, 4.1.3, 4.2.3, 4.3.2, 4.3.7 / impl plan P3, R-3, R-7
--
-- Doc basis (Context7 /supabase/supabase):
--   * guides/database/functions.mdx
--       - "Security definer vs invoker": a definer function runs as its owner
--         (postgres, bypasses RLS) and is callable by every role by default →
--         check ownership in the body AND narrow EXECUTE.
--       - definer functions must pin `set search_path = ''`; every relation in
--         the body is then schema-qualified.
--       - "Function privileges": new functions get EXECUTE via PUBLIC → revoke
--         from public and anon, then grant to the role that needs it.
--   * guides/database/postgres/row-level-security.mdx — internal security
--     definer functions live in a non-exposed `private` schema; never create a
--     security definer function in an exposed schema. The exposed
--     public.* merge-ticket functions are therefore thin security invoker
--     wrappers around private.* definer functions.
--   * guides/database/debugging-functions.mdx — `raise exception` ends the
--     function and reverts the transaction, so every statement inside one
--     function call commits or rolls back together.
--     NOT verified by docs: that one PostgREST /rpc call == one transaction
--     (R-7) → integration test.
--
-- Data-only functions are `security invoker`: they run as the caller
-- (authenticated) and every read/write is filtered by the RLS policies in
-- 20261216000002_rls.sql. All functions pin search_path = '' and schema-qualify names.
--
-- Session state JSON (shared/matching.js, v1 Matching.gs):
--   state.participants[] = { player_id: text, status: 'waiting'|'playing'|'resting'|'left', ... }
--   state.courts[]       = { court_number, status, match: null | { team_a: [id,id], team_b: [id,id], selection_order: [id x4], ... } }

-- ===========================================================================
-- commit_session — idempotent, optimistically locked session save (4.2.3)
-- ===========================================================================
create or replace function public.commit_session(
  p_request_id   uuid,
  p_base_version integer,
  p_session_id   uuid,
  p_status       text,
  p_state        jsonb,
  p_response     jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_club_id uuid;
  v_stored  jsonb;
  v_version integer;
  v_state   jsonb;
  v_result  jsonb;
begin
  if p_request_id is null or p_base_version is null or p_base_version < 0
     or (p_response is not null and jsonb_typeof(p_response) <> 'object') then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;

  select c.id into v_club_id
    from public.clubs c
   where c.owner_id = (select auth.uid());
  if v_club_id is null then
    return jsonb_build_object('ok', false, 'code', 'club_not_found');
  end if;

  -- 1. Idempotency: same request ID → first result.
  select pr.response into v_stored
    from public.processed_requests pr
   where pr.club_id = v_club_id and pr.request_id = p_request_id;
  if found then
    return v_stored;
  end if;

  -- 2. Optimistic lock. A concurrent writer holding the row lock makes this
  --    wait; after it commits the WHERE is re-checked against the new version.
  update public.club_sessions s
     set session_id = p_session_id,
         status     = p_status,
         state      = p_state,
         version    = s.version + 1,
         updated_at = now()
   where s.club_id = v_club_id
     and s.version = p_base_version
  returning s.version into v_version;

  -- First session of the club (start_session with base version 0, no row yet).
  if v_version is null and p_base_version = 0 then
    insert into public.club_sessions (club_id, session_id, status, state, version, updated_at)
    values (v_club_id, p_session_id, p_status, p_state, 1, now())
    on conflict (club_id) do nothing
    returning version into v_version;
  end if;

  if v_version is null then
    -- A concurrent duplicate of this same request may have committed while we
    -- waited on the row lock: return its stored result, not a conflict.
    select pr.response into v_stored
      from public.processed_requests pr
     where pr.club_id = v_club_id and pr.request_id = p_request_id;
    if found then
      return v_stored;
    end if;

    select s.version, s.state into v_version, v_state
      from public.club_sessions s
     where s.club_id = v_club_id;
    return jsonb_build_object(
      'ok', false,
      'code', 'version_conflict',
      'version', coalesce(v_version, 0),
      'state', v_state
    );
  end if;

  -- 3. Record the result (conflicts are not recorded) and prune old rows
  --    (7 days; pg_cron is not used).
  v_result := coalesce(p_response, '{}'::jsonb)
              || jsonb_build_object('ok', true, 'version', v_version);

  insert into public.processed_requests (club_id, request_id, response)
  values (v_club_id, p_request_id, v_result);

  delete from public.processed_requests pr
   where pr.club_id = v_club_id
     and pr.created_at < now() - interval '7 days';

  return v_result;
end;
$$;

-- ===========================================================================
-- apply_player_ops — ordered insert/update of players in one transaction
-- (4.3.3 CSV, 4.3.6 direct edit, 4.3.7)
--
-- p_ops: the ops array of shared/csv-plan.js planCsvImport() (canonical
-- contract — keep in sync), applied in array order:
--   { "op": "insert", "row", "ref", "base_name", "suffix", "gender",
--     "experience_months", "grade", "registered_on" }
--   { "op": "update", "row", "id", "changes": { any of base_name, suffix, gender,
--     experience_months, grade, registered_on } }
--     - only keys present in "changes" change; "grade": null clears the grade.
--     - "id" may also be a "ref" of an earlier insert in the same call.
--   "row" is echoed back; "ref" is only used for the ref → id mapping.
-- Returns { ok: true, results: [ { index, row, op, id, ref? } ], refs: { ref: id } }.
-- Any error (unique violation on players_active_name_uq, unknown/deleted/other
-- club id, check violation, bad op) raises → the whole call rolls back,
-- including the idempotency claim row.
-- ===========================================================================
create or replace function public.apply_player_ops(
  p_request_id uuid,
  p_ops        jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_club_id uuid;
  v_stored  jsonb;
  v_rows    integer;
  v_op      jsonb;
  v_idx     bigint;
  v_kind    text;
  v_data    jsonb;
  v_target  text;
  v_id      uuid;
  v_results jsonb := '[]'::jsonb;
  v_refs    jsonb := '{}'::jsonb;
  v_result  jsonb;
begin
  if p_request_id is null or p_ops is null or jsonb_typeof(p_ops) <> 'array' then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;

  select c.id into v_club_id
    from public.clubs c
   where c.owner_id = (select auth.uid());
  if v_club_id is null then
    return jsonb_build_object('ok', false, 'code', 'club_not_found');
  end if;

  -- Claim the request ID first. A concurrent duplicate blocks on the unique
  -- index until this transaction ends, then hits the conflict and returns the
  -- stored response (or proceeds if this one rolled back).
  insert into public.processed_requests (club_id, request_id, response)
  values (v_club_id, p_request_id, '{}'::jsonb)
  on conflict (club_id, request_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    select pr.response into v_stored
      from public.processed_requests pr
     where pr.club_id = v_club_id and pr.request_id = p_request_id;
    return v_stored;
  end if;

  for v_op, v_idx in
    select e.value, e.ordinality
      from jsonb_array_elements(p_ops) with ordinality as e(value, ordinality)
     order by e.ordinality
  loop
    if jsonb_typeof(v_op) is distinct from 'object' then
      raise exception 'invalid_op at index %', v_idx - 1 using errcode = '22023';
    end if;
    v_kind := v_op ->> 'op';

    if v_kind = 'insert' then
      insert into public.players (
        club_id, base_name, suffix, gender, experience_months, grade, registered_on
      )
      values (
        v_club_id,
        v_op ->> 'base_name',
        coalesce(v_op ->> 'suffix', ''),
        v_op ->> 'gender',
        coalesce((v_op ->> 'experience_months')::integer, 0),
        v_op ->> 'grade',
        coalesce((v_op ->> 'registered_on')::date, (now() at time zone 'Asia/Seoul')::date)
      )
      returning id into v_id;

      if (v_op ->> 'ref') is not null then
        v_refs := v_refs || jsonb_build_object(v_op ->> 'ref', v_id);
      end if;

    elsif v_kind = 'update' then
      v_data := v_op -> 'changes';
      v_target := v_op ->> 'id';
      if jsonb_typeof(v_data) is distinct from 'object' or v_target is null then
        raise exception 'invalid_op at index %', v_idx - 1 using errcode = '22023';
      end if;
      -- An earlier insert's ref resolves to its new id.
      v_target := coalesce(v_refs ->> v_target, v_target);

      update public.players p
         set base_name         = case when v_data ? 'base_name' then v_data ->> 'base_name' else p.base_name end,
             suffix            = case when v_data ? 'suffix' then coalesce(v_data ->> 'suffix', '') else p.suffix end,
             gender            = case when v_data ? 'gender' then v_data ->> 'gender' else p.gender end,
             experience_months = case when v_data ? 'experience_months'
                                      then (v_data ->> 'experience_months')::integer
                                      else p.experience_months end,
             grade             = case when v_data ? 'grade' then v_data ->> 'grade' else p.grade end,
             registered_on     = case when v_data ? 'registered_on'
                                      then (v_data ->> 'registered_on')::date
                                      else p.registered_on end,
             updated_at        = now()
       where p.id = v_target::uuid
         and p.club_id = v_club_id
         and p.deleted_at is null
      returning p.id into v_id;

      if not found then
        raise exception 'player_not_found at index %', v_idx - 1 using errcode = 'P0002';
      end if;

    else
      raise exception 'invalid_op at index %', v_idx - 1 using errcode = '22023';
    end if;

    v_results := v_results || jsonb_build_array(
      jsonb_strip_nulls(jsonb_build_object(
        'index', v_idx - 1,
        'row', v_op -> 'row',
        'op', v_kind,
        'id', v_id,
        'ref', case when v_kind = 'insert' then v_op -> 'ref' end
      ))
    );
  end loop;

  v_result := jsonb_build_object('ok', true, 'results', v_results, 'refs', v_refs);

  update public.processed_requests pr
     set response = v_result
   where pr.club_id = v_club_id and pr.request_id = p_request_id;

  return v_result;
end;
$$;

-- ===========================================================================
-- delete_player — idempotent soft delete with session checks (4.3.2)
-- Returns { ok: true, id, version } or { ok: false, code } with code in
--   'club_not_found' | 'player_not_found' | 'player_in_match' | 'player_attending'
-- version: the club_sessions version after the delete (bumped by 1 when a
-- session row exists, so a stale command from another window that was based on
-- the old roster gets version_conflict instead of re-adding the player;
-- 0 when no session row exists). Clients must adopt this version as their
-- next base_version.
-- The first result per p_request_id (success or rejection) is stored and
-- returned again on resend (4.2.3).
-- ===========================================================================
create or replace function public.delete_player(p_request_id uuid, p_player_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_club_id uuid;
  v_pid     text := p_player_id::text;
  v_rows    integer;
  v_stored  jsonb;
  v_status  text;
  v_state   jsonb;
  v_courts  jsonb;
  v_parts   jsonb;
  v_version integer := 0;
  v_result  jsonb;
begin
  if p_request_id is null or p_player_id is null then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;

  select c.id into v_club_id
    from public.clubs c
   where c.owner_id = (select auth.uid());
  if v_club_id is null then
    return jsonb_build_object('ok', false, 'code', 'club_not_found');
  end if;

  -- Claim the request ID (same pattern as apply_player_ops).
  insert into public.processed_requests (club_id, request_id, response)
  values (v_club_id, p_request_id, '{}'::jsonb)
  on conflict (club_id, request_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    select pr.response into v_stored
      from public.processed_requests pr
     where pr.club_id = v_club_id and pr.request_id = p_request_id;
    return v_stored;
  end if;

  perform 1
     from public.players p
    where p.id = p_player_id and p.club_id = v_club_id and p.deleted_at is null
      for update;

  if not found then
    v_result := jsonb_build_object('ok', false, 'code', 'player_not_found');
  else
    -- Lock the session row so a concurrent commit_session cannot put this
    -- player into a match / the attendance list between check and delete.
    select s.status, s.state, s.version into v_status, v_state, v_version
      from public.club_sessions s
     where s.club_id = v_club_id
       for update;

    if found then
      v_courts := case when jsonb_typeof(v_state -> 'courts') = 'array'
                       then v_state -> 'courts' else '[]'::jsonb end;
      v_parts  := case when jsonb_typeof(v_state -> 'participants') = 'array'
                       then v_state -> 'participants' else '[]'::jsonb end;

      -- In a court match (any session status; closed sessions have no matches).
      if exists (
           select 1
             from jsonb_array_elements(v_courts) as c(court)
            where jsonb_typeof(c.court -> 'match') = 'object'
              and (   coalesce((c.court -> 'match' -> 'team_a') ? v_pid, false)
                   or coalesce((c.court -> 'match' -> 'team_b') ? v_pid, false)
                   or coalesce((c.court -> 'match' -> 'selection_order') ? v_pid, false))
         )
         or exists (
           select 1
             from jsonb_array_elements(v_parts) as pt(entry)
            where pt.entry ->> 'player_id' = v_pid
              and pt.entry ->> 'status' = 'playing'
         ) then
        v_result := jsonb_build_object('ok', false, 'code', 'player_in_match');

      -- Attending today (waiting / resting) — active session only.
      elsif v_status = 'active' and exists (
           select 1
             from jsonb_array_elements(v_parts) as pt(entry)
            where pt.entry ->> 'player_id' = v_pid
              and pt.entry ->> 'status' in ('waiting', 'resting')
         ) then
        v_result := jsonb_build_object('ok', false, 'code', 'player_attending');

      else
        update public.club_sessions s
           set version = s.version + 1,
               updated_at = now()
         where s.club_id = v_club_id
        returning s.version into v_version;
      end if;
    else
      v_version := 0;
    end if;

    if v_result is null then
      update public.players p
         set deleted_at = now(),
             updated_at = now()
       where p.id = p_player_id and p.club_id = v_club_id;
      v_result := jsonb_build_object('ok', true, 'id', p_player_id, 'version', v_version);
    end if;
  end if;

  update public.processed_requests pr
     set response = v_result
   where pr.club_id = v_club_id and pr.request_id = p_request_id;

  return v_result;
end;
$$;

-- ===========================================================================
-- Merge tickets (4.1.1, plan R-3)
--
-- merge_tickets has RLS on and no policies (0002), so a normal caller cannot
-- read or write it. Instead of giving the server the service role key for
-- ticket issue/inspect, two SECURITY DEFINER functions in the non-exposed
-- `private` schema do exactly one thing each and only for auth.uid():
--   * issue:   insert a ticket owned by the caller.
--   * inspect: validate unused + unexpired, refuse when the caller IS the
--              owner, and only then return the owner's club summary (needed
--              for the 4.1.1 step 3 side-by-side preview, which the caller's
--              RLS cannot read). The owner's user id is never returned to a
--              client-role caller.
-- Consuming the ticket happens server-side with the service role:
--   * consume_merge_ticket (EXECUTE: service_role only) atomically marks the
--     ticket used in ONE statement and returns the owner id; of two concurrent
--     discards only one gets a non-null result.
--   * the server then deletes the discarded auth user with
--     supabase.auth.admin.deleteUser (not SQL), after verifying ticket + B
--     session + re-typed club name (4.1.3). FK cascades remove that user's
--     club, players, sessions, processed_requests and tickets.
-- The raw token never reaches SQL; the server passes its hash.
-- ===========================================================================
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create or replace function private.issue_merge_ticket(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_token_hash is null or char_length(p_token_hash) < 32 then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;
  if not exists (select 1 from public.clubs c where c.owner_id = v_uid) then
    return jsonb_build_object('ok', false, 'code', 'club_not_found');
  end if;

  -- One live ticket per user: a new issue replaces the caller's unused ones.
  delete from public.merge_tickets t
   where t.user_id = v_uid and t.used_at is null;

  insert into public.merge_tickets (user_id, token_hash, expires_at)
  values (v_uid, p_token_hash, now() + interval '10 minutes')
  returning expires_at into v_expires;

  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

create or replace function private.inspect_merge_ticket(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_owner uuid;
  v_club  jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_token_hash is null then
    return jsonb_build_object('ok', false, 'code', 'ticket_invalid');
  end if;

  select t.user_id into v_owner
    from public.merge_tickets t
   where t.token_hash = p_token_hash
     and t.used_at is null
     and t.expires_at > now();

  -- Missing, used and expired are reported the same way (4.1.1 step 2).
  if v_owner is null then
    return jsonb_build_object('ok', false, 'code', 'ticket_invalid');
  end if;
  if v_owner = v_uid then
    return jsonb_build_object('ok', false, 'code', 'ticket_same_user');
  end if;

  select jsonb_build_object(
           'id', c.id,
           'name', c.name,
           'player_count', (select count(*) from public.players p
                             where p.club_id = c.id and p.deleted_at is null),
           'has_active_session', exists (select 1 from public.club_sessions s
                                          where s.club_id = c.id and s.status = 'active')
         )
    into v_club
    from public.clubs c
   where c.owner_id = v_owner;

  return jsonb_build_object('ok', true, 'owner_club', v_club);
end;
$$;

-- Exposed RPC entry points (security invoker wrappers).
create or replace function public.issue_merge_ticket(p_token_hash text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.issue_merge_ticket(p_token_hash);
$$;

create or replace function public.inspect_merge_ticket(p_token_hash text)
returns jsonb
language sql
security invoker
set search_path = ''
stable
as $$
  select private.inspect_merge_ticket(p_token_hash);
$$;

-- Service-role only. security invoker: service_role has the table grant and
-- BYPASSRLS, so no definer is needed. Returns the ticket owner's user id, or
-- NULL when the ticket is missing, used, expired, or owned by p_caller.
create or replace function public.consume_merge_ticket(p_token_hash text, p_caller uuid)
returns uuid
language sql
security invoker
set search_path = ''
as $$
  update public.merge_tickets t
     set used_at = now()
   where t.token_hash = p_token_hash
     and t.used_at is null
     and t.expires_at > now()
     and t.user_id <> p_caller
  returning t.user_id;
$$;

-- ===========================================================================
-- EXECUTE privileges (functions.mdx "Function privileges")
-- ===========================================================================
revoke execute on function public.commit_session(uuid, integer, uuid, text, jsonb, jsonb) from public, anon;
revoke execute on function public.apply_player_ops(uuid, jsonb)                           from public, anon;
revoke execute on function public.delete_player(uuid, uuid)                               from public, anon;
revoke execute on function public.issue_merge_ticket(text)                                from public, anon;
revoke execute on function public.inspect_merge_ticket(text)                              from public, anon;
revoke execute on function private.issue_merge_ticket(text)                               from public, anon;
revoke execute on function private.inspect_merge_ticket(text)                             from public, anon;
revoke execute on function public.consume_merge_ticket(text, uuid)                        from public, anon, authenticated;

grant execute on function public.commit_session(uuid, integer, uuid, text, jsonb, jsonb) to authenticated;
grant execute on function public.apply_player_ops(uuid, jsonb)                           to authenticated;
grant execute on function public.delete_player(uuid, uuid)                               to authenticated;
grant execute on function public.issue_merge_ticket(text)                                to authenticated;
grant execute on function public.inspect_merge_ticket(text)                              to authenticated;
grant execute on function private.issue_merge_ticket(text)                               to authenticated;
grant execute on function private.inspect_merge_ticket(text)                             to authenticated;
grant execute on function public.consume_merge_ticket(text, uuid)                        to service_role;
