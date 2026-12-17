import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteClubHandler } from '../../server/handlers/club.js';
import { stubClient, authed } from '../fixtures/supabase-stub.js';

const CALLER = { id: '00000000-0000-0000-0000-0000000000c1' };
const OTHER_ID = '00000000-0000-0000-0000-0000000000d2';
const deletes = (client) => client.calls.filter((c) => c[0] === 'deleteUser');
const noAdmin = () => assert.fail('adminClient must not be used here');

function setup({ club = { id: 'c1', name: '목요 민턴' }, user = CALLER } = {}) {
  const userDb = stubClient({ user, tables: { clubs: [{ data: club }] } });
  const admin = stubClient();
  let adminCreated = 0;
  return {
    user: userDb,
    admin,
    adminCount: () => adminCreated,
    handlerWithAdmin: deleteClubHandler({ userClient: () => userDb, adminClient: () => { adminCreated += 1; return admin; } }),
  };
}

const del = (body) => authed('/api/club', body, 'DELETE');

test('DELETE /api/club without bearer token -> 401, no clients', async () => {
  const handler = deleteClubHandler({ userClient: () => assert.fail('no client'), adminClient: noAdmin });
  const res = await handler(new Request('http://localhost/api/club', { method: 'DELETE', body: '{}' }));
  assert.equal(res.status, 401);
});

test('DELETE /api/club with an invalid session -> 401, no deleteUser', async () => {
  const user = stubClient({ user: null });
  const res = await deleteClubHandler({ userClient: () => user, adminClient: noAdmin })(del({ name: 'x' }));
  assert.equal(res.status, 401);
});

test('DELETE /api/club name mismatch -> 400 name_mismatch, no deleteUser', async () => {
  const s = setup();
  const res = await s.handlerWithAdmin(del({ name: '금요 민턴' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'name_mismatch');
  assert.equal(s.adminCount(), 0);
  assert.deepEqual(deletes(s.admin), []);
});

test('DELETE /api/club missing name -> 400 name_mismatch, no deleteUser', async () => {
  const s = setup();
  const res = await s.handlerWithAdmin(del({}));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'name_mismatch');
  assert.deepEqual(deletes(s.admin), []);
});

test('DELETE /api/club when the caller has no club -> 404 club_not_found, no deleteUser', async () => {
  const s = setup({ club: null });
  const res = await s.handlerWithAdmin(del({ name: '목요 민턴' }));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'club_not_found');
  assert.equal(s.adminCount(), 0);
  assert.deepEqual(deletes(s.admin), []);
});

test('DELETE /api/club matching name (trim + NFC) -> deleteUser(caller id) once, 200 { ok: true }', async () => {
  const decomposed = '목요 민턴'.normalize('NFD');
  const s = setup();
  const res = await s.handlerWithAdmin(del({ name: `  ${decomposed} ` }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(deletes(s.admin), [['deleteUser', CALLER.id]]);
  assert.deepEqual(s.user.calls.find((c) => c[0] === 'getUser'), ['getUser', 'jwt-b']);
});

test('DELETE /api/club never deletes another user: body ids are ignored, only the caller id is used', async () => {
  const s = setup();
  const res = await s.handlerWithAdmin(del({ name: '목요 민턴', user_id: OTHER_ID, owner_id: OTHER_ID, club_id: 'c-other' }));
  assert.equal(res.status, 200);
  assert.deepEqual(deletes(s.admin), [['deleteUser', CALLER.id]]);
  assert.ok(!JSON.stringify(s.admin.calls).includes(OTHER_ID));
  // The club is read through the caller's RLS client, never the service role.
  assert.equal(s.admin.calls.filter((c) => c[0] === 'from').length, 0);
});

test('DELETE /api/club deleteUser failure surfaces as an error (router -> 500)', async () => {
  const user = stubClient({ user: CALLER, tables: { clubs: [{ data: { id: 'c1', name: 'A' } }] } });
  const admin = stubClient({ deleteError: { message: 'boom' } });
  const handler = deleteClubHandler({ userClient: () => user, adminClient: () => admin });
  await assert.rejects(handler(del({ name: 'A' })), /deleteUser/);
});
