// supabase/rollback/down.sql 검증 (로컬 임시 Postgres, 외부 DB 미연결).
// 마이그레이션 적용 → down.sql → public 테이블·private 스키마가 남지 않음 → 마이그레이션 재적용 성공.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { skip, localDb } from './pg-local.js';

const { ok, create, drop } = localDb('rollback');
const SUPABASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase');
const FILES = ['20261216000001_schema.sql', '20261216000002_rls.sql', '20261216000003_rpc.sql'];
const downSql = readFileSync(path.join(SUPABASE, 'rollback', 'down.sql'), 'utf8');

const publicTables = () => ok(`select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'public';`);
const publicFunctions = () =>
  ok(`select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public';`);
const privateSchema = () => ok(`select count(*) from pg_namespace where nspname = 'private';`);

describe('down.sql 롤백', { skip }, () => {
  before(() => create());
  after(() => drop());

  test('적용 직후에는 테이블과 private 스키마가 존재한다', () => {
    assert.equal(publicTables(), 'club_sessions,clubs,merge_tickets,players,processed_requests');
    assert.equal(privateSchema(), '1');
  });

  test('down.sql 실행 후 public 테이블·함수와 private 스키마가 남지 않는다', () => {
    ok(downSql);
    assert.equal(publicTables(), '');
    assert.equal(publicFunctions(), '');
    assert.equal(privateSchema(), '0');
  });

  test('롤백 후 마이그레이션을 다시 적용할 수 있다', () => {
    for (const f of FILES) ok(readFileSync(path.join(SUPABASE, 'migrations', f), 'utf8'));
    assert.equal(publicTables(), 'club_sessions,clubs,merge_tickets,players,processed_requests');
    assert.equal(privateSchema(), '1');
  });
});
