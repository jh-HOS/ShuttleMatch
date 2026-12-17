-- MintonMatch v2 — 0002 RLS and table grants
-- PRD v2.3 4.1.3 / impl plan P3, R-4
--
-- Doc basis (Context7 /supabase/supabase):
--   * guides/database/postgres/row-level-security.mdx
--       - "Grants and policies": a grant decides whether a role may run an
--         operation at all, a policy decides which rows. New public tables may
--         start with every privilege granted to anon/authenticated/service_role,
--         and adding policies does not take those grants back. → revoke first,
--         then grant only what the app needs.
--       - Policies use `to authenticated` and wrap `(select auth.uid())` so the
--         optimizer evaluates it once per statement (initPlan).
--       - auth.uid() is NULL for anon requests, so these policies never match anon.
--   * guides/api/securing-your-api.mdx — explicit per-role GRANTs; service_role
--     bypasses RLS and is server-side only.
--
-- Every public table has RLS enabled (R-4). merge_tickets has RLS on and NO
-- policies: only service_role (BYPASSRLS) and the security definer functions in
-- 20261216000003_rpc.sql can touch it.

alter table public.clubs              enable row level security;
alter table public.players            enable row level security;
alter table public.club_sessions      enable row level security;
alter table public.processed_requests enable row level security;
alter table public.merge_tickets      enable row level security;

-- ---------------------------------------------------------------------------
-- Grants: start from zero for client roles, then grant the minimum.
-- ---------------------------------------------------------------------------
revoke all on table
  public.clubs, public.players, public.club_sessions,
  public.processed_requests, public.merge_tickets
from anon, authenticated;

-- clubs: create (4.1.2) and read/rename own club. Delete only via
-- service role auth-user deletion (4.1.1 / 4.6) + FK cascade.
grant select, insert, update on table public.clubs to authenticated;
-- players: soft delete only (4.3.2) → no DELETE grant.
grant select, insert, update on table public.players to authenticated;
-- club_sessions: written by commit_session (security invoker → caller's grants).
grant select, insert, update on table public.club_sessions to authenticated;
-- processed_requests: commit_session / apply_player_ops insert, read, update the
-- stored response, and delete own rows older than 7 days.
grant select, insert, update, delete on table public.processed_requests to authenticated;
-- merge_tickets: no client grant at all.

grant select, insert, update, delete on table
  public.clubs, public.players, public.club_sessions,
  public.processed_requests, public.merge_tickets
to service_role;

-- ---------------------------------------------------------------------------
-- clubs: owner only
-- ---------------------------------------------------------------------------
create policy clubs_select_own on public.clubs
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy clubs_insert_own on public.clubs
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy clubs_update_own on public.clubs
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Child tables: rows of the caller's club only
-- ---------------------------------------------------------------------------
create policy players_select_own on public.players
  for select to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy players_insert_own on public.players
  for insert to authenticated
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy players_update_own on public.players
  for update to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())))
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy club_sessions_select_own on public.club_sessions
  for select to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy club_sessions_insert_own on public.club_sessions
  for insert to authenticated
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy club_sessions_update_own on public.club_sessions
  for update to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())))
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy processed_requests_select_own on public.processed_requests
  for select to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy processed_requests_insert_own on public.processed_requests
  for insert to authenticated
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy processed_requests_update_own on public.processed_requests
  for update to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())))
  with check (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

create policy processed_requests_delete_own on public.processed_requests
  for delete to authenticated
  using (club_id in (select c.id from public.clubs c where c.owner_id = (select auth.uid())));

-- merge_tickets: intentionally no policies.
