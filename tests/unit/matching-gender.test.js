// Rule added after v1: automatic pairing never makes 남복 vs 여복, in any mode or rematch method.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSession_, changeSession_ } from '../../shared/matching.js';
import { seededRandom } from '../../shared/seeded-random.js';

const SID = 'S1';
const player = (id, gender, months) => ({
  player_id: id, name: id, gender, experience_months: months, is_active: true, status: 'waiting',
});
const men = (state, team) => team.filter((id) => state.participants.find((p) => p.player_id === id).gender === 'male').length;
const split = (state, match) => [men(state, match.team_a), men(state, match.team_b)].sort().join('-');

// Experience is balanced exactly only by men vs women, so v1's balanced mode always chose it.
const four = [player('M1', 'male', 60), player('M2', 'male', 60), player('F1', 'female', 100), player('F2', 'female', 20)];

test('2 men + 2 women are always mixed doubles on both sides, in both modes', () => {
  for (const mode of ['balanced_random', 'random']) {
    const seen = new Set();
    for (let seed = 0; seed < 200; seed++) {
      const state = startSession_(SID, four, 1, mode, seededRandom(seed));
      const { match } = state.courts[0];
      assert.equal(split(state, match), '1-1', `${mode} seed ${seed}`);
      seen.add([match.team_a, match.team_b].map((t) => [...t].sort().join('')).sort().join('/'));
    }
    assert.equal(seen.size, 2, 'both mixed pairings still occur');
  }
});

test('every automatic rematch method keeps the rule; a manual choice is not blocked', () => {
  const eight = [...four, player('M3', 'male', 5), player('M4', 'male', 90), player('F3', 'female', 5), player('F4', 'female', 90)];
  const rematch = (state, payload, seed) => {
    const { match } = state.courts[0];
    return changeSession_(SID, structuredClone(state), {
      session_id: SID, action: 'rematch', court_number: 1, match_id: match.match_id,
      expected: { team_a: match.team_a, team_b: match.team_b }, payload,
    }, undefined, seededRandom(seed));
  };
  for (let seed = 0; seed < 200; seed++) {
    const state = startSession_(SID, eight, 1, 'random', seededRandom(seed));
    for (const method of ['current', 'random', 'random_pool']) {
      const next = rematch(state, { method }, seed + 1);
      assert.notEqual(split(next, next.courts[0].match), '0-2', `${method} seed ${seed}`);
    }
  }
  const manual = rematch(startSession_(SID, four, 1, 'random', seededRandom(1)),
    { method: 'manual', replacements: [], team_a: ['M1', 'M2'], team_b: ['F1', 'F2'] }, 1);
  assert.equal(split(manual, manual.courts[0].match), '0-2');
});

test('uneven or single-gender courts still get a match', () => {
  for (const genders of ['MMMM', 'FFFF', 'MMMF', 'MFFF']) {
    const players = [...genders].map((g, i) => player(`P${i}`, g === 'M' ? 'male' : 'female', i * 10));
    for (const mode of ['balanced_random', 'random']) {
      assert.ok(startSession_(SID, players, 1, mode, seededRandom(3)).courts[0].match);
    }
  }
});
