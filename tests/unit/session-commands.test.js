import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCommand, visibleNotices, NOTICE_DISPLAY_LIMIT, SESSION_COMMANDS,
} from '../../shared/session-commands.js';
import { CommandError, startSession_, changeSession_ } from '../../shared/matching.js';
import { seededRandom } from '../../shared/seeded-random.js';

const SID = '11111111-1111-4111-8111-111111111111';
const SID2 = '22222222-2222-4222-8222-222222222222';

const player = (i, extra = {}) => ({
  player_id: `P${String(i).padStart(2, '0')}`,
  name: `선수${i}`,
  experience_months: (i * 37) % 200,
  gender: i % 3 === 0 ? 'female' : 'male',
  is_active: true,
  ...extra,
});
const attendance = (count, status = 'waiting') =>
  Array.from({ length: count }, (_, i) => player(i + 1, { status }));

const start = (count = 12, courts = 2, seed = 7) => applyCommand(null, {
  action: 'start_session', session_id: SID, attendance: attendance(count), court_count: courts, mode: 'balanced_random',
}, seed);

const courtOf = (state, n) => state.courts.find((c) => c.court_number === n);
const serial = (matchId) => Number(matchId.slice(SID.length + 1));
const rejects = (fn, refresh) => assert.throws(fn, (err) => {
  assert.ok(err instanceof CommandError, `expected CommandError, got ${err}`);
  if (refresh !== undefined) assert.equal(err.refreshRequired, refresh);
  return true;
});
const complete = (state, n, seed = 1) => {
  const { match } = courtOf(state, n);
  return applyCommand(state, {
    action: 'complete', session_id: SID, court_number: n, match_id: match.match_id, payload: { confirmed: true },
  }, seed);
};

test('command list covers the plan P5 commands', () => {
  assert.deepEqual(SESSION_COMMANDS, [
    'start_session', 'join', 'set_status', 'schedule_status', 'complete',
    'leave_match', 'rematch', 'settings', 'close', 'dismiss_notice',
  ]);
});

test('start_session: fills courts, tags the session id, one notice per match in match order', () => {
  const state = start(12, 2);
  assert.equal(state.status, 'active');
  assert.equal(state.session_id, SID);
  assert.equal(state.queue.length, 4);
  assert.deepEqual(state.notices, [
    { match_id: `${SID}-1`, court_number: 1 },
    { match_id: `${SID}-2`, court_number: 2 },
  ]);
});

test('start_session: same result as the matching port with the same seed', () => {
  const direct = startSession_(SID, attendance(12), 2, 'balanced_random', seededRandom(7));
  const { session_id, notices, ...matching } = start(12, 2, 7);
  assert.deepEqual(matching, direct);
});

test('start_session: rejected while a session is active, allowed after close with a new id', () => {
  const state = start();
  rejects(() => applyCommand(state, {
    action: 'start_session', session_id: SID2, attendance: attendance(4), court_count: 1, mode: 'random',
  }, 1), true);
  const closed = applyCommand(state, {
    action: 'close', session_id: SID, expected: { status: 'active' }, payload: { confirmed: true },
  }, 1);
  const again = applyCommand(closed, {
    action: 'start_session', session_id: SID2, attendance: attendance(4), court_count: 1, mode: 'random',
  }, 1);
  assert.equal(again.session_id, SID2);
  assert.deepEqual(again.notices, [{ match_id: `${SID2}-1`, court_number: 1 }]);
  rejects(() => applyCommand(closed, {
    action: 'start_session', session_id: SID, attendance: attendance(4), court_count: 1, mode: 'random',
  }, 1));
});

test('start_session: rejects a non-UUID session id and more than 40 attendees', () => {
  rejects(() => applyCommand(null, {
    action: 'start_session', session_id: 'S1', attendance: attendance(4), court_count: 1, mode: 'random',
  }, 1));
  rejects(() => applyCommand(null, {
    action: 'start_session', session_id: SID, attendance: attendance(41), court_count: 1, mode: 'random',
  }, 1));
});

