-- P0 스파이크 S4용 테스트 테이블 (스파이크 프로젝트 SQL Editor에서 실행)
create table if not exists public.spike_notes (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid(),
  body text,
  created_at timestamptz default now()
);

alter table public.spike_notes enable row level security;

-- 새 프로젝트는 신규 테이블에 자동 권한을 주지 않으므로 명시적으로 부여
grant select, insert on public.spike_notes to authenticated;

create policy "own rows select" on public.spike_notes
  for select to authenticated using (owner_id = auth.uid());
create policy "own rows insert" on public.spike_notes
  for insert to authenticated with check (owner_id = auth.uid());
