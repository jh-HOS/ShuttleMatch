-- MintonMatch v2 — 0099 down (rollback of 0001–0003)
-- Drops every object created by 20261216000001_schema.sql, 20261216000002_rls.sql, 20261216000003_rpc.sql in
-- reverse order. DESTROYS ALL MintonMatch DATA. Run on the test project first
-- (plan P3 rollback). Not part of the forward migration sequence.

-- 0004-0005: share links
drop function if exists public.read_shared_board(text);
drop function if exists public.revoke_share_links();
drop function if exists public.create_share_link(text);
drop function if exists private.read_shared_board(text);
drop function if exists private.revoke_share_links();
drop function if exists private.create_share_link(text);
drop table if exists public.share_links;

-- 0003: functions (public wrappers before the private functions they call)
drop function if exists public.inspect_merge_ticket(text);
drop function if exists public.issue_merge_ticket(text);
drop function if exists private.inspect_merge_ticket(text);
drop function if exists private.issue_merge_ticket(text);
drop function if exists public.consume_merge_ticket(text, uuid);
drop function if exists public.delete_player(uuid, uuid);
drop function if exists public.apply_player_ops(uuid, jsonb);
drop function if exists public.commit_session(uuid, integer, uuid, text, jsonb, jsonb);
-- No CASCADE: fails (and keeps the schema) if anything else lives in `private`.
drop schema if exists private;

-- 0002: policies, RLS flags and grants are dropped with their tables.

-- 0001: tables, children before parents (indexes go with the tables)
drop table if exists public.merge_tickets;
drop table if exists public.processed_requests;
drop table if exists public.club_sessions;
drop table if exists public.players;
drop table if exists public.clubs;
