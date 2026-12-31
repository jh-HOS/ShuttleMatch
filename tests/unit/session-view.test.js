import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  screenForSession, sessionPlayer, startSessionArgs, rosterSessionAction, participantActions,
  courtActions, swapAction, manualTeamsAction, teamSwapAction, settingsAction, closeAction, dismissNoticeAction, CLOSE_CONFIRM_MESSAGE,
  badgeText, initialBadgeMode,
} from '../../public/js/session-view.js';
import { applyCommand } from '../../shared/session-commands.js';

const SID = '11111111-1111-4111-8111-111111111111';

const rosterPlayer = (i, extra = {}) => ({
  id: `P${String(i).padStart(2, '0')}`,
  base_name: `선수${i}`,
  suffix: '',
  gender: i % 3 === 0 ? '여' : '남',
  experience_months: (i * 37) % 200,
  grade: 'C',
  deleted_at: null,
  ...extra,
});
const roster = (count) => Array.from({ length: count }, (_, i) => rosterPlayer(i + 1));

const started = (count = 12, courts = 2) => {
  const players = roster(count);
  const { args } = startSessionArgs({
    sessionId: SID, roster: players, attendance: new Set(players.map((p) => p.id)), courtCount: courts, mode: 'balanced_random',
  });
  return applyCommand(null, { ...args, action: 'start_session' }, 7);
};
const run = (state, action, seed = 3) => applyCommand(state, { ...action.args, action: action.command }, seed);
const participant = (state, id) => state.participants.find((p) => p.player_id === id);
const firstCourt = (state) => state.courts.find((c) => c.match);

test('screen: active session -> board, none or closed -> prep (PRD 4.2)', () => {
  assert.equal(screenForSession(null), 'prep');
  assert.equal(screenForSession({ status: 'closed' }), 'prep');
  assert.equal(screenForSession({ status: 'active' }), 'board');
});

test('sessionPlayer maps a roster row to the matching player shape', () => {
  assert.deepEqual(sessionPlayer(rosterPlayer(3, { suffix: 'A' }), 'waiting'), {
    player_id: 'P03', name: '선수3A', experience_months: 111, gender: 'female', is_active: true, status: 'waiting',
  });
  assert.equal('status' in sessionPlayer(rosterPlayer(1)), false);
});

test('start: builds start_session args that applyCommand accepts', () => {
  const state = started(10, 2);
  assert.equal(state.status, 'active');
  assert.equal(state.participants.length, 10);
  assert.equal(state.courts.filter((c) => c.match).length, 2);
});

test('start: rejects empty, deleted-only, and over-40 attendance', () => {
  const base = { sessionId: SID, courtCount: 2, mode: 'random' };
  assert.equal(startSessionArgs({ ...base, roster: roster(3), attendance: new Set() }).ok, false);
  const deleted = [rosterPlayer(1, { deleted_at: '2026-01-01' })];
  assert.equal(startSessionArgs({ ...base, roster: deleted, attendance: new Set(['P01']) }).ok, false);
  const many = roster(41);
  const result = startSessionArgs({ ...base, roster: many, attendance: new Set(many.map((p) => p.id)) });
  assert.equal(result.ok, false);
  assert.match(result.message, /40명/);
});

test('roster join: only for players not in attendance; applyCommand adds them to the queue', () => {
  const players = roster(9);
  const state = started(8, 2);
  assert.equal(rosterSessionAction(state, players[0]), null);
  assert.equal(rosterSessionAction(null, players[8]), null);
  const join = rosterSessionAction(state, players[8]);
  assert.equal(join.command, 'join');
  const next = run(state, join);
  assert.equal(participant(next, 'P09').status, 'waiting');
  assert.ok(next.queue.includes('P09'));
});

test('participant actions follow v1 transitions and are accepted', () => {
  const state = started(12, 2);
  const waiting = state.participants.find((p) => p.status === 'waiting');
  const [rest, leave] = participantActions(state, waiting);
  assert.deepEqual([rest.label, leave.label], ['휴식', '귀가']);
  assert.ok(leave.confirm && leave.danger);
  const rested = run(state, rest);
  assert.equal(participant(rested, waiting.player_id).status, 'resting');
  assert.deepEqual(participantActions(rested, participant(rested, waiting.player_id)).map((a) => a.label), ['복귀', '귀가']);
  const left = run(state, leave);
  const back = participantActions(left, participant(left, waiting.player_id));
  assert.deepEqual(back.map((a) => a.label), ['참가']);
  assert.equal(participant(run(left, back[0]), waiting.player_id).status, 'waiting');
  const playing = state.participants.find((p) => p.status === 'playing');
  assert.deepEqual(participantActions(state, playing), []);
});

