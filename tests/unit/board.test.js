import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutModeForCourts, courtAspect, courtCssVars } from '../../public/js/layout.js';
import { diffBoard } from '../../public/js/board-diff.js';
import { courtModel, participantModel } from '../../public/js/court-view.js';
import { applyCommand } from '../../shared/session-commands.js';

const SID = '22222222-2222-4222-8222-222222222222';
const player = (i) => ({
  player_id: `P${String(i).padStart(2, '0')}`,
  name: `선수${i}`,
  experience_months: (i * 37) % 200,
  gender: i % 3 === 0 ? 'female' : 'male',
  is_active: true,
});
const started = applyCommand(null, {
  action: 'start_session',
  session_id: SID,
  attendance: Array.from({ length: 10 }, (_, i) => ({ ...player(i + 1), status: 'waiting' })),
  court_count: 2,
  mode: 'balanced_random',
}, 7);
const clone = (value) => structuredClone(value);
const EMPTY_DIFF = { courts: [], participants: [], notices: { added: [], removed: [] } };

// --- layout ---

test('layout: 1 and 4 courts use the fixed top area', () => {
  assert.equal(layoutModeForCourts(1), 'fixed-top');
  assert.equal(layoutModeForCourts(4), 'fixed-top');
});

test('layout: 5 and 8 courts use the 50:50 split', () => {
  assert.equal(layoutModeForCourts(5), 'split');
  assert.equal(layoutModeForCourts(8), 'split');
});

test('layout: court aspect is the real 13.4 x 6.1 badminton court', () => {
  const aspect = courtAspect();
  assert.equal(aspect.width, 13.4);
  assert.equal(aspect.height, 6.1);
  assert.equal(aspect.ratio, 13.4 / 6.1);
});

test('layout: court CSS variables keep the ratio for any width', () => {
  assert.deepEqual(courtCssVars(268), {
    '--court-aspect': '13.4 / 6.1',
    '--court-width': '268px',
    '--court-height': '122px',
  });
  const vars = courtCssVars(200);
  const height = Number.parseFloat(vars['--court-height']);
  assert.ok(Math.abs(200 / height - 13.4 / 6.1) < 0.01);
});

// --- diff ---

test('diff: identical state reports nothing', () => {
  assert.deepEqual(diffBoard(started, started), EMPTY_DIFF);
});

test('diff: deep copies with new references are not reported', () => {
  assert.deepEqual(diffBoard(started, clone(started)), EMPTY_DIFF);
});

test('diff: one changed court reports only that court_number', () => {
  const next = clone(started);
  next.courts[1].match.team_a.reverse();
  const diff = diffBoard(started, next);
  assert.deepEqual(diff.courts, [2]);
  assert.deepEqual(diff.participants, []);
});

test('diff: a completed match reports only its court, the players whose values changed, and the notice swap', () => {
  const court = started.courts[0];
  const next = applyCommand(started, {
    action: 'complete', session_id: SID, court_number: 1, match_id: court.match.match_id, payload: { confirmed: true },
  }, 9);
  const diff = diffBoard(started, next);
  assert.deepEqual(diff.courts, [1]);
  const before = new Map(started.participants.map((p) => [p.player_id, p]));
  const expected = next.participants
    .filter((p) => JSON.stringify(p) !== JSON.stringify(before.get(p.player_id)))
    .map((p) => p.player_id);
  assert.deepEqual([...diff.participants].sort(), expected.sort());
  assert.deepEqual(diff.notices.removed, [{ match_id: court.match.match_id, court_number: 1 }]);
  assert.deepEqual(diff.notices.added, [{ match_id: next.courts[0].match.match_id, court_number: 1 }]);
});

test('diff: a participant status change reports only that player_id', () => {
  const next = clone(started);
  const waiting = next.participants.find((p) => p.status === 'waiting');
  waiting.status = 'resting';
  const diff = diffBoard(started, next);
  assert.deepEqual(diff.participants, [waiting.player_id]);
  assert.deepEqual(diff.courts, []);
});

test('diff: notice removal and addition are reported separately', () => {
  const removedNotice = started.notices[0];
  const addedNotice = { match_id: `${SID}-99`, court_number: 3 };
  const next = { ...clone(started), notices: [...started.notices.slice(1), addedNotice] };
  const diff = diffBoard(started, next);
  assert.deepEqual(diff.notices.removed, [removedNotice]);
  assert.deepEqual(diff.notices.added, [addedNotice]);
});

test('diff: from no session, every court, participant and notice is new', () => {
  const diff = diffBoard(null, started);
  assert.equal(diff.courts.length, started.courts.length);
  assert.equal(diff.participants.length, started.participants.length);
  assert.deepEqual(diff.notices, { added: started.notices, removed: [] });
});

// --- court view ---

const byId = new Map(started.participants.map((p) => [p.player_id, p]));

test('court view: empty enabled court', () => {
  const model = courtModel({ court_number: 3, status: 'enabled', match: null }, byId);
  assert.deepEqual(model, {
    courtNumber: 3,
    title: '3번 코트',
    status: 'enabled',
    statusLabel: '빈 코트',
    empty: true,
    teamA: [],
    teamB: [],
    selectionOrder: [],
  });
});

test('court view: occupied court shows team names and selection order', () => {
  const court = started.courts[0];
  const model = courtModel(court, byId);
  assert.equal(model.empty, false);
  assert.equal(model.statusLabel, '경기 중');
  assert.deepEqual(model.teamA, court.match.team_a.map((id) => byId.get(id).name));
  assert.deepEqual(model.teamB, court.match.team_b.map((id) => byId.get(id).name));
  assert.deepEqual(model.selectionOrder, court.match.selection_order);
});

test('court view: disabled court and participant labels', () => {
  assert.equal(courtModel({ court_number: 8, status: 'disabled', match: null }, byId).statusLabel, '사용 안 함');
  assert.deepEqual(participantModel({ player_id: 'P01', name: '선수1', status: 'resting' }), {
    playerId: 'P01', name: '선수1', statusLabel: '휴식',
  });
});

test('version: generated public/shared/version.js carries package.json version', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const { APP_VERSION } = await import('../../public/shared/version.js');
  assert.equal(APP_VERSION, pkg.version);
});
