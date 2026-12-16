import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createImportPlayersHandler, createDeletePlayerHandler, createExportPlayersHandler, createListPlayersHandler,
  createCreatePlayerHandler, createUpdatePlayerHandler,
  normalizeImportRows, MAX_IMPORT_ROWS,
} from '../../server/handlers/players.js';
import { route, register } from '../../server/router.js';
import { CSV_HEADERS, readCsvRows } from '../../shared/csv.js';
import { PLAYER_MESSAGES, playerMessage, PLAYER_GENERIC_MESSAGE } from '../../shared/messages.js';
import { stubClient, authed } from '../fixtures/supabase-stub.js';

const REQ = '11111111-1111-4111-8111-111111111111';
const P1 = '22222222-2222-4222-8222-222222222222';
const NEW_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-16T03:00:00Z');

const kim = {
  id: P1, base_name: '김민수', suffix: '', gender: '남', experience_months: 30, grade: 'B',
  registered_on: '2026-01-02', deleted_at: null,
};

const row = (n, fields) => ({ row: n, id: '', name: '', gender: '', years: '', months: '', grade: '', registered_on: '', ...fields });

function importHandler(client) {
  return createImportPlayersHandler({ userClient: () => client, now: () => NOW });
}

// --- import ---

test('import: planCsvImport ops go to ONE apply_player_ops call in row order, insert + update shapes', async () => {
  const client = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [{ index: 0, row: 2, op: 'update', id: P1 }, { index: 1, row: 3, op: 'insert', id: NEW_ID, ref: 'new:3' }], refs: { 'new:3': NEW_ID } } } },
  });
  const res = await importHandler(client)(authed('/api/players/import', {
    request_id: REQ,
    rows: [
      row(2, { id: P1, name: '김민수', gender: '남', grade: 'A' }),
      row(3, { name: '이영희', gender: '여', years: '1', months: '6', grade: 'C', registered_on: '2026-03-04' }),
    ],
  }));
  assert.equal(res.status, 200);
  const rpcCalls = client.calls.filter((c) => c[0] === 'rpc');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0][1], 'apply_player_ops');
  assert.equal(rpcCalls[0][2].p_request_id, REQ);
  assert.deepEqual(rpcCalls[0][2].p_ops, [
    { op: 'update', row: 2, id: P1, changes: { grade: 'A' } },
    {
      op: 'insert', row: 3, ref: 'new:3', base_name: '이영희', suffix: '', gender: '여',
      experience_months: 18, grade: 'C', registered_on: '2026-03-04',
    },
  ]);

  const body = await res.json();
  // RPC result unchanged at the top level.
  assert.equal(body.ok, true);
  assert.deepEqual(body.refs, { 'new:3': NEW_ID });
  assert.equal(body.results.length, 2);
  // Per-row summary with refs resolved to real ids.
  assert.deepEqual(body.summary.counts, { created: 1, updated: 1, unchanged: 0, existing: 0, error: 0 });
  assert.equal(body.summary.results[0].outcome, 'updated');
  assert.equal(body.summary.results[1].playerId, NEW_ID);
  assert.equal(body.summary.results[1].displayName, '이영희');
});

test('import: roster read is RLS-scoped (user client) and active players only', async () => {
  let seenJwt;
  const client = stubClient({ tables: { players: [{ data: [] }] }, rpc: { apply_player_ops: { data: { ok: true, results: [], refs: {} } } } });
  const handler = createImportPlayersHandler({ userClient: (jwt) => { seenJwt = jwt; return client; }, now: () => NOW });
  await handler(authed('/api/players/import', { request_id: REQ, rows: [] }));
  assert.equal(seenJwt, 'jwt-b');
  const ops = client.calls.find((c) => c[0] === 'from')[2];
  assert.equal(ops.find((op) => op[0] === 'or'), undefined);
  assert.deepEqual(ops.find((op) => op[0] === 'is'), ['is', 'deleted_at', null]);
});

