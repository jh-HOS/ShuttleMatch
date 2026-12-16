-- MintonMatch v2 — 0001 schema
-- PRD v2.3 4.1, 4.1.1, 4.2.3, 4.3.7 / impl plan P3
--
-- Doc basis (Context7 /supabase/supabase):
--   * guides/auth/managing-user-data.mdx — user-data tables reference
--     `auth.users` by primary key with `on delete cascade`, so a hard delete of
--     the auth user (admin.deleteUser) removes that user's rows in the same
--     transaction. Used by 4.1.1 discard and 4.6 club delete (R-6).
--   * RLS, grants and functions are in 20261216000002_rls.sql and 20261216000003_rpc.sql.
--
-- Cascade chain (R-6):
--   auth.users ─┬─< clubs ─┬─< players
--               │          ├─< club_sessions
--               │          └─< processed_requests
--               └─< merge_tickets

-- ---------------------------------------------------------------------------
-- clubs: one admin (auth user) = one club
-- ---------------------------------------------------------------------------
create table public.clubs (
  id         uuid        primary key default gen_random_uuid(),
  owner_id   uuid        not null unique references auth.users (id) on delete cascade,
  name       text        not null,
  created_at timestamptz not null default now(),
  -- 4.1.2: 1–20 chars after trimming; store the trimmed value.
  constraint clubs_name_trimmed check (name = btrim(name)),
  constraint clubs_name_length  check (char_length(name) between 1 and 20)
);
-- owner_id is the RLS policy column; the unique constraint already provides its index.

-- ---------------------------------------------------------------------------
-- players: PRD 4.3.7
-- ---------------------------------------------------------------------------
create table public.players (
  id                uuid        primary key default gen_random_uuid(),
  club_id           uuid        not null references public.clubs (id) on delete cascade,
  base_name         text        not null check (btrim(base_name) <> ''),
  suffix            text        not null default '' check (suffix ~ '^[A-Z]?$'),
  gender            text        not null check (gender in ('남', '여')),
  experience_months integer     not null default 0 check (experience_months >= 0),
  grade             text        check (grade in ('자강', '준자강', 'A', 'B', 'C', 'D', 'E', '초심')), -- NULL allowed
  registered_on     date        not null default ((now() at time zone 'Asia/Seoul')::date), -- 4.3.1: Asia/Seoul
  deleted_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- 4.3.7: deleted rows are excluded; '' instead of NULL also blocks duplicate names without a suffix.
create unique index players_active_name_uq
  on public.players (club_id, base_name, suffix)
  where deleted_at is null;

-- RLS policy column (the partial unique index does not cover deleted rows).
create index players_club_id_idx on public.players (club_id);

-- ---------------------------------------------------------------------------
-- club_sessions: one current session per club (4.2.2), versioned (4.2.3)
-- ---------------------------------------------------------------------------
create table public.club_sessions (
  club_id    uuid        primary key references public.clubs (id) on delete cascade,
  session_id uuid        not null,
  status     text        not null check (status in ('active', 'closed')),
  state      jsonb       not null check (jsonb_typeof(state) = 'object'),
  version    integer     not null default 0 check (version >= 0),
  updated_at timestamptz not null default now()
);
-- club_id is the PK, so the policy column is already indexed.

-- ---------------------------------------------------------------------------
-- processed_requests: request-ID idempotency (4.2.3)
-- ---------------------------------------------------------------------------
create table public.processed_requests (
  club_id    uuid        not null references public.clubs (id) on delete cascade,
  request_id uuid        not null,
  response   jsonb       not null,
  created_at timestamptz not null default now(),
  constraint processed_requests_club_request_uq unique (club_id, request_id)
);
-- The unique index leads with club_id (policy column). This one serves the
-- 7-day cleanup in commit_session.
create index processed_requests_club_created_idx
  on public.processed_requests (club_id, created_at);

-- ---------------------------------------------------------------------------
-- merge_tickets: single-use, 10-minute merge ticket (4.1.1)
-- Only the raw token's hash is stored; the raw token never reaches the DB.
-- ---------------------------------------------------------------------------
create table public.merge_tickets (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users (id) on delete cascade,
  token_hash text        not null unique check (char_length(token_hash) >= 32),
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index merge_tickets_user_id_idx on public.merge_tickets (user_id);
