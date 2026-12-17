// Characterization tests: the ES module port (shared/matching.js) must reproduce the original
// v1 Matching.gs exactly (same state, same thrown errors) for the same inputs and seeded random.
// Excluded on purpose: 'closing' session-status paths. v1 never produces 'closing' from any
// command (close goes straight to 'closed'); the port removes that status (PRD 4.2.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadV1Matching } from '../fixtures/load-v1-matching.js';
import * as port from '../../shared/matching.js';
import { seededRandom } from '../../shared/seeded-random.js';

const v1 = loadV1Matching();
const SESSION = 'S1';
const clone = (value) => JSON.parse(JSON.stringify(value));

// Runs fn and returns a main-realm snapshot of the outcome (vm objects are JSON round-tripped).
function capture(fn) {
  try {
    return { ok: clone(fn()) };
  } catch (error) {
    return {
      error: {
        type: error.constructor.name,
        message: error.message,
        refreshRequired: error.refreshRequired,
      },
    };
  }
}

function runBoth(call, seed) {
  const a = call(v1, seededRandom(seed));
  const b = call(port, seededRandom(seed));
  return { v1: a, port: b };
}

// Deterministic roster generator driven by its own seeded random.
function makeRoster(count, seed, { femaleRatio = 0.5, months = 'mixed', extra = false } = {}) {
  const random = seededRandom(seed);
  const pick = (n) => Math.floor(random() * n);
  // Extra fields use their own random so they never shift the core fields.
  const extraRandom = seededRandom((seed ^ 0xA5A5A5A5) >>> 0);
  const extraPick = (n) => Math.floor(extraRandom() * n);
  return Array.from({ length: count }, (_, i) => {
    let experience;
    if (months === 'same') experience = 24;
    else if (months === 'zero') experience = 0;
    else if (months === 'huge') experience = Number.MAX_SAFE_INTEGER - pick(5);
    else if (months === 'bimodal') experience = random() < 0.5 ? pick(6) : 120 + pick(240);
    else experience = pick(300);
    const player = {
      player_id: `P${String(i + 1).padStart(3, '0')}`,
      name: `선수${i + 1}`,
      experience_months: experience,
      gender: random() < femaleRatio ? 'female' : 'male',
      is_active: true,
    };
    if (extra) {
      Object.assign(player, {
        grade: ['S', 'A', 'B', 'C', 'D', '초심'][extraPick(6)],
        registered_on: `2026-${String(1 + extraPick(12)).padStart(2, '0')}-${String(1 + extraPick(28)).padStart(2, '0')}`,
        base_name: `선수${i + 1}`,
        suffix: extraRandom() < 0.3 ? String.fromCharCode(65 + extraPick(3)) : '',
      });
    }
    return player;
  });
}

function attendees(roster, restingRatio, seed) {
  const random = seededRandom(seed);
  return roster.map((player) => ({ ...player, status: random() < restingRatio ? 'resting' : 'waiting' }));
}

function start(players, courts, mode, seed) {
  return runBoth((impl, random) => capture(() => impl.startSession_(SESSION, clone(players), courts, mode, random)), seed);
}

function change(state, command, rosterPlayer, seed) {
  return runBoth((impl, random) => {
    const working = clone(state);
    const result = capture(() => impl.changeSession_(SESSION, working, clone(command), rosterPlayer && clone(rosterPlayer), random));
    // Also compare partial mutations left behind when a command throws.
    return { result, after: clone(working) };
  }, seed);
}