test('import: row errors stay in the summary and produce no ops', async () => {
  const client = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [], refs: {} } } },
  });
  const res = await importHandler(client)(authed('/api/players/import', {
    request_id: REQ, rows: [row(2, { name: '박', gender: '?' })],
  }));
  const body = await res.json();
  assert.deepEqual(client.calls.find((c) => c[0] === 'rpc')[2].p_ops, []);
  assert.equal(body.summary.counts.error, 1);
  assert.equal(body.summary.results[0].errors[0].field, '성별');
});

test('import: rejects bad request_id and bad rows before any DB call', async () => {
  const handler = createImportPlayersHandler({ userClient: () => assert.fail('must not reach DB') });
  for (const [payload, code] of [
    [{ request_id: 'nope', rows: [] }, 'invalid_request_id'],
    [{ rows: [] }, 'invalid_request_id'],
    [{ request_id: REQ, rows: 'x' }, 'invalid_rows'],
    [{ request_id: REQ, rows: [{ row: 0, name: 'a' }] }, 'invalid_rows'],
    [{ request_id: REQ, rows: [{ row: 2, name: 5 }] }, 'invalid_rows'],
  ]) {
    const res = await handler(authed('/api/players/import', payload));
    assert.equal(res.status, 400, JSON.stringify(payload));
    const body = await res.json();
    assert.equal(body.code, code);
    assert.equal(body.message, PLAYER_MESSAGES[code]);
  }
  const big = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => row(i + 2, {}));
  assert.equal((await handler(authed('/api/players/import', { request_id: REQ, rows: big }))).status, 413);
});

