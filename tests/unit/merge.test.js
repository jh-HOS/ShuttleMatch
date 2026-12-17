import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMergeHandlers, hashToken } from '../../server/handlers/merge.js';
import { stubClient, authed } from '../fixtures/supabase-stub.js';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const OWNER_CLUB = { id: 'club-a', name: '화요 민턴', player_count: 12, has_active_session: false };
const noAdmin = () => assert.fail('adminClient must not be used here');

// Caller (B) side: inspect result + own club summary queries.
function callerClient(inspectResult, { myClub = { id: 'club-b', name: '목요 민턴' } } = {}) {
  return stubClient({
    user: { id: B },
    rpc: { inspect_merge_ticket: { data: inspectResult } },
    tables: {
      clubs: [{ data: myClub }],
      players: [{ count: 7 }],
      club_sessions: [{ data: { status: 'active' } }],
    },
  });
}

const okInspect = { ok: true, owner_club: OWNER_CLUB };
const deletes = (client) => client.calls.filter((c) => c[0] === 'deleteUser');

test('hashToken is hex sha256', () => {
  assert.equal(hashToken('abc'), createHash('sha256').update('abc').digest('hex'));
});

test('ticket: returns raw token once and stores only its sha256 hash', async () => {
  const client = stubClient({ rpc: { issue_merge_ticket: { data: { ok: true, expires_at: '2026-12-16T10:10:00Z' } } } });
  const { ticket } = createMergeHandlers({ userClient: () => client, adminClient: noAdmin });
  const res = await ticket(authed('/api/merge/ticket', {}, 'POST', 'jwt-a'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.expires_at, '2026-12-16T10:10:00Z');
  assert.equal(Buffer.from(body.token, 'base64url').length, 32, '32 random bytes');
  const [, name, args] = client.calls.find((c) => c[0] === 'rpc');
  assert.equal(name, 'issue_merge_ticket');
  assert.equal(args.p_token_hash, hashToken(body.token));
  assert.notEqual(args.p_token_hash, body.token);
});

test('ticket: each issue gets a fresh token', async () => {
  const client = stubClient({ rpc: { issue_merge_ticket: { data: { ok: true, expires_at: 'x' } } } });
  const { ticket } = createMergeHandlers({ userClient: () => client, adminClient: noAdmin });
  const t1 = (await (await ticket(authed('/api/merge/ticket', {}))).json()).token;
  const t2 = (await (await ticket(authed('/api/merge/ticket', {}))).json()).token;
  assert.notEqual(t1, t2);
});

test('ticket: caller without a club -> 404 club_not_found', async () => {
  const client = stubClient({ rpc: { issue_merge_ticket: { data: { ok: false, code: 'club_not_found' } } } });
  const { ticket } = createMergeHandlers({ userClient: () => client, adminClient: noAdmin });
  const res = await ticket(authed('/api/merge/ticket', {}));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'club_not_found');
});

test('ticket/preview/discard without bearer token -> 401', async () => {
  const h = createMergeHandlers({ userClient: () => assert.fail('no client'), adminClient: noAdmin });
  for (const fn of [h.ticket, h.preview, h.discard]) {
    const res = await fn(new Request('http://localhost/api/merge/x', { method: 'POST', body: '{}' }));
    assert.equal(res.status, 401);
  }
});

