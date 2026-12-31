// supabase/migrations를 로컬 임시 Postgres에 적용해 RPC·RLS를 검증한다. 외부 DB에는 연결하지 않는다.
// 실행: PGHOST(유닉스 소켓 디렉터리 또는 호스트)와 PGUSER(기본 postgres, superuser) 설정 후 `npm run test:int`.
// 매 실행마다 새 데이터베이스를 만들고 끝나면 지운다. Supabase auth는 최소 스텁(roles, auth.users, auth.uid())으로 대신한다.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { planCsvImport } from '../../shared/csv-plan.js';
import { serializeCsv, readCsvRows, decodeCsvBytes, CSV_HEADERS } from '../../shared/csv.js';

const PGHOST = process.env.PGHOST;
const PGUSER = process.env.PGUSER || 'postgres';
const skip = PGHOST ? false : 'PGHOST가 설정되지 않아 건너뜀 (로컬 임시 Postgres 필요 — supabase/README.md 참고)';

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations');
const DB = `mm_it_${process.pid}`;
const TODAY = '2026-12-16';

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

// lc_messages=C: assertions match English server messages (e.g. "permission denied"),
// so pin the language regardless of the cluster's OS locale.
const ENV = { ...process.env, PGHOST, PGUSER, PGCLIENTENCODING: 'UTF8', PGOPTIONS: '-c lc_messages=C' };
const baseArgs = (db) => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db];

function prefix({ role, sub } = {}) {
  let s = '';
  if (role) s += `set role ${role};\n`;
  if (sub) s += `set request.jwt.claim.sub = '${sub}';\n`;
  return s;
}

// 동기 실행. 반환 { status, out, err }
function psql(sql, as = {}, db = DB) {
  const r = spawnSync('psql', [...baseArgs(db), '-f', '-'], { input: prefix(as) + sql, env: ENV, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '').trim(), err: r.stderr || '' };
}
function ok(sql, as) {
  const r = psql(sql, as);
  assert.equal(r.status, 0, r.err);
  return r.out;
}
const json = (sql, as) => JSON.parse(ok(sql, as));
// 비동기 실행 (동시성 테스트)
function psqlAsync(sql, as = {}) {
  return new Promise((resolve) => {
    const p = spawn('psql', [...baseArgs(DB), '-f', '-'], { env: ENV });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (status) => resolve({ status, out: out.trim(), err }));
    p.stdin.end(prefix(as) + sql);
  });
}

const lit = (value) => `$j$${JSON.stringify(value)}$j$::jsonb`;
const A = randomUUID();
const B = randomUUID();
const asA = { role: 'authenticated', sub: A };
const asB = { role: 'authenticated', sub: B };

const applyOps = (ops, req = randomUUID(), as = asA) => json(`select public.apply_player_ops('${req}', ${lit(ops)});`, as);
const roster = (as = asA) => JSON.parse(ok(`
  select coalesce(json_agg(json_build_object(
    'id', id, 'base_name', base_name, 'suffix', suffix, 'gender', gender,
    'experience_months', experience_months, 'grade', grade,
    'registered_on', to_char(registered_on, 'YYYY-MM-DD'), 'deleted_at', deleted_at
  ) order by created_at, base_name, suffix), '[]') from public.players where deleted_at is null;`, as));
const csvRows = (text) => {
  const r = readCsvRows(decodeCsvBytes(Buffer.from(text, 'utf8')));
  assert.equal(r.ok, true);
  return r.rows;
};
const idOf = (players, base, suffix = '') => players.find((p) => p.base_name === base && p.suffix === suffix).id;
const commit = (req, base, state) =>
  `select public.commit_session('${req}', ${base}, '${randomUUID()}', 'active', ${lit(state)}, '{}'::jsonb);`;