// ---------- random command generator (driven by state observed from the port) ----------
function generateCommand(state, roster, rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const chance = (p) => rnd() < p;
  const courtsWithMatch = state.courts.filter((court) => court.match);
  const base = { session_id: chance(0.02) ? 'OTHER' : SESSION };
  const roll = rnd();

  if (roll < 0.12) {
    const outsiders = roster.filter((p) => !state.participants.some((q) => q.player_id === p.player_id));
    let rosterPlayer = chance(0.85) && outsiders.length ? pick(outsiders) : pick(roster);
    if (chance(0.05)) rosterPlayer = { ...rosterPlayer, is_active: false };
    const player_id = chance(0.03) ? 'NOPE' : rosterPlayer.player_id;
    return { command: { ...base, action: 'join', player_id }, rosterPlayer };
  }
  if (roll < 0.30) {
    if (!state.participants.length) return { command: { ...base, action: 'set_status', player_id: 'NOPE' } };
    const player = pick(state.participants);
    const expectedStatus = chance(0.9) ? player.status : pick(['waiting', 'resting', 'left', 'playing']);
    return {
      command: {
        ...base, action: 'set_status', player_id: player.player_id,
        expected: { status: expectedStatus },
        payload: { status: pick(['waiting', 'resting', 'left', 'left', 'waiting', 'playing']) },
      },
    };
  }
  if (roll < 0.40 && courtsWithMatch.length) {
    const court = pick(courtsWithMatch);
    const id = chance(0.95) ? pick(court.match.selection_order) : pick(state.participants).player_id;
    const player = state.participants.find((p) => p.player_id === id);
    return {
      command: {
        ...base, action: 'schedule_status', player_id: id, court_number: court.court_number,
        match_id: chance(0.95) ? court.match.match_id : `${SESSION}-999`,
        expected: { pending_status: chance(0.9) ? player.pending_status : pick([null, 'resting', 'left']) },
        payload: { status: pick(['resting', 'left', 'waiting']) },
      },
    };
  }
  if (roll < 0.62 && courtsWithMatch.length) {
    const court = pick(courtsWithMatch);
    return {
      command: {
        ...base, action: 'complete', court_number: court.court_number,
        match_id: chance(0.95) ? court.match.match_id : `${SESSION}-999`,
        payload: { confirmed: chance(0.95) },
      },
    };
  }
  if (roll < 0.70 && courtsWithMatch.length) {
    const court = pick(courtsWithMatch);
    return {
      command: {
        ...base, action: 'leave_match', player_id: pick(court.match.selection_order),
        court_number: court.court_number, match_id: court.match.match_id,
        payload: { status: pick(['resting', 'left', 'waiting']) },
      },
    };
  }
  if (roll < 0.84 && courtsWithMatch.length) {
    const court = pick(courtsWithMatch);
    const match = court.match;
    const stale = chance(0.05);
    const expected = {
      team_a: stale ? [...match.team_a].reverse() : [...match.team_a],
      team_b: [...match.team_b],
    };
    const method = pick(['current', 'random', 'manual', 'manual', 'bogus']);
    const payload = { method };
    if (method === 'manual') {
      const outgoing = [...match.selection_order].sort(() => rnd() - 0.5);
      const incoming = [...state.queue].sort(() => rnd() - 0.5);
      const n = Math.min(Math.floor(rnd() * 5), incoming.length);
      payload.replacements = Array.from({ length: n }, (_, i) => ({ outgoing_id: outgoing[i], incoming_id: incoming[i] }));
      if (chance(0.05) && payload.replacements.length) payload.replacements.push({ ...payload.replacements[0] });
      if (chance(0.05)) payload.replacements.push({ outgoing_id: 'NOPE', incoming_id: 'NOPE2' });
      const swap = new Map(payload.replacements.map((r) => [r.outgoing_id, r.incoming_id]));
      const selection = match.selection_order.map((id) => swap.get(id) ?? id).sort(() => rnd() - 0.5);
      payload.team_a = selection.slice(0, 2);
      payload.team_b = chance(0.95) ? selection.slice(2, 4) : selection.slice(1, 3);
    }
    return {
      command: { ...base, action: 'rematch', court_number: court.court_number, match_id: match.match_id, expected, payload },
    };
  }
  if (roll < 0.95) {
    const stale = chance(0.05);
    return {
      command: {
        ...base, action: 'settings',
        expected: { target_court_count: state.target_court_count + (stale ? 1 : 0), matching_mode: state.matching_mode },
        payload: {
          target_court_count: chance(0.95) ? 1 + Math.floor(rnd() * 8) : pick([0, 9, 2.5, '3']),
          matching_mode: chance(0.95) ? pick(['balanced_random', 'random']) : 'skill',
        },
      },
    };
  }
  if (roll < 0.975) {
    return { command: { ...base, action: pick(['close', 'close', 'unknown_action']), expected: { status: state.status }, payload: { confirmed: chance(0.7) } } };
  }
  // Stale court/match reference on any match-bound action.
  return {
    command: {
      ...base, action: pick(['complete', 'rematch', 'leave_match', 'schedule_status']),
      court_number: 1 + Math.floor(rnd() * 8), match_id: `${SESSION}-0`, payload: { confirmed: true },
    },
  };
}