test('join: appends the roster player to the queue tail', () => {
  const state = start(12, 2);
  const next = applyCommand(state, { action: 'join', session_id: SID, player_id: 'P13', player: player(13) }, 1);
  assert.equal(next.participants.at(-1).player_id, 'P13');
  assert.equal(next.queue.at(-1), 'P13');
  assert.deepEqual(next.notices, state.notices);
});

test('join: fills a free court and adds its notice', () => {
  const state = start(7, 2); // court 2 stays empty with 3 waiting
  assert.equal(courtOf(state, 2).match, null);
  const next = applyCommand(state, { action: 'join', session_id: SID, player_id: 'P08', player: player(8) }, 1);
  assert.equal(courtOf(next, 2).match.match_id, `${SID}-2`);
  assert.deepEqual(next.notices.map((n) => n.match_id), [`${SID}-1`, `${SID}-2`]);
});

test('set_status: waiting -> resting leaves the queue', () => {
  const state = start(12, 2);
  const id = state.queue[0];
  const next = applyCommand(state, {
    action: 'set_status', session_id: SID, player_id: id, expected: { status: 'waiting' }, payload: { status: 'resting' },
  }, 1);
  assert.equal(next.participants.find((p) => p.player_id === id).status, 'resting');
  assert.ok(!next.queue.includes(id));
});

test('schedule_status: sets pending_status on a playing player, match continues', () => {
  const state = start(12, 2);
  const { match } = courtOf(state, 1);
  const id = match.selection_order[0];
  const next = applyCommand(state, {
    action: 'schedule_status', session_id: SID, player_id: id, court_number: 1, match_id: match.match_id,
    expected: { pending_status: null }, payload: { status: 'left' },
  }, 1);
  assert.equal(next.participants.find((p) => p.player_id === id).pending_status, 'left');
  assert.deepEqual(next.notices, state.notices);
});

test('complete: removes that match notice and appends the new assignment', () => {
  const state = start(12, 2);
  const next = complete(state, 1);
  assert.equal(courtOf(next, 1).match.match_id, `${SID}-3`);
  assert.deepEqual(next.notices, [
    { match_id: `${SID}-2`, court_number: 2 },
    { match_id: `${SID}-3`, court_number: 1 },
  ]);
});

test('leave_match: player leaves, match ends, its notice is removed', () => {
  const state = start(8, 2); // no waiting players, so no reassignment
  const { match } = courtOf(state, 2);
  const id = match.selection_order[1];
  const next = applyCommand(state, {
    action: 'leave_match', session_id: SID, player_id: id, court_number: 2, match_id: match.match_id,
    payload: { status: 'left' },
  }, 1);
  assert.equal(next.participants.find((p) => p.player_id === id).status, 'left');
  assert.equal(courtOf(next, 2).match, null);
  assert.deepEqual(next.notices, [{ match_id: `${SID}-1`, court_number: 1 }]);
});

test('rematch: same match id and notice, teams redrawn from the same four', () => {
  const state = start(12, 2);
  const { match } = courtOf(state, 1);
  const next = applyCommand(state, {
    action: 'rematch', session_id: SID, court_number: 1, match_id: match.match_id,
    expected: { team_a: match.team_a, team_b: match.team_b }, payload: { method: 'random' },
  }, 99);
  const after = courtOf(next, 1).match;
  assert.equal(after.match_id, match.match_id);
  assert.deepEqual(new Set([...after.team_a, ...after.team_b]), new Set(match.selection_order));
  assert.deepEqual(next.notices, state.notices);
});

test('settings: adding a court assigns a match and adds its notice', () => {
  const state = start(12, 2);
  const next = applyCommand(state, {
    action: 'settings', session_id: SID,
    expected: { target_court_count: 2, matching_mode: 'balanced_random' },
    payload: { target_court_count: 3, matching_mode: 'random' },
  }, 1);
  assert.equal(next.target_court_count, 3);
  assert.equal(courtOf(next, 3).match.match_id, `${SID}-3`);
  assert.deepEqual(next.notices.map((n) => n.court_number), [1, 2, 3]);
});

