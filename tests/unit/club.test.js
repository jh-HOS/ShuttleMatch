import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateClubName, createClubHandler } from '../../server/handlers/club.js';
import { createBootstrapHandler } from '../../server/handlers/bootstrap.js';
import { stubClient, authed } from '../fixtures/supabase-stub.js';

const USER = { id: '00000000-0000-0000-0000-00000000000b' };

test('club name: trims, accepts 1 and 20 characters', () => {
  assert.deepEqual(validateClubName('  가  '), { ok: true, name: '가' });
  const twenty = '가'.repeat(20);
  assert.deepEqual(validateClubName(` ${twenty}\t`), { ok: true, name: twenty });
});

test('club name: rejects empty, whitespace-only, 21 characters and non-strings', () => {
  for (const bad of ['', '   ', 'a'.repeat(21), '가'.repeat(21), undefined, null, 5]) {
    assert.equal(validateClubName(bad).ok, false, `expected reject: ${JSON.stringify(bad)}`);
  }
});

test('club name: counts code points, not UTF-16 units', () => {
  assert.equal(validateClubName('🏸'.repeat(20)).ok, true);
  assert.equal(validateClubName('🏸'.repeat(21)).ok, false);
});

test('POST /api/club without bearer token -> 401', async () => {
  const handler = createClubHandler({ userClient: () => assert.fail('no client without jwt') });
  const res = await handler(new Request('http://localhost/api/club', { method: 'POST', body: '{}' }));
  assert.equal(res.status, 401);
});

test('POST /api/club with 21-char name -> 400 invalid_name, no DB call', async () => {
  const handler = createClubHandler({ userClient: () => assert.fail('must not reach DB') });
  const res = await handler(authed('/api/club', { name: 'x'.repeat(21) }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'invalid_name');
});

test('POST /api/club creates with trimmed name and verified owner id', async () => {
  const client = stubClient({
    user: USER,
    tables: { clubs: [{ data: null }, { data: { id: 'c1', name: '목요 민턴' }, status: 201 }] },
  });
  let seenJwt;
  const handler = createClubHandler({ userClient: (jwt) => { seenJwt = jwt; return client; } });
  const res = await handler(authed('/api/club', { name: '  목요 민턴 ' }));
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true, club: { id: 'c1', name: '목요 민턴' } });
  assert.equal(seenJwt, 'jwt-b');
  const insert = client.calls.filter((c) => c[0] === 'from')[1][2].find((op) => op[0] === 'insert');
  assert.deepEqual(insert[1], { owner_id: USER.id, name: '목요 민턴' });
});

test('POST /api/club when caller already has a club -> 409 club_exists', async () => {
  const client = stubClient({ user: USER, tables: { clubs: [{ data: { id: 'c1' } }] } });
  const res = await createClubHandler({ userClient: () => client })(authed('/api/club', { name: 'A' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'club_exists');
  assert.equal(client.calls.filter((c) => c[0] === 'from').length, 1, 'no insert attempted');
});

test('POST /api/club unique violation from a concurrent create -> 409 club_exists', async () => {
  const client = stubClient({
    user: USER,
    tables: { clubs: [{ data: null }, { error: { code: '23505', message: 'duplicate key' }, status: 409 }] },
  });
  const res = await createClubHandler({ userClient: () => client })(authed('/api/club', { name: 'A' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'club_exists');
});

test('GET /api/bootstrap: no club -> first_login', async () => {
  const client = stubClient({ tables: { clubs: [{ data: null }] } });
  const res = await createBootstrapHandler({ userClient: () => client })(authed('/api/bootstrap', undefined, 'GET'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, state: 'first_login' });
});

test('GET /api/bootstrap: own club, no session row -> session state null, version 0', async () => {
  const client = stubClient({ tables: { clubs: [{ data: { id: 'c1', name: '목요 민턴' } }], club_sessions: [{ data: null }] } });
  const res = await createBootstrapHandler({ userClient: () => client })(authed('/api/bootstrap', undefined, 'GET'));
  assert.deepEqual(await res.json(), {
    ok: true, state: 'club', club: { id: 'c1', name: '목요 민턴' }, session: { state: null, version: 0 },
  });
});

test('GET /api/bootstrap: own club with session row -> session { state, version }', async () => {
  const state = { session_id: 's1', status: 'active', participants: [], courts: [] };
  const client = stubClient({
    tables: { clubs: [{ data: { id: 'c1', name: '목요 민턴' } }], club_sessions: [{ data: { state, version: 7 } }] },
  });
  const res = await createBootstrapHandler({ userClient: () => client })(authed('/api/bootstrap', undefined, 'GET'));
  const body = await res.json();
  assert.deepEqual(body.session, { state, version: 7 });
  assert.deepEqual(body.club, { id: 'c1', name: '목요 민턴' });
  const sessionRead = client.calls.find((c) => c[0] === 'from' && c[1] === 'club_sessions');
  assert.deepEqual(sessionRead[2][0], ['select', 'state, version']);
});

test('GET /api/bootstrap: no club -> club_sessions not read', async () => {
  const client = stubClient({ tables: { clubs: [{ data: null }] } });
  await createBootstrapHandler({ userClient: () => client })(authed('/api/bootstrap', undefined, 'GET'));
  assert.equal(client.calls.filter((c) => c[1] === 'club_sessions').length, 0);
});

test('GET /api/bootstrap: missing token -> 401, rejected token -> 401', async () => {
  const handler = createBootstrapHandler({ userClient: () => stubClient({ tables: { clubs: [{ status: 401, error: { message: 'JWT expired' } }] } }) });
  assert.equal((await handler(new Request('http://localhost/api/bootstrap'))).status, 401);
  assert.equal((await handler(authed('/api/bootstrap', undefined, 'GET'))).status, 401);
});
