import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionCommandHandler } from '../../server/handlers/session.js';
import { applyCommand } from '../../shared/session-commands.js';
import { route } from '../../server/router.js';
import { stubClient, authed } from '../fixtures/supabase-stub.js';

const PATH = '/api/session/command';
const SID = '11111111-1111-4111-8111-111111111111';
const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const roster = Array.from({ length: 12 }, (_, i) => ({
  player_id: `P${String(i + 1).padStart(2, '0')}`, name: `선수${i + 1}`,
  experience_months: i * 11, gender: i % 2 ? 'female' : 'male', is_active: true, status: 'waiting',
}));
const active = applyCommand(null, {
  action: 'start_session', session_id: SID, attendance: roster, court_count: 2, mode: 'balanced_random',
}, 9);
const row = (version, state = active) => ({ session_id: SID, status: state.status, state, version });
const completeArgs = {
  session_id: SID, court_number: 1, match_id: active.courts[0].match.match_id, payload: { confirmed: true },
};
const body = (extra = {}) => ({
  request_id: REQ, base_version: 3, command: 'complete', args: completeArgs, seed: 77, ...extra,
});

function setup({ sessionRow = row(3), commit = (args) => ({ data: { ...args.p_response, ok: true, version: args.p_base_version + 1 } }) } = {}) {
  const client = stubClient({ tables: { club_sessions: [{ data: sessionRow }] }, rpc: { commit_session: commit } });
  const jwts = [];
  const handler = createSessionCommandHandler({ userClient: (jwt) => { jwts.push(jwt); return client; } });
  return { client, handler, jwts };
}
const kinds = (client) => client.calls.map((c) => (c[0] === 'rpc' ? `rpc:${c[1]}` : `${c[0]}:${c[1]}`));

test('success: one club_sessions read, one commit_session call with the applied state', async () => {
  const { client, handler, jwts } = setup();
  const res = await handler(authed(PATH, body()));
  assert.equal(res.status, 200);
  assert.deepEqual(kinds(client), ['from:club_sessions', 'rpc:commit_session']);
  assert.deepEqual(jwts, ['jwt-b']);

  const expected = applyCommand(active, { ...completeArgs, action: 'complete' }, 77);
  const args = client.calls[1][2];
  assert.deepEqual(args, {
    p_request_id: REQ, p_base_version: 3, p_session_id: SID, p_status: 'active',
    p_state: expected, p_response: { state: expected },
  });
  assert.deepEqual(await res.json(), { state: expected, ok: true, version: 4 });
});

test('client and server agree: optimistic applyCommand == committed state for the same seed', async () => {
  const { client, handler } = setup();
  const optimistic = applyCommand(active, { ...completeArgs, action: 'complete' }, 77);
  await handler(authed(PATH, body()));
  assert.deepEqual(client.calls[1][2].p_state, optimistic);
});

test('version_conflict from commit_session is returned unchanged (409)', async () => {
  const conflict = { ok: false, code: 'version_conflict', version: 4, state: { status: 'active', marker: 'server' } };
  const { client, handler } = setup({ commit: () => ({ data: conflict }) });
  const res = await handler(authed(PATH, body()));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), conflict);
  assert.deepEqual(kinds(client), ['from:club_sessions', 'rpc:commit_session']);
});

test('stale base_version: command is not applied; commit_session decides (stored result returned unchanged)', async () => {
  const stored = { ok: true, version: 4, state: { stored: true } };
  const { client, handler } = setup({ sessionRow: row(4), commit: () => ({ data: stored }) });
  const res = await handler(authed(PATH, body()));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), stored);
  assert.deepEqual(kinds(client), ['from:club_sessions', 'rpc:commit_session']);
  const args = client.calls[1][2];
  assert.equal(args.p_base_version, 3);
  assert.equal(args.p_response, null);
  assert.deepEqual(args.p_state, active, 'current state passed through, nothing new written');
});

test('start_session with no session row commits at base version 0', async () => {
  const { client, handler } = setup({ sessionRow: null });
  const res = await handler(authed(PATH, body({
    base_version: 0, command: 'start_session', seed: 9,
    args: { session_id: SID, attendance: roster, court_count: 2, mode: 'balanced_random' },
  })));
  assert.equal(res.status, 200);
  const args = client.calls[1][2];
  assert.equal(args.p_base_version, 0);
  assert.equal(args.p_session_id, SID);
  assert.equal(args.p_status, 'active');
  assert.deepEqual(args.p_state, active);
});

test('club_not_found from commit_session -> 404, body unchanged', async () => {
  const { handler } = setup({ sessionRow: null, commit: () => ({ data: { ok: false, code: 'club_not_found' } }) });
  const res = await handler(authed(PATH, body({
    base_version: 0, command: 'start_session', args: { session_id: SID, attendance: roster, court_count: 2, mode: 'random' },
  })));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { ok: false, code: 'club_not_found' });
});

test('rejected command -> 422 command_rejected, no commit_session call', async () => {
  const { client, handler } = setup();
  const res = await handler(authed(PATH, body({ args: { ...completeArgs, match_id: `${SID}-99` } })));
  assert.equal(res.status, 422);
  const json = await res.json();
  assert.equal(json.code, 'command_rejected');
  assert.equal(json.refresh_required, true);
  assert.deepEqual(kinds(client), ['from:club_sessions']);
});

test('400 on bad request_id / base_version / command / seed, before any DB call', async () => {
  const handler = createSessionCommandHandler({ userClient: () => assert.fail('must not reach DB') });
  const cases = [
    [{ request_id: 'not-a-uuid' }, 'invalid_request_id'],
    [{ request_id: undefined }, 'invalid_request_id'],
    [{ request_id: 42 }, 'invalid_request_id'],
    [{ base_version: -1 }, 'invalid_base_version'],
    [{ base_version: 1.5 }, 'invalid_base_version'],
    [{ base_version: '3' }, 'invalid_base_version'],
    [{ base_version: undefined }, 'invalid_base_version'],
    [{ command: 'explode' }, 'invalid_command'],
    [{ args: [1] }, 'invalid_args'],
    [{ seed: -1 }, 'invalid_seed'],
    [{ seed: 2 ** 32 }, 'invalid_seed'],
  ];
  for (const [patch, code] of cases) {
    const res = await handler(authed(PATH, body(patch)));
    assert.equal(res.status, 400, JSON.stringify(patch));
    assert.equal((await res.json()).code, code, JSON.stringify(patch));
  }
  const res = await handler(new Request(`http://localhost${PATH}`, {
    method: 'POST', headers: { Authorization: 'Bearer jwt-b' }, body: 'not json',
  }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'invalid_body');
});

test('missing bearer token -> 401; rejected token on read -> 401', async () => {
  const handler = createSessionCommandHandler({ userClient: () => assert.fail('no client without jwt') });
  const res = await handler(new Request(`http://localhost${PATH}`, { method: 'POST', body: JSON.stringify(body()) }));
  assert.equal(res.status, 401);

  const client = stubClient({ tables: { club_sessions: [{ status: 401, error: { message: 'JWT expired' } }] } });
  const expired = await createSessionCommandHandler({ userClient: () => client })(authed(PATH, body()));
  assert.equal(expired.status, 401);
});

test('route POST /api/session/command is registered (GET -> 405, no token -> 401)', async () => {
  const wrong = await route(new Request(`http://localhost${PATH}`, { method: 'GET' }));
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get('Allow'), 'POST');
  const anon = await route(new Request(`http://localhost${PATH}`, { method: 'POST' }));
  assert.equal(anon.status, 401);
});