// ---------- tests ----------
test('startSession_ matches v1 across sizes, courts, modes, gender ratios and experience distributions', () => {
  let scenarios = 0;
  for (const size of [0, 1, 3, 4, 5, 8, 12, 40]) {
    for (let courts = 1; courts <= 8; courts++) {
      for (const mode of ['balanced_random', 'random']) {
        for (const [femaleRatio, months, restingRatio] of [[0.5, 'mixed', 0], [0, 'same', 0.1], [1, 'bimodal', 0.3], [0.25, 'zero', 0], [0.75, 'huge', 0.2]]) {
          const seed = (size * 7919 + courts * 104729 + scenarios) >>> 0;
          const players = attendees(makeRoster(size, seed, { femaleRatio, months }), restingRatio, seed + 1);
          const out = start(players, courts, mode, seed + 2);
          assert.deepEqual(out.port, out.v1, `start size=${size} courts=${courts} mode=${mode} months=${months}`);
          assert.ok(out.port.ok, 'valid start should succeed');
          scenarios++;
        }
      }
    }
  }
  assert.equal(scenarios, 8 * 8 * 2 * 5);
});

test('startSession_ invalid inputs throw the same errors as v1', () => {
  const players = attendees(makeRoster(8, 1), 0, 2);
  const cases = [
    [players, 0, 'random'], [players, 9, 'random'], [players, 2.5, 'random'], [players, 2, 'skill'],
    [makeRoster(41, 3).map((p) => ({ ...p, status: 'waiting' })), 2, 'random'],
    [[...players, players[0]], 2, 'random'],
    [players.map((p, i) => (i === 0 ? { ...p, is_active: false } : p)), 2, 'random'],
    [players.map((p, i) => (i === 0 ? { ...p, status: 'playing' } : p)), 2, 'random'],
    [players.map((p, i) => (i === 0 ? { ...p, gender: 'other' } : p)), 2, 'random'],
    [players.map((p, i) => (i === 0 ? { ...p, experience_months: -1 } : p)), 2, 'random'],
    [players.map((p, i) => (i === 0 ? { ...p, name: '  ' } : p)), 2, 'random'],
    [null, 2, 'random'],
  ];
  for (const [input, courts, mode] of cases) {
    const out = start(input, courts, mode, 42);
    assert.ok(out.v1.error, 'v1 should reject');
    assert.deepEqual(out.port, out.v1);
  }
});

