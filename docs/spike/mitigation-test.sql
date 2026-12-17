-- P0 스파이크 보완책 검증 (2026-12-16, 스파이크 프로젝트에서 실행 후 schema 삭제)
-- 삭제된/폐기된/로그아웃된 사용자의 JWT를 request.jwt.claims로 재현해 RLS를 평가한다.

create schema if not exists spike_m;
grant usage on schema spike_m to authenticated;
create table spike_m.admins (user_id uuid primary key references auth.users(id) on delete cascade, revoked_at timestamptz);

-- (a) FK: 소유자 → auth.users
create table spike_m.t_fk (id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade, body text);
alter table spike_m.t_fk enable row level security;
create policy p on spike_m.t_fk for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- (b) RLS: 살아 있는 관리자인지
create table spike_m.t_admin (id bigint generated always as identity primary key, owner_id uuid not null default auth.uid(), body text);
alter table spike_m.t_admin enable row level security;
create function spike_m.is_live_admin() returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from spike_m.admins a where a.user_id = auth.uid() and a.revoked_at is null) $$;
create policy p on spike_m.t_admin for all to authenticated
  using (owner_id = auth.uid() and spike_m.is_live_admin()) with check (owner_id = auth.uid() and spike_m.is_live_admin());

-- (c) RLS: JWT session_id가 auth.sessions에 살아 있는지
create table spike_m.t_sess (id bigint generated always as identity primary key, owner_id uuid not null default auth.uid(), body text);
alter table spike_m.t_sess enable row level security;
create function spike_m.is_live_session() returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from auth.sessions s where s.id = nullif(auth.jwt()->>'session_id','')::uuid and s.user_id = auth.uid()) $$;
create policy p on spike_m.t_sess for all to authenticated
  using (owner_id = auth.uid() and spike_m.is_live_session()) with check (owner_id = auth.uid() and spike_m.is_live_session());

grant select, insert on spike_m.t_fk, spike_m.t_admin, spike_m.t_sess to authenticated;

-- 각 케이스: set_config('request.jwt.claims', {sub, role:'authenticated', session_id}) → set local role authenticated
--   → insert / select 시도. 결과는 docs/spike/S1-S4.md "보완책 검증" 표 참고.
