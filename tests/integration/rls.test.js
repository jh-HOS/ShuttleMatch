// US-02: RLS·권한 격리 검증 (로컬 임시 Postgres, 외부 DB 미연결).
// 두 인증 사용자 A·B(request.jwt.claim.sub 스텁)로 서로의 클럽 행을 읽기·수정·삭제·삽입할 수 없음을 확인한다.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { skip, localDb, lit } from './pg-local.js';

const { psql, ok, json, create, drop } = localDb('rls');
const TODAY = '2026-12-16';
const A = randomUUID();
const B = randomUUID();
const C = randomUUID(); // 클럽 없는 세 번째 사용자
const asA = { role: 'authenticated', sub: A };
const asB = { role: 'authenticated', sub: B };
const anon = { role: 'anon' };
const DENIED = /permission denied/;
const RLS = /new row violates row-level security policy/;

// 영향 받은 행 수 (CTE로 감싸 0행도 '0'으로 받는다)
const affected = (dml, as) => ok(`with t as (${dml} returning 1) select count(*) from t;`, as);

describe('RLS: 클럽 간 격리 (A ↔ B)', { skip }, () => {
  let clubA;
  let clubB;
  let playerB;
  let snapshotB;
  const snapshot = () => ok(`select json_build_object(
      'club', (select row_to_json(c) from public.clubs c where c.id = '${clubB}'),
      'players', (select json_agg(p order by p.id) from public.players p where p.club_id = '${clubB}'),
      'session', (select row_to_json(s) from public.club_sessions s where s.club_id = '${clubB}'),
      'requests', (select count(*) from public.processed_requests r where r.club_id = '${clubB}'));`);

  before(() => {
    create();
    ok(`insert into auth.users (id) values ('${A}'), ('${B}'), ('${C}');`);
    ok(`insert into public.clubs (owner_id, name) values ('${A}', 'A클럽');`, asA);
    ok(`insert into public.clubs (owner_id, name) values ('${B}', 'B클럽');`, asB);
    clubA = ok(`select id from public.clubs where owner_id = '${A}';`);
    clubB = ok(`select id from public.clubs where owner_id = '${B}';`);

    const ins = (name) => ({ op: 'insert', row: 2, ref: 'new:2', base_name: name, suffix: '', gender: '남', experience_months: 0, grade: 'B', registered_on: TODAY });
    assert.equal(json(`select public.apply_player_ops('${randomUUID()}', ${lit([ins('에이')])});`, asA).ok, true);
    playerB = json(`select public.apply_player_ops('${randomUUID()}', ${lit([ins('비')])});`, asB).refs['new:2'];
    const state = { status: 'active', participants: [{ player_id: playerB, status: 'waiting' }], courts: [] };
    assert.equal(json(`select public.commit_session('${randomUUID()}', 0, '${randomUUID()}', 'active', ${lit(state)}, '{}'::jsonb);`, asB).ok, true);
    snapshotB = snapshot();
  });

  after(() => drop());

  test('A는 자기 클럽 행은 보고, B 클럽 행은 select 0행', () => {
    // 대조군: A 자신의 행은 보인다 (0행 결과가 공허하지 않음을 보장)
    assert.equal(ok('select count(*) from public.clubs;', asA), '1');
    assert.equal(ok('select count(*) from public.players;', asA), '1');
    assert.equal(ok('select count(*) from public.processed_requests;', asA), '1');

    assert.equal(ok(`select count(*) from public.clubs where id = '${clubB}' or owner_id = '${B}';`, asA), '0');
    for (const t of ['players', 'club_sessions', 'processed_requests']) {
      assert.equal(ok(`select count(*) from public.${t} where club_id = '${clubB}';`, asA), '0', t);
    }
    assert.equal(ok(`select count(*) from public.players where id = '${playerB}';`, asA), '0');
  });

  test('A의 B 클럽 행 update는 0행, B 데이터 불변', () => {
    assert.equal(affected(`update public.clubs set name = '탈취' where id = '${clubB}'`, asA), '0');
    assert.equal(affected(`update public.players set grade = 'E' where club_id = '${clubB}'`, asA), '0');
    assert.equal(affected(`update public.players set deleted_at = now() where id = '${playerB}'`, asA), '0');
    assert.equal(affected(`update public.club_sessions set version = 99 where club_id = '${clubB}'`, asA), '0');
    assert.equal(affected(`update public.processed_requests set response = '{}'::jsonb where club_id = '${clubB}'`, asA), '0');
    // 조건 없이 전체 update해도 B 클럽 행은 건드리지 못한다
    assert.equal(affected(`update public.players set grade = 'C'`, asA), '1');
    assert.equal(snapshot(), snapshotB);
  });

  test('A의 B 클럽 행 delete는 0행(processed_requests) 또는 권한 거부(DELETE 미부여 테이블)', () => {
    assert.equal(affected(`delete from public.processed_requests where club_id = '${clubB}'`, asA), '0');
    for (const t of ['clubs', 'players', 'club_sessions']) {
      const r = psql(`delete from public.${t};`, asA);
      assert.notEqual(r.status, 0, t);
      assert.match(r.err, DENIED, t);
    }
    assert.equal(snapshot(), snapshotB);
  });

  test('A는 B의 owner_id로 클럽을, B 클럽에 선수를 insert할 수 없다', () => {
    for (const owner of [B, C]) {
      const r = psql(`insert into public.clubs (owner_id, name) values ('${owner}', '가짜');`, asA);
      assert.notEqual(r.status, 0);
      assert.match(r.err, RLS);
    }
    const p = psql(`insert into public.players (club_id, base_name, gender) values ('${clubB}', '침입자', '여');`, asA);
    assert.notEqual(p.status, 0);
    assert.match(p.err, RLS);
    const pr = psql(`insert into public.processed_requests (club_id, request_id, response) values ('${clubB}', '${randomUUID()}', '{}');`, asA);
    assert.notEqual(pr.status, 0);
    assert.match(pr.err, RLS);
    // 자기 클럽 행을 B 클럽으로 옮기는 update도 WITH CHECK로 거부
    const mv = psql(`update public.players set club_id = '${clubB}';`, asA);
    assert.notEqual(mv.status, 0);
    assert.match(mv.err, RLS);

    assert.equal(ok(`select count(*) from public.clubs where owner_id = '${C}';`), '0');
    assert.equal(ok(`select count(*) from public.players where club_id = '${clubA}';`), '1');
    assert.equal(snapshot(), snapshotB);
  });

  test('merge_tickets 직접 접근은 authenticated·anon 모두 거부', () => {
    ok(`insert into public.merge_tickets (user_id, token_hash, expires_at) values ('${A}', '${'a'.repeat(64)}', now() + interval '10 minutes');`);
    for (const as of [asA, asB, anon]) {
      const sel = psql('select * from public.merge_tickets;', as);
      assert.notEqual(sel.status, 0);
      assert.match(sel.err, DENIED);
    }
    const ins = psql(`insert into public.merge_tickets (user_id, token_hash, expires_at) values ('${A}', '${'b'.repeat(64)}', now());`, asA);
    assert.match(ins.err, DENIED);
    const upd = psql('update public.merge_tickets set used_at = now();', asB);
    assert.match(upd.err, DENIED);
    assert.equal(ok('select count(*) from public.merge_tickets where used_at is null;'), '1');
  });

  test('anon은 어떤 테이블·RPC도 볼 수 없다', () => {
    for (const t of ['clubs', 'players', 'club_sessions', 'processed_requests', 'merge_tickets']) {
      const r = psql(`select count(*) from public.${t};`, anon);
      assert.notEqual(r.status, 0, t);
      assert.match(r.err, DENIED, t);
      assert.equal(r.out, '', t);
    }
    // sub 클레임을 위조해도 anon 역할은 권한이 없다
    assert.match(psql('select count(*) from public.players;', { role: 'anon', sub: A }).err, DENIED);
    for (const call of [
      `public.commit_session('${randomUUID()}', 0, '${randomUUID()}', 'active', '{}'::jsonb, '{}'::jsonb)`,
      `public.apply_player_ops('${randomUUID()}', '[]'::jsonb)`,
      `public.delete_player('${randomUUID()}', '${playerB}')`,
      `public.inspect_merge_ticket('${'a'.repeat(64)}')`,
    ]) {
      assert.match(psql(`select ${call};`, anon).err, DENIED, call);
    }
    assert.equal(snapshot(), snapshotB);
  });
});
