import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCommandQueue, syncMutationControls, conflictMessage, offlineMessage, restoreMutationsAfterReconnect,
} from '../../public/js/queue.js';
import { applyCommand } from '../../shared/session-commands.js';

const SID = '11111111-1111-4111-8111-111111111111';

const player = (i) => ({
  player_id: `P${String(i).padStart(2, '0')}`,
  name: `선수${i}`,
  experience_months: (i * 37) % 200,
  gender: i % 3 === 0 ? 'female' : 'male',
  is_active: true,
});
const START_ARGS = {
  session_id: SID,
  attendance: Array.from({ length: 12 }, (_, i) => ({ ...player(i + 1), status: 'waiting' })),
  court_count: 2,
  mode: 'balanced_random',
};
const started = applyCommand(null, { ...START_ARGS, action: 'start_session' }, 7);
const joinArgs = (i) => ({ session_id: SID, player_id: player(i).player_id, player: player(i) });

const tick = () => new Promise((resolve) => setImmediate(resolve));

// In-memory stand-in for server/handlers/session.js + commit_session: version check, the same
// applyCommand, stored results per request_id. `script` entries override the next call:
//   'network'            -> reject like fetch on a dropped connection
//   'commit-then-network'-> commit, then lose the response
//   { status, body }     -> return as is
function fakeServer({ state = null, version = 0 } = {}) {
  const server = { state, version, calls: [], script: [], inFlight: 0, maxInFlight: 0 };
  const stored = new Map();
  server.transport = async (payload) => {
    server.calls.push(structuredClone(payload));
    server.inFlight += 1;
    server.maxInFlight = Math.max(server.maxInFlight, server.inFlight);
    try {
      await tick();
      const scripted = server.script.shift();
      if (scripted === 'network') throw new TypeError('fetch failed');
      if (scripted && typeof scripted === 'object') return scripted;
      const result = commit(payload);
      if (scripted === 'commit-then-network') throw new TypeError('fetch failed');
      return result;
    } finally {
      server.inFlight -= 1;
    }
  };
  function commit(payload) {
    if (stored.has(payload.request_id)) return stored.get(payload.request_id);
    if (payload.base_version !== server.version) {
      return { status: 409, body: { ok: false, code: 'version_conflict', version: server.version, state: server.state } };
    }
    let next;
    try {
      next = applyCommand(server.state, { ...payload.args, action: payload.command }, payload.seed);
    } catch (err) {
      return { status: 422, body: { ok: false, code: 'command_rejected', message: err.message, refresh_required: err.refreshRequired } };
    }
    server.state = next;
    server.version += 1;
    const result = { status: 200, body: { ok: true, state: next, version: server.version } };
    stored.set(payload.request_id, result);
    return result;
  }
  server.bootstrap = async () => ({ state: server.state, version: server.version });
  return server;
}

function setup({ server = fakeServer({ state: started, version: 1 }), ...options } = {}) {
  let id = 0;
  let seed = 100;
  const notices = [];
  const changes = [];
  const queue = createCommandQueue({
    transport: server.transport,
    applyCommand,
    newRequestId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    newSeed: () => ++seed,
    bootstrap: server.bootstrap,
    onNotice: (notice) => notices.push(notice),
    onChange: (snap) => changes.push(snap),
    state: server.state,
    version: server.version,
    sleep: async () => {},
    ...options,
  });
  return { queue, server, notices, changes };
}

test('queue: sends strictly one at a time in enqueue order with base_version progression', async () => {
  const { queue, server } = setup();
  for (const i of [13, 14, 15]) assert.equal(queue.enqueue('join', joinArgs(i)).status, 'queued');
  await queue.whenIdle();
  assert.equal(server.maxInFlight, 1);
  assert.deepEqual(server.calls.map((c) => c.args.player_id), ['P13', 'P14', 'P15']);
  assert.deepEqual(server.calls.map((c) => c.base_version), [1, 2, 3]);
  assert.equal(new Set(server.calls.map((c) => c.request_id)).size, 3);
});

test('queue: success advances version and adopts the server state', async () => {
  const { queue, server } = setup();
  queue.enqueue('join', joinArgs(13));
  queue.enqueue('join', joinArgs(14));
  await queue.whenIdle();
  assert.equal(queue.version, 3);
  assert.deepEqual(queue.state, server.state);
  assert.deepEqual(queue.snapshot().serverState, server.state);
  assert.equal(queue.snapshot().pending, 0);
});

test('queue: optimistic state equals applyCommand with the enqueued seed, before any response', () => {
  const { queue, server } = setup();
  queue.enqueue('join', joinArgs(13));
  assert.equal(server.calls[0].seed, 101);
  assert.deepEqual(queue.state, applyCommand(started, { ...joinArgs(13), action: 'join' }, 101));
  assert.equal(queue.snapshot().pending, 1);
  assert.equal(queue.version, 1, 'version only moves on a server response');
});

