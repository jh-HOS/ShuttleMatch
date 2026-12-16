// 통합 테스트 공용 헬퍼: 로컬 임시 Postgres에 새 DB를 만들고 supabase/migrations를 적용한다.
// 외부 DB에는 연결하지 않는다. auth는 최소 스텁(roles, auth.users, auth.uid())으로 대신한다.
// 사용법은 sql-local.test.js와 같다: PGHOST(+ 필요 시 PGPORT, PGUSER) 설정 후 `npm run test:int`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PGHOST = process.env.PGHOST;
const PGUSER = process.env.PGUSER || 'postgres';

export const skip = PGHOST ? false : 'PGHOST가 설정되지 않아 건너뜀 (로컬 임시 Postgres 필요 — supabase/README.md 참고)';

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations');
const FILES = ['20261216000001_schema.sql', '20261216000002_rls.sql', '20261216000003_rpc.sql'];

const STUB = `
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
`;

// lc_messages=C: 영어 서버 메시지("permission denied" 등)로 고정.
const ENV = { ...process.env, PGHOST, PGUSER, PGCLIENTENCODING: 'UTF8', PGOPTIONS: '-c lc_messages=C' };
const baseArgs = (db) => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db];

function prefix({ role, sub } = {}) {
  let s = '';
  if (role) s += `set role ${role};\n`;
  if (sub) s += `set request.jwt.claim.sub = '${sub}';\n`;
  return s;
}

export const lit = (value) => `$j$${JSON.stringify(value)}$j$::jsonb`;

// 새 DB 하나에 대한 실행기. create()로 마이그레이션을 적용하고 drop()으로 지운다.
export function localDb(tag) {
  const db = `mm_it_${tag}_${process.pid}`;
  const psql = (sql, as = {}) => {
    const r = spawnSync('psql', [...baseArgs(db), '-f', '-'], { input: prefix(as) + sql, env: ENV, encoding: 'utf8' });
    return { status: r.status, out: (r.stdout || '').trim(), err: r.stderr || '' };
  };
  const ok = (sql, as) => {
    const r = psql(sql, as);
    assert.equal(r.status, 0, r.err);
    return r.out;
  };
  return {
    psql,
    ok,
    json: (sql, as) => JSON.parse(ok(sql, as)),
    create() {
      const c = spawnSync('psql', ['-X', '-q', '-d', 'postgres', '-c', `create database ${db}`], { env: ENV, encoding: 'utf8' });
      assert.equal(c.status, 0, c.stderr);
      ok(STUB);
      for (const f of FILES) {
        const r = spawnSync('psql', [...baseArgs(db), '-f', path.join(MIGRATIONS, f)], { env: ENV, encoding: 'utf8' });
        assert.equal(r.status, 0, `${f}: ${r.stderr}`);
      }
    },
    drop() {
      spawnSync('psql', ['-X', '-q', '-d', 'postgres', '-c', `drop database if exists ${db} with (force)`], { env: ENV });
    },
  };
}