test('court actions: complete (confirm) and 대기자 포함 랜덤 are accepted', () => {
  const state = started(12, 2);
  const court = firstCourt(state);
  const [complete, pool] = courtActions(state, court);
  assert.equal(complete.command, 'complete');
  assert.ok(complete.confirm);
  const done = run(state, complete);
  assert.notEqual(done.courts.find((c) => c.court_number === court.court_number).match?.match_id, court.match.match_id);
  assert.equal(pool.label, '대기자 포함 랜덤');
  assert.equal(pool.args.payload.method, 'random_pool');
  assert.equal(run(state, pool).status, 'active');
  assert.equal(courtActions(state, court).length, 2);
  assert.deepEqual(courtActions(state, { court_number: 9, match: null }), []);
});

test('팀 직접 조정: explicit teams incl. waiting players; validation messages', () => {
  const state = started(12, 2);
  const court = firstCourt(state);
  const { team_a, team_b } = court.match;
  const [w1, w2] = state.queue;
  const picks = [w1, team_b[0], w2, team_a[0]];
  const result = manualTeamsAction(state, court, picks);
  assert.equal(result.ok, true);
  const next = run(state, result.action);
  const match = next.courts.find((c) => c.court_number === court.court_number).match;
  assert.deepEqual(match.team_a, [w1, team_b[0]]);
  assert.deepEqual(match.team_b, [w2, team_a[0]]);
  for (const out of [team_a[1], team_b[1]]) assert.equal(participant(next, out).status, 'waiting');
  // Displaced players take the queue slots of the players who came in.
  const out = court.match.selection_order.filter((id) => id === team_a[1] || id === team_b[1]);
  assert.deepEqual(next.queue.slice(0, 2), out);
  assert.deepEqual(next.queue.slice(2), state.queue.slice(2));

  const dup = manualTeamsAction(state, court, [team_a[0], team_a[0], team_b[0], team_b[1]]);
  assert.deepEqual(dup, { ok: false, message: '서로 다른 선수 4명을 골라 주세요.' });
  assert.equal(manualTeamsAction(state, court, [team_a[0], '', team_b[0], team_b[1]]).ok, false);
  const otherCourt = state.courts.find((c) => c.court_number !== court.court_number).match.team_a[0];
  assert.equal(manualTeamsAction(state, court, [otherCourt, team_a[1], ...team_b]).ok, false);
});

test('선수 조정: swap with an opposing player trades slots; same team is rejected', () => {
  const state = started(12, 2);
  const court = firstCourt(state);
  const { team_a, team_b } = court.match;
  const next = run(state, teamSwapAction(state, court, team_a[0], team_b[1]));
  const match = next.courts.find((c) => c.court_number === court.court_number).match;
  assert.deepEqual(match.team_a, [team_b[1], team_a[1]]);
  assert.deepEqual(match.team_b, [team_b[0], team_a[0]]);
  assert.deepEqual(next.queue, state.queue);
  assert.equal(teamSwapAction(state, court, team_a[0], team_a[1]), null);
});

test('swap: one court player for one waiting player keeps the team slot', () => {
  const state = started(12, 2);
  const court = firstCourt(state);
  const outgoing = court.match.team_b[1];
  const incoming = state.queue[0];
  const next = run(state, swapAction(state, court, outgoing, incoming));
  const match = next.courts.find((c) => c.court_number === court.court_number).match;
  assert.equal(match.team_b[1], incoming);
  assert.equal(participant(next, outgoing).status, 'waiting');
  assert.equal(swapAction(state, court, incoming, outgoing), null);
});

test('settings, dismiss_notice and close (confirm) are accepted', () => {
  const state = started(12, 2);
  const changed = run(state, settingsAction(state, 3, 'random'));
  assert.equal(changed.target_court_count, 3);
  assert.equal(changed.matching_mode, 'random');
  const notice = state.notices[0];
  const dismissed = run(state, dismissNoticeAction(state, notice));
  assert.equal(dismissed.notices.some((n) => n.match_id === notice.match_id), false);
  const close = closeAction(state);
  assert.equal(close.confirm, CLOSE_CONFIRM_MESSAGE);
  const closed = run(state, close);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.courts.some((c) => c.match), false);
  assert.equal(screenForSession(closed), 'prep');
});

test('badge next to a name shows grade, experience or nothing', () => {
  const player = rosterPlayer(1, { grade: 'B', experience_months: 29 });
  assert.equal(badgeText(player, 'grade'), 'B');
  assert.equal(badgeText(player, 'experience'), '2년 5개월');
  assert.equal(badgeText(player, 'none'), '');
  assert.equal(badgeText({ ...player, grade: null }, 'grade'), '');
  assert.equal(badgeText(undefined, 'experience'), '');
});

test('badge mode: saved choice wins, then the former hide setting, then grade', () => {
  assert.equal(initialBadgeMode('experience', '1'), 'experience');
  assert.equal(initialBadgeMode(null, '1'), 'none');
  assert.equal(initialBadgeMode(null, '0'), 'grade');
  assert.equal(initialBadgeMode('bogus', null), 'grade');
});
