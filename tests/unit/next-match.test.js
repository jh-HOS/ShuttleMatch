import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextMatchPlayers } from '../../public/js/court-view.js';
import { startSession_, changeSession_ } from '../../shared/matching.js';

const SID = '11111111-1111-4111-8111-111111111111';
const players = (n) => Array.from({ length: n }, (_, i) => ({
  player_id: `p${i}`, name: `선수${i}`, gender: 'male', experience_months: i, is_active: true, status: 'waiting',
}));
const completeCourt = (state, courtNumber, random) => {
  const next = structuredClone(state);
  const court = next.courts.find((c) => c.court_number === courtNumber);
  changeSession_(SID, next, {
    session_id: SID, action: 'complete', court_number: courtNumber, match_id: court.match.match_id, payload: { confirmed: true },
  }, null, random);
  return next.courts.find((c) => c.court_number === courtNumber).match.selection_order;
};

test('everyone marked 다음 경기 really plays the next match, for every size', () => {
  for (const courts of [1, 2, 3]) {
    for (let n = courts * 4; n <= courts * 4 + 9; n++) {
      const state = startSession_(SID, players(n), courts, 'random', () => 0.3);
      const marked = nextMatchPlayers(state);
      const waiting = n - courts * 4;
      assert.equal(marked.length, Math.min(waiting, courts === 1 && waiting <= 4 ? 2 : 4), `${courts}/${n}`);
      for (const r of [0, 0.3, 0.6, 0.99]) {
        const chosen = completeCourt(state, 1, () => r);
        for (const id of marked) assert.ok(chosen.includes(id), `${courts} courts, ${n} players, ${id}`);
      }
    }
  }
});

test('no marks without an active session', () => {
  assert.deepEqual(nextMatchPlayers(null), []);
  assert.deepEqual(nextMatchPlayers({ status: 'closed', queue: [], courts: [], participants: [] }), []);
});

test('one court: a player leaving after the match shrinks the draw', () => {
  const state = startSession_(SID, players(9), 1, 'random', () => 0.3); // 5 waiting: 9 after the match
  assert.equal(nextMatchPlayers(state).length, 4);
  const id = state.courts[0].match.selection_order[0];
  state.participants.find((p) => p.player_id === id).pending_status = 'left'; // 8 after the match
  assert.equal(nextMatchPlayers(state).length, 2);
});