test('queue: seed identity — client optimistic and server commit agree for the same seed', async () => {
  const server = fakeServer();
  const { queue } = setup({ server });
  queue.enqueue('start_session', START_ARGS);
  const optimistic = queue.state;
  assert.deepEqual(optimistic, applyCommand(null, { ...START_ARGS, action: 'start_session' }, 101));
  await queue.whenIdle();
  assert.equal(server.calls[0].seed, 101);
  assert.deepEqual(server.state, optimistic, 'server result == client optimistic result');
  assert.deepEqual(queue.state, optimistic);
});

test('queue: 409 drops the remaining queue, adopts server state, reports the count, re-fetches', async () => {
  const server = fakeServer({ state: started, version: 1 });
  const { queue, notices } = setup({ server });
  // Another screen committed first.
  server.state = applyCommand(started, { ...joinArgs(20), action: 'join' }, 9);
  server.version = 2;
  for (const i of [13, 14, 15]) queue.enqueue('join', joinArgs(i));
  assert.equal(queue.snapshot().pending, 3);
  await queue.whenIdle();
  assert.equal(server.calls.length, 1, 'nothing sent after the conflict');
  assert.deepEqual(notices, [{ type: 'conflict', message: conflictMessage(3), discarded: 3 }]);
  assert.equal(notices[0].message, '다른 화면에서 변경됨 — 최근 조작 3건이 반영되지 않았습니다');
  assert.equal(queue.version, 2);
  assert.deepEqual(queue.state, server.state);
  assert.equal(queue.needsResync, false, 're-fetch completed');
  assert.equal(queue.canMutate, true);
});

test('queue: network error and 5xx resend the same request_id, then succeed', async () => {
  const { queue, server, notices } = setup({ maxAttempts: 3 });
  server.script.push('commit-then-network', { status: 503, body: null });
  queue.enqueue('join', joinArgs(13));
  await queue.whenIdle();
  assert.equal(server.calls.length, 3);
  assert.equal(new Set(server.calls.map((c) => c.request_id)).size, 1, 'same request_id on every attempt');
  assert.deepEqual(new Set(server.calls.map((c) => c.base_version)), new Set([1]));
  assert.equal(server.version, 2, 'committed once (idempotent resend)');
  assert.equal(queue.version, 2);
  assert.deepEqual(notices, []);
});

test('queue: retries are bounded; then the queue stops, reports failure and re-fetches', async () => {
  const sleeps = [];
  const { queue, server, notices } = setup({ maxAttempts: 2, sleep: async (ms) => { sleeps.push(ms); } });
  server.script.push('network', { status: 500, body: null });
  queue.enqueue('join', joinArgs(13));
  queue.enqueue('join', joinArgs(14));
  await queue.whenIdle();
  assert.equal(server.calls.length, 2, 'one send + one retry, never the second command');
  assert.equal(server.calls[0].request_id, server.calls[1].request_id);
  assert.equal(sleeps.length, 1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].type, 'failed');
  assert.equal(notices[0].discarded, 2);
  assert.deepEqual(queue.state, started, 'optimistic changes rolled back to the server state');
  assert.equal(queue.version, 1);
  assert.equal(queue.canMutate, true);
});

test('queue: 4xx other than 409/422-refresh drops only that command and keeps sending', async () => {
  const { queue, server, notices } = setup();
  server.script.push({ status: 400, body: { ok: false, code: 'invalid_args', message: 'bad' } });
  queue.enqueue('join', joinArgs(13));
  queue.enqueue('join', joinArgs(14));
  await queue.whenIdle();
  assert.equal(server.calls.length, 2);
  assert.equal(server.calls[1].base_version, 1, 'dropped command did not advance the version');
  assert.deepEqual(notices, [{ type: 'failed', message: 'bad', code: 'invalid_args', discarded: 1 }]);
  assert.equal(queue.version, 2);
  assert.deepEqual(queue.state.queue.at(-1), 'P14');
  assert.ok(!queue.state.queue.includes('P13'));
});

test('queue: 422 with refresh_required drops the queue, reports and re-fetches', async () => {
  const server = fakeServer({ state: started, version: 1 });
  server.script.push({ status: 422, body: { ok: false, code: 'command_rejected', message: '현재 모임을 확인해 주세요.', refresh_required: true } });
  let bootstraps = 0;
  const { queue, notices } = setup({
    server,
    bootstrap: async () => { bootstraps += 1; return server.bootstrap(); },
  });
  queue.enqueue('join', joinArgs(13));
  queue.enqueue('join', joinArgs(14));
  await queue.whenIdle();
  assert.equal(server.calls.length, 1);
  assert.deepEqual(notices, [{ type: 'rejected', message: '현재 모임을 확인해 주세요.', discarded: 2 }]);
  assert.equal(bootstraps, 1);
  assert.deepEqual(queue.state, started);
  assert.equal(queue.canMutate, true);
});