test('import: missing token -> 401; unique violation -> 409 import_conflict; club_not_found -> 404', async () => {
  const noDb = createImportPlayersHandler({ userClient: () => assert.fail('no client') });
  assert.equal((await noDb(new Request('http://localhost/api/players/import', { method: 'POST', body: '{}' }))).status, 401);

  const conflict = stubClient({
    tables: { players: [{ data: [] }] },
    rpc: { apply_player_ops: { error: { code: '23505', message: 'duplicate key' }, status: 409 } },
  });
  const res = await importHandler(conflict)(authed('/api/players/import', { request_id: REQ, rows: [row(2, { name: '가', gender: '남' })] }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'import_conflict');

  const noClub = stubClient({
    tables: { players: [{ data: [] }] },
    rpc: { apply_player_ops: { data: { ok: false, code: 'club_not_found' } } },
  });
  const res2 = await importHandler(noClub)(authed('/api/players/import', { request_id: REQ, rows: [] }));
  assert.equal(res2.status, 404);
});

test('normalizeImportRows: readCsvRows output passes; missing fields become empty strings', () => {
  const text = `${CSV_HEADERS.join(',')}\r\n,김민수,남,2,6,B,2026-01-02\r\n`;
  const parsed = readCsvRows(text);
  assert.deepEqual(normalizeImportRows(parsed.rows), parsed.rows);
  assert.deepEqual(normalizeImportRows([{ row: 4, name: '가' }]), [row(4, { name: '가' })]);
  assert.equal(normalizeImportRows(null), null);
  assert.equal(normalizeImportRows([[]]), null);
});

// --- delete ---

const deleteReq = (id, body = { request_id: REQ }) => authed(`/api/players/${id}`, body, 'DELETE');

test('delete: calls delete_player with request id and player id; success returned unchanged', async () => {
  const client = stubClient({ rpc: { delete_player: { data: { ok: true, id: P1, version: 4 } } } });
  const res = await createDeletePlayerHandler({ userClient: () => client })(deleteReq(P1), { id: P1 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, id: P1, version: 4 });
  assert.deepEqual(client.calls, [['rpc', 'delete_player', { p_request_id: REQ, p_player_id: P1 }]]);
});

test('delete: rejection codes map to the PRD 4.3.2 Korean messages', async () => {
  const cases = [
    ['player_in_match', 409, '교체 또는 경기 종료 후 삭제하세요'],
    ['player_attending', 409, '귀가 처리 후 삭제하세요'],
    ['player_not_found', 404, PLAYER_MESSAGES.player_not_found],
  ];
  for (const [code, status, message] of cases) {
    const client = stubClient({ rpc: { delete_player: { data: { ok: false, code } } } });
    const res = await createDeletePlayerHandler({ userClient: () => client })(deleteReq(P1), { id: P1 });
    assert.equal(res.status, status, code);
    assert.deepEqual(await res.json(), { ok: false, code, message });
  }
});

test('delete: invalid player id / request id -> 400 without DB; no token -> 401', async () => {
  const handler = createDeletePlayerHandler({ userClient: () => assert.fail('must not reach DB') });
  assert.equal((await (await handler(deleteReq('abc'), { id: 'abc' })).json()).code, 'invalid_player_id');
  assert.equal((await (await handler(deleteReq(P1, { request_id: 'x' }), { id: P1 })).json()).code, 'invalid_request_id');
  assert.equal((await handler(new Request(`http://localhost/api/players/${P1}`, { method: 'DELETE' }), { id: P1 })).status, 401);
});

test('messages: unknown codes fall back to the generic message', () => {
  assert.equal(playerMessage('nope'), PLAYER_GENERIC_MESSAGE);
  assert.equal(playerMessage(undefined), PLAYER_GENERIC_MESSAGE);
  assert.equal(playerMessage('toString'), PLAYER_GENERIC_MESSAGE);
});

// --- export / list ---

test('export: BOM + CRLF, CSV_HEADERS, only active rows, formula guard', async () => {
  const formula = { ...kim, id: 'p2', base_name: '=HYPERLINK("x")', suffix: '' };
  const plus = { ...kim, id: 'p3', base_name: '+A', suffix: '' };
  const deleted = { ...kim, id: 'p4', base_name: '삭제됨', deleted_at: '2026-12-01T00:00:00Z' };
  const client = stubClient({ tables: { players: [{ data: [kim, formula, plus, deleted] }] } });
  const res = await createExportPlayersHandler({ userClient: () => client })(authed('/api/players/export', undefined, 'GET'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /^text\/csv; charset=utf-8$/);
  assert.match(res.headers.get('Content-Disposition'), /attachment/);

  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF]);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes).slice(1);
  assert.ok(text.endsWith('\r\n'));
  const lines = text.split('\r\n').slice(0, -1);
  assert.ok(!/(^|[^\r])\n/.test(text), 'no bare LF');
  assert.equal(lines[0], CSV_HEADERS.join(','));
  assert.equal(lines.length, 4, 'header + 3 active players');
  assert.equal(lines[1], `${P1},김민수,남,2,6,B,2026-01-02`);
  assert.equal(lines[2], `p2,"'=HYPERLINK(""x"")",남,2,6,B,2026-01-02`);
  assert.equal(lines[3], `p3,'+A,남,2,6,B,2026-01-02`);
  assert.ok(!text.includes('삭제됨'));

  // Query asks the DB for active rows only, through the user client.
  const ops = client.calls[0][2];
  assert.deepEqual(ops.find((op) => op[0] === 'is'), ['is', 'deleted_at', null]);
});

test('export round trip: download -> readCsvRows -> import plan has no changes', async () => {
  const client = stubClient({ tables: { players: [{ data: [kim] }] } });
  const res = await createExportPlayersHandler({ userClient: () => client })(authed('/api/players/export', undefined, 'GET'));
  const parsed = readCsvRows(await res.text());
  const importClient = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [], refs: {} } } },
  });
  const body = await (await importHandler(importClient)(authed('/api/players/import', { request_id: REQ, rows: parsed.rows }))).json();
  assert.deepEqual(body.summary.counts, { created: 0, updated: 0, unchanged: 1, existing: 0, error: 0 });
});

test('list: active players via user client', async () => {
  const client = stubClient({ tables: { players: [{ data: [kim] }] } });
  const res = await createListPlayersHandler({ userClient: () => client })(authed('/api/players', undefined, 'GET'));
  assert.deepEqual(await res.json(), { ok: true, players: [kim] });
});

// --- direct create / update (4.3.6) ---

