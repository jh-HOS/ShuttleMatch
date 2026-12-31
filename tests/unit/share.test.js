import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShareHandler, readShareHandler, revokeShareHandler } from '../../server/handlers/share.js';
import { hashToken } from '../../server/handlers/merge.js';
import { route } from '../../server/router.js';

const rpcClient = (result, calls = []) => () => ({
  rpc: async (name, args) => { calls.push([name, args]); return result; },
});
const authed = (method) => new Request('http://localhost/api/share', { method, headers: { Authorization: 'Bearer jwt' } });
const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';

test('POST /api/share stores only the token hash and returns the raw token once', async () => {
  const calls = [];
  const handler = createShareHandler({
    userClient: rpcClient({ data: { ok: true, expires_at: '2026-12-17T13:00:00Z' }, status: 200 }, calls),
    newToken: () => TOKEN,
  });
  const res = await handler(authed('POST'));
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true, token: TOKEN, expires_at: '2026-12-17T13:00:00Z' });
  assert.deepEqual(calls, [['create_share_link', { p_token_hash: hashToken(TOKEN) }]]);
});

test('POST /api/share without a club -> 404', async () => {
  const handler = createShareHandler({ userClient: rpcClient({ data: { ok: false, code: 'club_not_found' }, status: 200 }) });
  assert.equal((await handler(authed('POST'))).status, 404);
});

test('POST /api/share without an active session -> 409 no_active_session', async () => {
  const handler = createShareHandler({ userClient: rpcClient({ data: { ok: false, code: 'no_active_session' }, status: 200 }) });
  const res = await handler(authed('POST'));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'no_active_session');
});

test('share create/revoke require login', async () => {
  for (const method of ['POST', 'DELETE']) {
    const res = await route(new Request('http://localhost/api/share', { method }));
    assert.equal(res.status, 401, method);
  }
});

test('DELETE /api/share reports revoked count', async () => {
  const handler = revokeShareHandler({ userClient: rpcClient({ data: 2, status: 200 }) });
  assert.deepEqual(await (await handler(authed('DELETE'))).json(), { ok: true, revoked: 2 });
});

test('GET /api/share/:token returns the board, 404 when expired or malformed', async () => {
  const board = { club_name: '클럽', expires_at: 'x', state: { courts: [] }, version: 3 };
  const calls = [];
  const ok = readShareHandler({ anonClient: rpcClient({ data: board }, calls) });
  const res = await ok(new Request('http://localhost'), { token: TOKEN });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, ...board });
  assert.deepEqual(calls, [['read_shared_board', { p_token_hash: hashToken(TOKEN) }]]);

  const gone = readShareHandler({ anonClient: rpcClient({ data: null }) });
  assert.equal((await gone(new Request('http://localhost'), { token: TOKEN })).status, 404);
  const bad = readShareHandler({ anonClient: () => assert.fail('no db call for a malformed token') });
  assert.equal((await bad(new Request('http://localhost'), { token: 'x/../y' })).status, 404);
});