test('queue: a command the local applyCommand rejects is not queued or sent', () => {
  const { queue, server } = setup();
  const result = queue.enqueue('join', { ...joinArgs(13), session_id: '22222222-2222-4222-8222-222222222222' });
  assert.equal(result.status, 'rejected');
  assert.equal(result.refreshRequired, true);
  assert.equal(server.calls.length, 0);
  assert.equal(queue.snapshot().pending, 0);
});

test('queue: offline refuses enqueue and discards the queue with a count', async () => {
  const server = fakeServer({ state: started, version: 1 });
  // Hold the first send so the queue still has work when the connection drops.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { queue, notices } = setup({
    server,
    transport: async (payload) => { await gate; return server.transport(payload); },
  });
  queue.enqueue('join', joinArgs(13));
  queue.enqueue('join', joinArgs(14));
  queue.setOnline(false);
  assert.deepEqual(notices, [{ type: 'offline', message: offlineMessage(2), discarded: 2 }]);
  assert.equal(notices[0].message, '오프라인 — 최근 조작 2건이 반영되지 않았습니다');
  assert.deepEqual(queue.state, started);
  assert.equal(queue.isOnline, false);
  assert.equal(queue.canMutate, false);
  assert.deepEqual(queue.enqueue('join', joinArgs(15)), { status: 'refused', reason: 'offline' });
  release();
  await queue.whenIdle();
  assert.equal(queue.version, 1, 'a late response from before the drop is ignored');
  assert.equal(queue.snapshot().pending, 0);
  assert.equal(server.calls.length, 1, 'nothing else sent while offline');
});

test('queue: reconnect keeps mutations blocked until the bootstrap snapshot resolves', async () => {
  const server = fakeServer({ state: started, version: 1 });
  let resolveBootstrap;
  const { queue } = setup({
    server,
    bootstrap: () => new Promise((resolve) => { resolveBootstrap = resolve; }),
  });
  queue.setOnline(false);
  const reconnect = queue.setOnline(true);
  assert.equal(queue.isOnline, true);
  assert.equal(queue.needsResync, true);
  assert.equal(queue.canMutate, false);
  assert.deepEqual(queue.enqueue('join', joinArgs(13)), { status: 'refused', reason: 'resync' });
  const fresh = applyCommand(started, { ...joinArgs(20), action: 'join' }, 9);
  server.state = fresh;
  server.version = 5;
  resolveBootstrap({ state: fresh, version: 5 });
  assert.equal(await reconnect, true);
  assert.equal(queue.needsResync, false);
  assert.equal(queue.canMutate, true);
  assert.equal(queue.version, 5);
  assert.deepEqual(queue.state, fresh);
  assert.equal(queue.enqueue('join', joinArgs(13)).status, 'queued');
  assert.equal(server.calls.at(-1).base_version, 5, 'next send is based on the re-fetched version');
  await queue.whenIdle();
  assert.equal(queue.version, 6);
});

test('queue: failed bootstrap leaves mutations blocked and reports; a later resync recovers', async () => {
  const server = fakeServer({ state: started, version: 1 });
  let fail = true;
  const { queue, notices } = setup({
    server,
    bootstrap: async () => {
      if (fail) throw new Error('down');
      return { state: started, version: 1 };
    },
  });
  queue.setOnline(false);
  assert.equal(await queue.setOnline(true), false);
  assert.equal(queue.canMutate, false);
  assert.equal(notices.at(-1).type, 'resync_failed');
  fail = false;
  assert.equal(await queue.resync(), true);
  assert.equal(queue.canMutate, true);
});

test('syncMutationControls: disables [data-mutation] elements while mutations are blocked', () => {
  const elements = [{ disabled: false }, { disabled: false }];
  const root = {
    querySelectorAll(selector) {
      assert.equal(selector, '[data-mutation]');
      return elements;
    },
  };
  syncMutationControls(root, false);
  assert.deepEqual(elements.map((e) => e.disabled), [true, true]);
  syncMutationControls(root, true);
  assert.deepEqual(elements.map((e) => e.disabled), [false, false]);
});

test('restoreMutationsAfterReconnect: enables [data-mutation] only after a successful re-fetch', async () => {
  const elements = [{ disabled: true }];
  const root = { querySelectorAll: () => elements };
  let resolve;
  const pending = restoreMutationsAfterReconnect(root, () => new Promise((r) => { resolve = r; }));
  assert.equal(elements[0].disabled, true, 'blocked while the re-fetch is in flight');
  resolve(true);
  assert.equal(await pending, true);
  assert.equal(elements[0].disabled, false);
});

test('restoreMutationsAfterReconnect: a failed or rejected re-fetch keeps controls disabled', async () => {
  const elements = [{ disabled: false }];
  const root = { querySelectorAll: () => elements };
  assert.equal(await restoreMutationsAfterReconnect(root, async () => false), false);
  assert.equal(elements[0].disabled, true);
  assert.equal(await restoreMutationsAfterReconnect(root, async () => { throw new Error('down'); }), false);
  assert.equal(elements[0].disabled, true);
});
