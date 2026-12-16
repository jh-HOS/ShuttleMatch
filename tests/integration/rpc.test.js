// US-02: RPC 계약 검증 (로컬 임시 Postgres, 외부 DB 미연결).
// commit_session 멱등·버전 충돌, apply_player_ops 원자성, delete_player 거절 코드.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { skip, localDb, lit } from './pg-local.js';

const { psql, ok, json, create, drop } = localDb('rpc');
const TODAY = '2026-12-16';
const A = randomUUID();
const B = randomUUID();
const asA = { role: 'authenticated', sub: A };
const asB = { role: 'authenticated', sub: B };

const insertOp = (row, base_name) => ({ op: 'insert', row, ref: `new:${row}`, base_name, suffix: '', gender: '여', experience_months: 3, grade: 'C', registered_on: TODAY });
const applyOps = (ops, as, req = randomUUID()) => json(`select public.apply_player_ops('${req}', ${lit(ops)});`, as);
const commit = (req, base, state, response = {}, as = asA) =>
  json(`select public.commit_session('${req}', ${base}, '${randomUUID()}', 'active', ${lit(state)}, ${lit(response)});`, as);
const delPlayer = (id, as = asA, req = randomUUID()) => json(`select public.delete_player('${req}', '${id}');`, as);
const version = () => Number(ok('select version from public.club_sessions;', asA));
const storedCount = (req) => ok(`select count(*) from public.processed_requests where request_id = '${req}';`);

describe('RPC 계약', { skip }, () => {
  let alice;
  let bob;
  let carol;
  let foreign; // B 클럽 선수

  before(() => {
    create();
    ok(`insert into auth.users (id) values ('${A}'), ('${B}');`);
    ok(`insert into public.clubs (owner_id, name) values ('${A}', 'A클럽');`, asA);
    ok(`insert into public.clubs (owner_id, name) values ('${B}', 'B클럽');`, asB);
    const a = applyOps([insertOp(2, '앨리스'), insertOp(3, '밥'), insertOp(4, '캐럴')], asA);
    ({ 'new:2': alice, 'new:3': bob, 'new:4': carol } = a.refs);
    foreign = applyOps([insertOp(2, '외부인')], asB).refs['new:2'];
  });

  after(() => drop());

  test('commit_session: 같은 request_id 재전송은 저장된 첫 응답을 그대로 반환', () => {
    const req = randomUUID();
    const state1 = { status: 'active', participants: [{ player_id: alice, status: 'waiting' }], courts: [] };
    const first = commit(req, 0, state1, { note: 'first' });
    assert.deepEqual(first, { note: 'first', ok: true, version: 1 });

    // 재전송은 다른 상태·응답을 보내도 첫 결과를 돌려주고 아무것도 다시 쓰지 않는다
    const state2 = { status: 'active', participants: [], courts: [] };
    const again = commit(req, 0, state2, { note: 'second' });
    assert.deepEqual(again, first);
    assert.deepEqual(commit(req, 7, state2), first);
    assert.equal(version(), 1);
    assert.equal(ok(`select state->'participants'->0->>'player_id' from public.club_sessions;`, asA), alice);
    assert.equal(storedCount(req), '1');
  });

  test('commit_session: 오래된 base_version은 version_conflict와 현재 상태를 반환, 기록되지 않음', () => {
    const current = json('select state from public.club_sessions;', asA);
    for (const base of [0, 5]) {
      const req = randomUUID();
      const res = commit(req, base, { status: 'active', participants: [], courts: [] });
      assert.deepEqual(res, { ok: false, code: 'version_conflict', version: 1, state: current });
      assert.equal(storedCount(req), '0');
    }
    assert.equal(version(), 1);

    // 최신 버전 기반 요청은 성공한다 (충돌은 버전 불일치 때문임을 확인)
    const ok2 = commit(randomUUID(), 1, current);
    assert.deepEqual(ok2, { ok: true, version: 2 });
  });

  test('apply_player_ops: 중간에 다른 클럽 선수 id → 앞선 insert까지 전체 롤백', () => {
    const before = ok(`select json_agg(p order by p.id) from public.players p;`);
    for (const target of [foreign, randomUUID()]) {
      const req = randomUUID();
      const ops = [
        insertOp(2, '롤백대상'),
        { op: 'update', row: 3, id: bob, changes: { grade: 'A' } },
        { op: 'update', row: 4, id: target, changes: { grade: 'E' } },
      ];
      const r = psql(`select public.apply_player_ops('${req}', ${lit(ops)});`, asA);
      assert.notEqual(r.status, 0);
      assert.match(r.err, /player_not_found at index 2/);
      assert.equal(ok(`select count(*) from public.players where base_name = '롤백대상';`), '0');
      assert.equal(ok(`select grade from public.players where id = '${bob}';`), 'C');
      assert.equal(storedCount(req), '0');
    }
    assert.equal(ok(`select grade from public.players where id = '${foreign}';`), 'C');
    assert.equal(ok(`select json_agg(p order by p.id) from public.players p;`), before);

    // 같은 배치에서 위반 op만 빼면 성공한다 (롤백 원인이 그 op임을 확인)
    const good = applyOps([insertOp(2, '롤백대상'), { op: 'update', row: 3, id: bob, changes: { grade: 'A' } }], asA);
    assert.equal(good.ok, true);
    assert.equal(ok(`select grade from public.players where id = '${bob}';`), 'A');
  });

  test('delete_player: 대기 중 참가자는 player_attending, 다른 클럽 선수는 player_not_found', () => {
    const v = version();
    const req = randomUUID();
    assert.deepEqual(delPlayer(alice, asA, req), { ok: false, code: 'player_attending' });
    // 거절 결과도 저장되어 재전송 시 그대로 반환된다
    assert.deepEqual(delPlayer(alice, asA, req), { ok: false, code: 'player_attending' });
    assert.equal(ok(`select deleted_at is null from public.players where id = '${alice}';`), 't');

    assert.deepEqual(delPlayer(foreign), { ok: false, code: 'player_not_found' });
    assert.equal(ok(`select deleted_at is null from public.players where id = '${foreign}';`), 't');
    assert.deepEqual(delPlayer(randomUUID()), { ok: false, code: 'player_not_found' });
    assert.equal(version(), v);

    // 대조군: 세션에 없는 선수는 삭제되고 버전이 오른다
    assert.deepEqual(delPlayer(carol), { ok: true, id: carol, version: v + 1 });
    assert.equal(ok(`select deleted_at is not null from public.players where id = '${carol}';`), 't');
    // 이미 삭제된 선수는 player_not_found
    assert.deepEqual(delPlayer(carol), { ok: false, code: 'player_not_found' });
  });
});