test('hand-written edge cases match v1', () => {
  const roster = makeRoster(12, 77, { months: 'bimodal' });
  const checkSeq = (initial, steps) => {
    let state = initial;
    for (const [command, rosterPlayer] of steps) {
      const out = change(state, command, rosterPlayer, 1234);
      assert.deepEqual(out.port, out.v1, JSON.stringify(command));
      if (out.port.result.ok) state = out.port.result.ok;
    }
    return state;
  };

  // 1 court, 6 waiting: complete triggers small-group mix (keep first two, draw two).
  const s1 = start(attendees(roster.slice(0, 6), 0, 1), 1, 'balanced_random', 5);
  assert.deepEqual(s1.port, s1.v1);
  const m1 = s1.port.ok.courts[0].match;
  checkSeq(s1.port.ok, [
    [{ session_id: SESSION, action: 'schedule_status', player_id: m1.selection_order[0], court_number: 1, match_id: m1.match_id, expected: { pending_status: null }, payload: { status: 'left' } }],
    [{ session_id: SESSION, action: 'complete', court_number: 1, match_id: m1.match_id, payload: { confirmed: true } }],
  ]);

  // Settings shrink with active matches -> retiring courts, then complete retires them.
  const s2 = start(attendees(roster, 0, 2), 3, 'random', 9);
  assert.deepEqual(s2.port, s2.v1);
  let state = checkSeq(s2.port.ok, [
    [{ session_id: SESSION, action: 'settings', expected: { target_court_count: 3, matching_mode: 'random' }, payload: { target_court_count: 1, matching_mode: 'balanced_random' } }],
  ]);
  assert.equal(state.courts[2].status, 'retiring');
  state = checkSeq(state, [
    [{ session_id: SESSION, action: 'complete', court_number: 3, match_id: state.courts[2].match.match_id, payload: { confirmed: true } }],
    [{ session_id: SESSION, action: 'settings', expected: { target_court_count: 1, matching_mode: 'balanced_random' }, payload: { target_court_count: 8, matching_mode: 'random' } }],
  ]);

  // Close then any further command is rejected identically.
  const closed = checkSeq(state, [
    [{ session_id: SESSION, action: 'close', expected: { status: 'active' }, payload: { confirmed: true } }],
    [{ session_id: SESSION, action: 'join', player_id: roster[0].player_id }, roster[0]],
    [{ session_id: SESSION, action: 'close', expected: { status: 'closed' }, payload: { confirmed: true } }],
  ]);
  assert.equal(closed.status, 'closed');

  // Join up to the 40-player limit and one over.
  const big = makeRoster(41, 8);
  let s = start(attendees(big.slice(0, 39), 0, 3), 8, 'balanced_random', 4).port.ok;
  s = checkSeq(s, [
    [{ session_id: SESSION, action: 'join', player_id: big[39].player_id }, big[39]],
    [{ session_id: SESSION, action: 'join', player_id: big[40].player_id }, big[40]],
  ]);
  assert.equal(s.participants.length, 40);

  // Huge experience months (precision path in chooseTeams_).
  const huge = start(attendees(makeRoster(4, 11, { months: 'huge' }), 0, 1), 1, 'balanced_random', 3);
  assert.deepEqual(huge.port, huge.v1);
});

test('~200+ seeded randomized command sequences match v1 state and errors', () => {
  let sequences = 0;
  let commands = 0;
  let errors = 0;
  const actionCounts = {};
  for (let seq = 0; seq < 240; seq++) {
    const rnd = seededRandom((seq * 2654435761) >>> 0);
    const size = [4, 8, 12, 40, 6, 20][seq % 6];
    const roster = makeRoster(Math.min(size + 6, 46), seq + 1000, {
      femaleRatio: [0, 0.3, 0.5, 0.8, 1][seq % 5],
      months: ['mixed', 'same', 'bimodal', 'zero', 'mixed', 'huge'][seq % 6],
    });
    const courts = 1 + (seq % 8);
    const mode = seq % 2 ? 'random' : 'balanced_random';
    const started = start(attendees(roster.slice(0, size), (seq % 4) * 0.1, seq), courts, mode, seq + 7);
    assert.deepEqual(started.port, started.v1, `seq ${seq} start`);
    let state = started.port.ok;

    const length = 30 + (seq % 40);
    for (let step = 0; step < length; step++) {
      const { command, rosterPlayer } = generateCommand(state, roster, rnd);
      const seed = Math.floor(rnd() * 0x100000000);
      const out = change(state, command, rosterPlayer, seed);
      assert.deepEqual(out.port, out.v1, `seq ${seq} step ${step} ${JSON.stringify(command)}`);
      actionCounts[command.action] = (actionCounts[command.action] ?? 0) + 1;
      commands++;
      if (out.port.result.ok) state = out.port.result.ok;
      else errors++;
    }
    sequences++;
  }
  assert.equal(sequences, 240);
  for (const action of ['join', 'set_status', 'schedule_status', 'complete', 'leave_match', 'rematch', 'settings', 'close']) {
    assert.ok(actionCounts[action] > 0, `action ${action} exercised`);
  }
  assert.ok(errors > 0 && errors < commands, 'mix of accepted and rejected commands');
});