test('close: empties courts, status closed, notices cleared; later commands rejected', () => {
  const state = start(12, 2);
  const next = applyCommand(state, {
    action: 'close', session_id: SID, expected: { status: 'active' }, payload: { confirmed: true },
  }, 1);
  assert.equal(next.status, 'closed');
  assert.ok(next.courts.every((c) => c.match === null));
  assert.deepEqual(next.participants, []);
  assert.deepEqual(next.notices, []);
  rejects(() => applyCommand(next, { action: 'dismiss_notice', session_id: SID, match_id: `${SID}-1` }, 1), true);
});

test('dismiss_notice: removes only that notice, is idempotent, and the notice stays dismissed', () => {
  const state = start(12, 2);
  const once = applyCommand(state, { action: 'dismiss_notice', session_id: SID, match_id: `${SID}-1` }, 1);
  assert.deepEqual(once.notices, [{ match_id: `${SID}-2`, court_number: 2 }]);
  assert.equal(courtOf(once, 1).match.match_id, `${SID}-1`, 'match continues');
  const twice = applyCommand(once, { action: 'dismiss_notice', session_id: SID, match_id: `${SID}-1` }, 1);
  assert.deepEqual(twice, once);
  // Another command does not bring the dismissed notice back.
  const after = complete(twice, 2);
  assert.deepEqual(after.notices, [{ match_id: `${SID}-3`, court_number: 2 }]);
});

test('notices: at most two shown, next one fills in after a dismiss', () => {
  const state = start(16, 4);
  assert.equal(state.notices.length, 4);
  assert.equal(NOTICE_DISPLAY_LIMIT, 2);
  assert.deepEqual(visibleNotices(state).map((n) => n.court_number), [1, 2]);
  const next = applyCommand(state, { action: 'dismiss_notice', session_id: SID, match_id: `${SID}-1` }, 1);
  assert.deepEqual(visibleNotices(next).map((n) => n.court_number), [2, 3]);
  assert.deepEqual(visibleNotices(null), []);
});

test('notices: kept in numeric match_id order past match 9 (not string order)', () => {
  let state = start(20, 4);
  for (let round = 0; round < 4; round++) {
    for (const n of [1, 2, 3, 4]) state = complete(state, n, round * 10 + n);
  }
  const serials = state.notices.map((n) => serial(n.match_id));
  assert.ok(serials.some((s) => s >= 10), `expected two-digit match numbers, got ${serials}`);
  assert.deepEqual(serials, [...serials].sort((a, b) => a - b));
  const onCourts = state.courts.filter((c) => c.match).map((c) => serial(c.match.match_id)).sort((a, b) => a - b);
  assert.deepEqual(serials, onCourts, 'without dismissals every active match has a notice');
});

test('seed identity: same state + command + seed gives identical results (client == server)', () => {
  const run = () => {
    let state = start(14, 3, 4242);
    state = complete(state, 2, 17);
    const { match } = courtOf(state, 1);
    state = applyCommand(state, {
      action: 'rematch', session_id: SID, court_number: 1, match_id: match.match_id,
      expected: { team_a: match.team_a, team_b: match.team_b }, payload: { method: 'random' },
    }, 31337);
    return state;
  };
  assert.deepEqual(run(), run());
});

test('seed identity: wrapper uses the matching port unchanged (complete == changeSession_)', () => {
  const state = start(12, 2, 5);
  const command = {
    session_id: SID, action: 'complete', court_number: 1, match_id: courtOf(state, 1).match.match_id,
    payload: { confirmed: true },
  };
  const { session_id, notices, ...matching } = structuredClone(state);
  const direct = changeSession_(SID, matching, command, undefined, seededRandom(123));
  const { session_id: _s, notices: _n, ...wrapped } = applyCommand(state, command, 123);
  assert.deepEqual(wrapped, direct);
});

test('seed identity: different seeds can produce different draws', () => {
  const draws = new Set([1, 2, 3, 4, 5].map((seed) => JSON.stringify(start(12, 2, seed).courts)));
  assert.ok(draws.size > 1);
});