describe('supabase migrations on local Postgres', { skip }, () => {
  before(() => {
    const c = spawnSync('psql', ['-X', '-q', '-d', 'postgres', '-c', `create database ${DB}`], { env: ENV, encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    ok(STUB);
    for (const f of ['20261216000001_schema.sql', '20261216000002_rls.sql', '20261216000003_rpc.sql',
      '20261217000004_share_links.sql', '20261231000005_share_links_session.sql']) {
      const r = spawnSync('psql', [...baseArgs(DB), '-f', path.join(MIGRATIONS, f)], { env: ENV, encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
    ok(`insert into auth.users (id) values ('${A}'), ('${B}');`);
    ok(`insert into public.clubs (owner_id, name) values ('${A}', 'A클럽');`, asA);
    ok(`insert into public.clubs (owner_id, name) values ('${B}', 'B클럽');`, asB);
  });

  after(() => {
    spawnSync('psql', ['-X', '-q', '-d', 'postgres', '-c', `drop database if exists ${DB} with (force)`], { env: ENV });
  });

  const upload = [
    CSV_HEADERS.join(','),
    ',김민수,남,2,0,B,2024-03-01',
    ',김민수,여,1,0,B,', // 프로필 다름 → 신규 김민수A
    ',이영희,여,,,,',
    ',John,남,0,5,C,2025-01-01',
  ].join('\r\n');

  test('6-7: CSV 등록 → 다운로드 → 재업로드 시 신규 0·수정 0', () => {
    const first = planCsvImport([], csvRows(upload), TODAY);
    assert.equal(first.counts.created, 4);
    const res = applyOps(first.ops);
    assert.equal(res.ok, true);
    assert.equal(Object.keys(res.refs).length, 4);
    for (const op of first.ops) assert.match(res.refs[op.ref], /^[0-9a-f-]{36}$/);
    assert.deepEqual(res.results.map((r) => r.row), first.ops.map((o) => o.row));

    const players = roster();
    assert.deepEqual(players.map((p) => p.base_name + p.suffix).sort(), ['John', '김민수', '김민수A', '이영희']);
    const again = planCsvImport(players, csvRows(decodeCsvBytes(Buffer.from(serializeCsv(players)))), TODAY);
    assert.equal(again.counts.created, 0);
    assert.equal(again.counts.updated, 0);
    assert.equal(again.counts.unchanged, 4);
    assert.equal(again.ops.length, 0);

    // ID 없는 원본 파일을 다시 올려도 신규·수정 없음 (기존 선수 처리)
    const noId = planCsvImport(players, csvRows(upload), TODAY);
    assert.equal(noId.counts.created, 0);
    assert.equal(noId.counts.updated, 0);
  });

  test('6-12: ID 행 급수 B→A 수정 1건, 같은 요청 ID 재전송은 같은 결과', () => {
    const players = roster();
    const edited = serializeCsv(players).replace(/(,김민수,남,2,0,)B(,)/, '$1A$2');
    const plan = planCsvImport(players, csvRows(decodeCsvBytes(Buffer.from(edited))), TODAY);
    assert.equal(plan.counts.updated, 1);
    assert.equal(plan.counts.created, 0);
    assert.deepEqual(plan.ops, [{ op: 'update', row: plan.ops[0].row, id: idOf(players, '김민수'), changes: { grade: 'A' } }]);

    const req = randomUUID();
    const res1 = applyOps(plan.ops, req);
    const res2 = applyOps(plan.ops, req);
    assert.deepEqual(res2, res1);
    assert.equal(ok(`select grade from public.players where id = '${idOf(players, '김민수')}';`, asA), 'A');
  });

  test('apply_player_ops: 중간 유니크 위반 → 앞선 insert까지 전체 롤백', () => {
    const req = randomUUID();
    const op = { op: 'insert', row: 2, ref: 'new:2', base_name: '홍길동', suffix: '', gender: '남', experience_months: 0, grade: null, registered_on: TODAY };
    const r = psql(`select public.apply_player_ops('${req}', ${lit([op, { ...op, row: 3, ref: 'new:3' }])});`, asA);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /players_active_name_uq/);
    assert.equal(ok(`select count(*) from public.players where base_name = '홍길동';`), '0');
    assert.equal(ok(`select count(*) from public.processed_requests where request_id = '${req}';`), '0');
  });

  test('6-3: 클럽 간 격리·권한', () => {
    assert.equal(ok('select count(*) from public.players;', asB), '0');
    assert.equal(ok(`update public.players set grade = 'E' returning id;`, asB), '');
    assert.match(psql('select * from public.merge_tickets;', asA).err, /permission denied/);
    assert.match(psql(`select public.apply_player_ops('${randomUUID()}', '[]');`, { role: 'anon' }).err, /permission denied/);
    // B가 A 선수 삭제 시도 → 자기 클럽에 없음
    const id = idOf(roster(), 'John');
    assert.deepEqual(json(`select public.delete_player('${randomUUID()}', '${id}');`, asB), { ok: false, code: 'player_not_found' });
  });

  test('commit_session: 첫 모임, 재전송 멱등, 동시 2요청 중 1건만 성공', async () => {
    const players = roster();
    const state = {
      status: 'active',
      participants: [
        { player_id: idOf(players, '이영희'), status: 'waiting' },
        { player_id: idOf(players, 'John'), status: 'playing' },
      ],
      courts: [{ court_number: 1, status: 'enabled', match: {
        team_a: [idOf(players, '김민수'), idOf(players, '김민수', 'A')],
        team_b: [idOf(players, 'John'), randomUUID()],
        selection_order: [],
      } }],
    };
    const req = randomUUID();
    const first = json(commit(req, 0, state), asA);
    assert.deepEqual(first, { ok: true, version: 1 });
    assert.deepEqual(json(commit(req, 0, state), asA), first);

    const [r1, r2] = await Promise.all([
      psqlAsync(`begin; ${commit(randomUUID(), 1, state)} select pg_sleep(0.5); commit;`, asA),
      psqlAsync(`select pg_sleep(0.1); ${commit(randomUUID(), 1, state)}`, asA),
    ]);
    const outs = [r1, r2].map((r) => { assert.equal(r.status, 0, r.err); return JSON.parse(r.out.split('\n').find((l) => l.startsWith('{'))); });
    assert.equal(outs.filter((o) => o.ok === true).length, 1);
    const conflict = outs.find((o) => o.ok === false);
    assert.equal(conflict.code, 'version_conflict');
    assert.equal(conflict.version, 2);
    assert.equal(conflict.state.participants.length, 2);
  });

  test('delete_player: 경기 중·참가 중 거절, 성공 시 version+1, 재전송 멱등, 이후 오래된 요청은 충돌', () => {
    const players = roster();
    const version = () => Number(ok('select version from public.club_sessions;', asA));
    assert.equal(version(), 2);
    assert.deepEqual(json(`select public.delete_player('${randomUUID()}', '${idOf(players, '이영희')}');`, asA), { ok: false, code: 'player_attending' });
    assert.deepEqual(json(`select public.delete_player('${randomUUID()}', '${idOf(players, 'John')}');`, asA), { ok: false, code: 'player_in_match' });
    assert.deepEqual(json(`select public.delete_player('${randomUUID()}', '${idOf(players, '김민수')}');`, asA), { ok: false, code: 'player_in_match' });
    assert.equal(version(), 2);

    const ins = applyOps([{ op: 'insert', row: 2, ref: 'new:2', base_name: '삭제대상', suffix: '', gender: '여', experience_months: 0, grade: null, registered_on: TODAY }]);
    const target = ins.refs['new:2'];
    const req = randomUUID();
    const res = json(`select public.delete_player('${req}', '${target}');`, asA);
    assert.deepEqual(res, { ok: true, id: target, version: 3 });
    assert.deepEqual(json(`select public.delete_player('${req}', '${target}');`, asA), res);
    assert.equal(version(), 3);
    assert.equal(ok(`select deleted_at is not null from public.players where id = '${target}';`, asA), 't');
    // 삭제 전 버전(2)에 기반한 다른 창의 요청은 거절된다
    assert.equal(json(commit(randomUUID(), 2, { status: 'active', participants: [], courts: [] }), asA).code, 'version_conflict');
  });

  test('합치기 티켓: inspect는 owner_id 미노출, consume은 service_role 전용·동시 2건 중 1건만', async () => {
    const hash = randomBytes(32).toString('hex');
    assert.equal(json(`select public.issue_merge_ticket('${hash}');`, asA).ok, true);
    assert.deepEqual(json(`select public.inspect_merge_ticket('${hash}');`, asA), { ok: false, code: 'ticket_same_user' });
    const seen = json(`select public.inspect_merge_ticket('${hash}');`, asB);
    assert.equal(seen.ok, true);
    assert.equal('owner_id' in seen, false);
    assert.equal(seen.owner_club.name, 'A클럽');
    assert.equal(seen.owner_club.player_count, 4);

    assert.match(psql(`select public.consume_merge_ticket('${hash}', '${B}');`, asB).err, /permission denied/);
    // 소유자 본인(A)으로는 소비 불가
    assert.equal(ok(`select public.consume_merge_ticket('${hash}', '${A}');`, { role: 'service_role' }), '');

    const sr = { role: 'service_role' };
    const results = await Promise.all([
      psqlAsync(`begin; select public.consume_merge_ticket('${hash}', '${B}'); select pg_sleep(0.5); commit;`, sr),
      psqlAsync(`select pg_sleep(0.1); select public.consume_merge_ticket('${hash}', '${B}');`, sr),
    ]);
    const owners = results.map((r) => { assert.equal(r.status, 0, r.err); return r.out.split('\n').map((l) => l.trim()).filter(Boolean); });
    assert.deepEqual(owners.flat(), [A]);
    assert.deepEqual(json(`select public.inspect_merge_ticket('${hash}');`, asB), { ok: false, code: 'ticket_invalid' });
  });

  test('공유 링크: 진행 중 모임에서만 생성, 마감·새 모임·중지·24시간 뒤 무효', () => {
    const C = randomUUID();
    const asC = { role: 'authenticated', sub: C };
    const anon = { role: 'anon' };
    ok(`insert into auth.users (id) values ('${C}');`);
    ok(`insert into public.clubs (owner_id, name) values ('${C}', 'C클럽');`, asC);
    const hash = () => randomBytes(32).toString('hex');
    const create = (h) => json(`select public.create_share_link('${h}');`, asC);
    const read = (h) => ok(`select public.read_shared_board('${h}');`, anon);
    let version = 0;
    const save = (sid, status) => {
      const r = json(`select public.commit_session('${randomUUID()}', ${version}, '${sid}', '${status}', ${lit({ n: version })}, '{}'::jsonb);`, asC);
      assert.equal(r.ok, true);
      version = r.version;
    };

    assert.equal(create(hash()).code, 'no_active_session');
    const s1 = randomUUID();
    save(s1, 'active');
    const h1 = hash();
    assert.equal(create(h1).ok, true);
    assert.equal(JSON.parse(read(h1)).club_name, 'C클럽');
    save(s1, 'active');
    assert.equal(JSON.parse(read(h1)).version, version);
    save(s1, 'closed');
    assert.equal(read(h1), '');
    assert.equal(create(hash()).code, 'no_active_session');

    save(randomUUID(), 'active');
    assert.equal(read(h1), ''); // 이전 모임의 링크는 새 모임을 보여 주지 않는다
    const h2 = hash();
    assert.equal(create(h2).ok, true);
    assert.notEqual(read(h2), '');
    ok(`update public.share_links set expires_at = now() where token_hash = '${h2}';`);
    assert.equal(read(h2), '');
    const h3 = hash();
    create(h3);
    assert.equal(ok('select public.revoke_share_links();', asC), '1');
    assert.equal(read(h3), '');
    assert.notEqual(psql('select * from public.share_links;', anon).status, 0);
  });

  test('R-6: auth 사용자 삭제 시 모든 테이블 cascade 0행', () => {
    ok(`select public.issue_merge_ticket('${randomBytes(32).toString('hex')}');`, asA);
    const clubId = ok(`select id from public.clubs where owner_id = '${A}';`);
    ok(`delete from auth.users where id = '${A}';`);
    const count = ok(`select (select count(*) from public.clubs where owner_id = '${A}')
      + (select count(*) from public.players where club_id = '${clubId}')
      + (select count(*) from public.club_sessions where club_id = '${clubId}')
      + (select count(*) from public.processed_requests where club_id = '${clubId}')
      + (select count(*) from public.merge_tickets where user_id = '${A}');`);
    assert.equal(count, '0');
    assert.equal(ok(`select count(*) from public.clubs where owner_id = '${B}';`), '1');
  });
});