test('preview: expired or already-used ticket (RPC ticket_invalid) -> 400 ticket_invalid', async () => {
  const client = callerClient({ ok: false, code: 'ticket_invalid' });
  const { preview } = createMergeHandlers({ userClient: () => client, adminClient: noAdmin });
  const res = await preview(authed('/api/merge/preview', { token: 'tok' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'ticket_invalid');
  const [, , args] = client.calls.find((c) => c[0] === 'rpc');
  assert.equal(args.p_token_hash, hashToken('tok'), 'raw token never sent to SQL');
});

test('preview: missing token -> 400 ticket_invalid without RPC', async () => {
  const client = callerClient(okInspect);
  const { preview } = createMergeHandlers({ userClient: () => client, adminClient: noAdmin });
  const res = await preview(authed('/api/merge/preview', {}));
  assert.equal((await res.json()).code, 'ticket_invalid');
  assert.equal(client.calls.length, 0);
});

test('preview: same user as ticket owner -> 400 ticket_same_user', async () => {
  const { preview } = createMergeHandlers({
    userClient: () => callerClient({ ok: false, code: 'ticket_same_user' }),
    adminClient: noAdmin,
  });
  const res = await preview(authed('/api/merge/preview', { token: 'tok' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'ticket_same_user');
});

test('preview: valid ticket -> owner club and caller club summary', async () => {
  const { preview } = createMergeHandlers({ userClient: () => callerClient(okInspect), adminClient: noAdmin });
  const res = await preview(authed('/api/merge/preview', { token: 'tok' }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    owner_club: OWNER_CLUB,
    my_club: { id: 'club-b', name: '목요 민턴', player_count: 7, has_active_session: true },
  });
});

function discardSetup({ inspectResult = okInspect, consumed = A, storedName, deleteError = null, myClub } = {}) {
  const user = callerClient(inspectResult, myClub === undefined ? {} : { myClub });
  const admin = stubClient({
    rpc: { consume_merge_ticket: { data: consumed } },
    tables: { clubs: [{ data: storedName === null ? null : { id: 'stored', name: storedName } }] },
    deleteError,
  });
  let adminCreated = 0;
  const handlers = createMergeHandlers({ userClient: () => user, adminClient: () => { adminCreated += 1; return admin; } });
  return { ...handlers, user, admin, adminCreated: () => adminCreated };
}

test('discard: typed name mismatch -> 400 name_mismatch, ticket not consumed, nobody deleted', async () => {
  const s = discardSetup({ storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요민턴' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'name_mismatch');
  assert.equal(s.adminCreated(), 0);
  assert.equal(deletes(s.admin).length, 0);
});

test('discard: keep=A checks the name against the caller club', async () => {
  const s = discardSetup({ storedName: '목요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'A', discard_name: '화요 민턴' }));
  assert.equal((await res.json()).code, 'name_mismatch');
  assert.equal(s.adminCreated(), 0);
});

test('discard: keep=B consumes ticket with caller id and deletes ticket owner A', async () => {
  const s = discardSetup({ storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: ' 화요 민턴 ' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.kept, 'B');
  assert.deepEqual(body.relink, { sign_out_first: false, action: 'link_identity' });
  const consume = s.admin.calls.find((c) => c[0] === 'rpc');
  assert.deepEqual(consume.slice(1), ['consume_merge_ticket', { p_token_hash: hashToken('tok'), p_caller: B }]);
  const lookup = s.admin.calls.find((c) => c[0] === 'from');
  assert.deepEqual(lookup[2].find((op) => op[0] === 'eq'), ['eq', 'owner_id', A]);
  assert.deepEqual(deletes(s.admin), [['deleteUser', A]]);
});

test('discard: keep=A deletes the caller B and asks the browser to sign out first', async () => {
  const s = discardSetup({ storedName: '목요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'A', discard_name: '목요 민턴' }));
  const body = await res.json();
  assert.equal(body.kept, 'A');
  assert.equal(body.relink.sign_out_first, true);
  assert.deepEqual(deletes(s.admin), [['deleteUser', B]]);
});

test('discard: ticket reused/expired at consume time (null) -> 400 ticket_invalid, nobody deleted', async () => {
  const s = discardSetup({ consumed: null, storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'ticket_invalid');
  assert.equal(deletes(s.admin).length, 0);
});

test('discard: expired ticket at preview check -> 400 ticket_invalid before service role', async () => {
  const s = discardSetup({ inspectResult: { ok: false, code: 'ticket_invalid' }, storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' }));
  assert.equal((await res.json()).code, 'ticket_invalid');
  assert.equal(s.adminCreated(), 0);
});

test('discard: same user as ticket owner -> 400 ticket_same_user before service role', async () => {
  const s = discardSetup({ inspectResult: { ok: false, code: 'ticket_same_user' }, storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' }));
  assert.equal((await res.json()).code, 'ticket_same_user');
  assert.equal(s.adminCreated(), 0);
});

test('discard: club renamed between check and consume -> name_mismatch on re-check, nobody deleted', async () => {
  const s = discardSetup({ storedName: '바뀐 이름' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' }));
  assert.equal((await res.json()).code, 'name_mismatch');
  assert.equal(deletes(s.admin).length, 0);
});

test('discard: keep=B but caller B has no club -> 409 club_not_found, nothing consumed or deleted', async () => {
  const s = discardSetup({ storedName: '화요 민턴', myClub: null });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'club_not_found');
  assert.equal(s.adminCreated(), 0);
  assert.equal(s.admin.calls.filter((c) => c[0] === 'rpc').length, 0);
  assert.equal(deletes(s.admin).length, 0);
});

test('discard: keep=A but ticket owner A has no club -> 409 club_not_found, nothing consumed or deleted', async () => {
  const s = discardSetup({ inspectResult: { ok: true, owner_club: null }, storedName: '목요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'A', discard_name: '목요 민턴' }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'club_not_found');
  assert.equal(s.adminCreated(), 0);
  assert.equal(s.admin.calls.filter((c) => c[0] === 'rpc').length, 0);
  assert.equal(deletes(s.admin).length, 0);
});

test('discard: invalid keep -> 400 invalid_keep', async () => {
  const s = discardSetup({ storedName: '화요 민턴' });
  const res = await s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'C', discard_name: '화요 민턴' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'invalid_keep');
});

test('discard: deleteUser failure surfaces as an error (router -> 500)', async () => {
  const s = discardSetup({ storedName: '화요 민턴', deleteError: { message: 'boom' } });
  await assert.rejects(
    s.discard(authed('/api/merge/discard', { token: 'tok', keep: 'B', discard_name: '화요 민턴' })),
    /deleteUser/,
  );
});