test('extra roster fields (grade, registered_on, base_name, suffix) do not change assignment', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const size = [4, 8, 12, 39][seed % 4]; // 39 so the extra join stays within the 40 limit
    const plain = makeRoster(size + 1, seed);
    const extra = makeRoster(size + 1, seed, { extra: true });
    assert.ok('grade' in extra[0] && 'registered_on' in extra[0] && 'base_name' in extra[0] && 'suffix' in extra[0]);
    const courts = 1 + (seed % 8);
    const mode = seed % 2 ? 'random' : 'balanced_random';
    for (const impl of [port, v1]) {
      const a = clone(impl.startSession_(SESSION, attendees(plain.slice(0, size), 0.1, seed), courts, mode, seededRandom(seed)));
      const b = clone(impl.startSession_(SESSION, attendees(extra.slice(0, size), 0.1, seed), courts, mode, seededRandom(seed)));
      assert.deepEqual(b, a);
      const join = (roster, state) => clone(impl.changeSession_(SESSION, clone(state),
        { session_id: SESSION, action: 'join', player_id: roster[size].player_id }, roster[size], seededRandom(seed + 1)));
      assert.deepEqual(join(extra, a), join(plain, a));
    }
  }
});

test('client and server runs with the same seed produce identical state (determinism)', () => {
  for (let i = 0; i < 50; i++) {
    const seed = (i * 4294967291 + 17) >>> 0;
    const players = attendees(makeRoster(12 + i % 29, i), 0.1, i);
    const client = port.startSession_(SESSION, clone(players), 1 + (i % 8), i % 2 ? 'random' : 'balanced_random', seededRandom(seed));
    const server = port.startSession_(SESSION, clone(players), 1 + (i % 8), i % 2 ? 'random' : 'balanced_random', seededRandom(seed));
    assert.deepEqual(server, client);
    const match = client.courts[0].match;
    const command = { session_id: SESSION, action: 'complete', court_number: 1, match_id: match.match_id, payload: { confirmed: true } };
    const nextSeed = (seed ^ 0x9E3779B9) >>> 0;
    const c2 = port.changeSession_(SESSION, clone(client), command, undefined, seededRandom(nextSeed));
    const s2 = port.changeSession_(SESSION, clone(server), command, undefined, seededRandom(nextSeed));
    assert.deepEqual(s2, c2);
  }
});

test('seededRandom is deterministic, in [0,1), and validates uint32 seeds', () => {
  for (const seed of [0, 1, 42, 0x7FFFFFFF, 0xFFFFFFFF]) {
    const a = seededRandom(seed);
    const b = seededRandom(seed);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      assert.equal(x, b());
      assert.ok(x >= 0 && x < 1);
    }
  }
  const first = (seed) => Array.from({ length: 5 }, seededRandom(seed));
  assert.notDeepEqual(first(1), first(2));
  for (const bad of [-1, 0x100000000, 1.5, '1', NaN, undefined]) {
    assert.throws(() => seededRandom(bad), TypeError);
  }
});

test('documented diff: port rejects a stored closing state; v1 accepted it', () => {
  const state = start(attendees(makeRoster(8, 5), 0, 1), 2, 'random', 2).port.ok;
  const closing = { ...clone(state), status: 'closing' };
  assert.doesNotThrow(() => v1.validateSession_(SESSION, clone(closing)));
  assert.throws(() => port.validateSession_(SESSION, clone(closing)), { message: '저장된 모임 상태에 오류가 있습니다.' });
  assert.ok(port.CommandError === port.CommandError_);
});