test('does not mutate the input state or command', () => {
  const state = start(12, 2);
  const snapshot = structuredClone(state);
  const command = {
    action: 'complete', session_id: SID, court_number: 1, match_id: `${SID}-1`, payload: { confirmed: true },
  };
  const commandSnapshot = structuredClone(command);
  const next = applyCommand(state, command, 1);
  assert.notEqual(next, state);
  assert.deepEqual(state, snapshot);
  assert.deepEqual(command, commandSnapshot);
});

test('rejects unknown commands, a missing session, and a stale session id', () => {
  const state = start();
  rejects(() => applyCommand(state, { action: 'explode', session_id: SID }, 1));
  rejects(() => applyCommand(null, { action: 'join', session_id: SID, player_id: 'P01', player: player(1) }, 1), true);
  rejects(() => applyCommand(state, { action: 'join', session_id: SID2, player_id: 'P13', player: player(13) }, 1), true);
  rejects(() => applyCommand(state, {
    action: 'complete', session_id: SID, court_number: 1, match_id: `${SID}-99`, payload: { confirmed: true },
  }, 1), true);
});

const poolRematch = (state, n, seed) => {
  const { match } = courtOf(state, n);
  return applyCommand(state, {
    action: 'rematch', session_id: SID, court_number: n, match_id: match.match_id,
    expected: { team_a: match.team_a, team_b: match.team_b }, payload: { method: 'random_pool' },
  }, seed);
};

test('rematch random_pool: deterministic per seed, draws from court + waiting, keeps queue invariants', () => {
  const state = start(14, 2);
  assert.deepEqual(poolRematch(state, 1, 5), poolRematch(state, 1, 5));
  let changedSomeSeed = false;
  for (let seed = 1; seed <= 40; seed++) {
    const next = poolRematch(state, 1, seed); // applyCommand validates queue == waiting ids, no dups
    const before = courtOf(state, 1).match;
    const after = courtOf(next, 1).match;
    assert.equal(after.match_id, before.match_id);
    const pool = new Set([...before.selection_order, ...state.queue]);
    const playing = [...after.team_a, ...after.team_b];
    assert.equal(new Set(playing).size, 4);
    assert.ok(playing.every((id) => pool.has(id)));
    for (const id of playing) assert.equal(next.participants.find((p) => p.player_id === id).status, 'playing');
    const out = before.selection_order.filter((id) => !playing.includes(id));
    const incoming = playing.filter((id) => !before.selection_order.includes(id));
    if (out.length) changedSomeSeed = true;
    for (const id of out) {
      const p = next.participants.find((entry) => entry.player_id === id);
      assert.equal(p.status, 'waiting');
      assert.equal(p.pending_status, null);
    }
    // Displaced players take the incoming players' queue slots; everyone else keeps their order.
    const slots = state.queue.map((id, i) => (incoming.includes(id) ? i : -1)).filter((i) => i >= 0);
    state.queue.forEach((id, i) => { if (!slots.includes(i)) assert.equal(next.queue[i], id); });
    assert.deepEqual(new Set(slots.map((i) => next.queue[i])), new Set(out));
    assert.equal(next.queue.length, state.queue.length);
    assert.deepEqual(courtOf(next, 2), courtOf(state, 2));
  }
  assert.ok(changedSomeSeed);
});

test('rematch random_pool: with no waiting players it only reshuffles the same four', () => {
  const state = start(8, 2);
  assert.equal(state.queue.length, 0);
  const next = poolRematch(state, 1, 3);
  const after = courtOf(next, 1).match;
  assert.deepEqual(new Set([...after.team_a, ...after.team_b]), new Set(courtOf(state, 1).match.selection_order));
  assert.deepEqual(next.queue, []);
});

test('rematch random_pool: stale expected teams are rejected', () => {
  const state = start(12, 2);
  const { match } = courtOf(state, 1);
  rejects(() => applyCommand(state, {
    action: 'rematch', session_id: SID, court_number: 1, match_id: match.match_id,
    expected: { team_a: match.team_b, team_b: match.team_a }, payload: { method: 'random_pool' },
  }, 1), true);
});