const DIRECT = { name: '', gender: '', years: '', months: '', grade: '', registered_on: '' };
const createHandler = (client) => createCreatePlayerHandler({ userClient: () => client, now: () => NOW });
const updateHandler = (client) => createUpdatePlayerHandler({ userClient: () => client, now: () => NOW });

test('create: one apply_player_ops insert; new id from refs; displayName returned', async () => {
  const client = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [], refs: { 'new:1': NEW_ID } } } },
  });
  const res = await createHandler(client)(authed('/api/players', { ...DIRECT, request_id: REQ, name: '이영희', gender: '여' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true, id: NEW_ID, displayName: '이영희', autoAssigned: false, sameProfile: [] });
  const rpc = client.calls.filter((c) => c[0] === 'rpc');
  assert.equal(rpc.length, 1);
  assert.deepEqual(rpc[0][2], {
    p_request_id: REQ,
    p_ops: [{
      op: 'insert', row: 1, ref: 'new:1', base_name: '이영희', suffix: '', gender: '여',
      experience_months: 0, grade: null, registered_on: '2026-12-16',
    }],
  });
});

test('create: same profile -> 409 same_profile_exists with candidates; no write', async () => {
  const client = stubClient({ tables: { players: [{ data: [kim] }] } });
  const res = await createHandler(client)(authed('/api/players', {
    ...DIRECT, request_id: REQ, name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  }));
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'same_profile_exists');
  assert.equal(body.message, PLAYER_MESSAGES.same_profile_exists);
  assert.deepEqual(body.candidates, [{ id: P1, base_name: '김민수', suffix: '', gender: '남', grade: 'B' }]);
  assert.equal(client.calls.some((c) => c[0] === 'rpc'), false);
});

test('create: force_new -> inserted as 김민수A, sameProfile notice returned', async () => {
  const client = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [], refs: { 'new:1': NEW_ID } } } },
  });
  const res = await createHandler(client)(authed('/api/players', {
    ...DIRECT, request_id: REQ, force_new: true, name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.displayName, '김민수A');
  assert.equal(body.autoAssigned, true);
  assert.equal(body.sameProfile[0].id, P1);
  assert.equal(client.calls.find((c) => c[0] === 'rpc')[2].p_ops[0].suffix, 'A');
});

test('create: bad request id / non-string field rejected before any DB call; bad value rejected by the plan', async () => {
  const noDb = createCreatePlayerHandler({ userClient: () => assert.fail('must not reach DB') });
  assert.equal((await noDb(authed('/api/players', { ...DIRECT, request_id: 'x', name: '가', gender: '남' }))).status, 400);
  assert.equal((await noDb(authed('/api/players', { request_id: REQ, name: 5, gender: '남' }))).status, 400);
  assert.equal((await noDb(new Request('http://localhost/api/players', { method: 'POST', body: '{}' }))).status, 401);

  // Field validation runs in the plan, after the roster read (the duplicate check needs the roster).
  const client = stubClient({ tables: { players: [{ data: [] }] } });
  const bad = await createHandler(client)(authed('/api/players', { ...DIRECT, request_id: REQ, name: '가', gender: '?' }));
  assert.equal(bad.status, 400);
  const body = await bad.json();
  assert.equal(body.code, 'invalid_player');
  assert.equal(body.errors[0].field, '성별');
  assert.equal(client.calls.some((c) => c[0] === 'rpc'), false);
});

test('create: unique violation on the display name -> 409 name_taken', async () => {
  const client = stubClient({
    tables: { players: [{ data: [] }] },
    rpc: { apply_player_ops: { error: { code: '23505', message: 'dup' }, status: 409 } },
  });
  const res = await createHandler(client)(authed('/api/players', { ...DIRECT, request_id: REQ, name: '가', gender: '남' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'name_taken');
});

test('update: PATCH -> one update op on the id; success body', async () => {
  const client = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { data: { ok: true, results: [], refs: {} } } },
  });
  const res = await updateHandler(client)(authed(`/api/players/${P1}`, {
    ...DIRECT, request_id: REQ, name: '김민수', gender: '남', years: '2', months: '6', grade: '', registered_on: '2026-01-02',
  }, 'PATCH'), { id: P1 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, id: P1, unchanged: false, displayName: '김민수' });
  assert.deepEqual(client.calls.find((c) => c[0] === 'rpc')[2], {
    p_request_id: REQ,
    p_ops: [{ op: 'update', row: 1, id: P1, changes: { grade: null } }],
  });
});

test('update: no change -> unchanged, no write', async () => {
  const client = stubClient({ tables: { players: [{ data: [kim] }] } });
  const res = await updateHandler(client)(authed(`/api/players/${P1}`, {
    ...DIRECT, request_id: REQ, name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  }, 'PATCH'), { id: P1 });
  assert.equal((await res.json()).unchanged, true);
  assert.equal(client.calls.some((c) => c[0] === 'rpc'), false);
});

test('update: unknown player -> 404 player_not_found; bad id -> 400; RPC P0002 -> 404', async () => {
  const client = stubClient({ tables: { players: [{ data: [] }] } });
  const res = await updateHandler(client)(authed(`/api/players/${P1}`, { ...DIRECT, request_id: REQ, name: '가', gender: '남' }, 'PATCH'), { id: P1 });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'player_not_found');

  const bad = createUpdatePlayerHandler({ userClient: () => assert.fail('must not reach DB') });
  assert.equal((await (await bad(authed('/api/players/x', {}, 'PATCH'), { id: 'x' })).json()).code, 'invalid_player_id');

  const raced = stubClient({
    tables: { players: [{ data: [kim] }] },
    rpc: { apply_player_ops: { error: { code: 'P0002', message: 'player_not_found' }, status: 404 } },
  });
  const res2 = await updateHandler(raced)(authed(`/api/players/${P1}`, {
    ...DIRECT, request_id: REQ, name: '김민수', gender: '여', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  }, 'PATCH'), { id: P1 });
  assert.equal(res2.status, 404);
  assert.equal((await res2.json()).code, 'player_not_found');
});

test('update: name taken by another active player -> 409 name_taken', async () => {
  const other = { ...kim, id: NEW_ID, base_name: '이영희', grade: null };
  const client = stubClient({ tables: { players: [{ data: [kim, other] }] } });
  const res = await updateHandler(client)(authed(`/api/players/${P1}`, {
    ...DIRECT, request_id: REQ, name: '이영희', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  }, 'PATCH'), { id: P1 });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'name_taken');
  assert.equal(client.calls.some((c) => c[0] === 'rpc'), false);
});

// --- router ---

test('router: /api/players routes registered; param route matches one segment', async () => {
  const cases = [
    ['/api/players', 'PUT', 'GET, POST'],
    ['/api/players/import', 'GET', 'POST'],
    ['/api/players/export', 'POST', 'GET'],
    [`/api/players/${P1}`, 'GET', 'PATCH, DELETE'],
  ];
  for (const [path, wrong, allow] of cases) {
    const res = await route(new Request(`http://localhost${path}`, { method: wrong }));
    assert.equal(res.status, 405, path);
    assert.equal(res.headers.get('Allow'), allow, path);
  }
  assert.equal((await route(new Request(`http://localhost/api/players/${P1}/x`, { method: 'DELETE' }))).status, 404);
  assert.equal((await route(new Request(`http://localhost/api/players/${P1}`, { method: 'DELETE' }))).status, 401);
});

test('router: params are passed to the handler and decoded; exact routes win over patterns', async () => {
  let seen;
  register('GET', '/api/test-param/:name', (_req, params) => { seen = params; return Response.json({ ok: true }); });
  register('GET', '/api/test-param/fixed', () => Response.json({ fixed: true }));
  const res = await route(new Request('http://localhost/api/test-param/%EA%B0%80'));
  assert.equal(res.status, 200);
  assert.deepEqual(seen, { name: '가' });
  assert.deepEqual(await (await route(new Request('http://localhost/api/test-param/fixed'))).json(), { fixed: true });
  assert.equal((await route(new Request('http://localhost/api/test-param/'))).status, 404);
  assert.equal((await route(new Request('http://localhost/api/test-param/%E0%A4%A'))).status, 404);
});
