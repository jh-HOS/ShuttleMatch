import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDirectCreate, planDirectUpdate } from '../../shared/direct-plan.js';

// PRD 4.3.6 직접 등록·수정 계획 (순수 함수).
const NOW = new Date('2026-12-16T03:00:00Z'); // Asia/Seoul 2026-12-16
const ID_KIM = '22222222-2222-4222-8222-222222222222';
const ID_LEE = '44444444-4444-4444-8444-444444444444';

const player = (over) => ({
  id: ID_KIM, base_name: '김민수', suffix: '', gender: '남', experience_months: 30, grade: 'B',
  registered_on: '2026-01-02', deleted_at: null, ...over,
});
const kim = player({});

const form = (over) => ({
  name: '', gender: '', years: '', months: '', grade: '', registered_on: '', ...over,
});

// --- create ---

test('create: new name, blanks -> 0 months, no grade, registered today (Seoul)', () => {
  const plan = planDirectCreate([], form({ name: '이영희', gender: '여' }), {}, NOW);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.op, {
    op: 'insert', row: 1, ref: 'new:1', base_name: '이영희', suffix: '', gender: '여',
    experience_months: 0, grade: null, registered_on: '2026-12-16',
  });
  assert.equal(plan.displayName, '이영희');
  assert.equal(plan.autoAssigned, false);
  assert.deepEqual(plan.sameProfile, []);
});

test('create: years/months merge into months and explicit date/grade are kept', () => {
  const plan = planDirectCreate([], form({
    name: '박지성', gender: '남', years: '1', months: '6', grade: 'C', registered_on: '2026-03-04',
  }), {}, NOW);
  assert.equal(plan.op.experience_months, 18);
  assert.equal(plan.op.grade, 'C');
  assert.equal(plan.op.registered_on, '2026-03-04');
});

test('create: same profile as an active player -> same_profile_exists with candidates (no op)', () => {
  const plan = planDirectCreate([kim], form({ name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02' }), {}, NOW);
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'same_profile_exists');
  assert.deepEqual(plan.candidates, [kim]);
});

test('create: profile comparison ignores blank years/date (only entered items are compared)', () => {
  const plan = planDirectCreate([kim], form({ name: '김민수', gender: '남', grade: 'B' }), {}, NOW);
  assert.equal(plan.code, 'same_profile_exists');
});

test('create: forceNew on a same-profile player -> new suffixed player, sameProfile reported', () => {
  const plan = planDirectCreate([kim], form({ name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02' }), { forceNew: true }, NOW);
  assert.equal(plan.ok, true);
  assert.equal(plan.op.suffix, 'A');
  assert.equal(plan.displayName, '김민수A');
  assert.equal(plan.autoAssigned, true);
  assert.deepEqual(plan.sameProfile, [kim]);
});

test('create: same name, different profile -> no prompt, suffix assigned automatically', () => {
  const plan = planDirectCreate([kim], form({ name: '김민수', gender: '여' }), {}, NOW);
  assert.equal(plan.ok, true);
  assert.equal(plan.op.suffix, 'A');
  assert.equal(plan.autoAssigned, true);
  assert.deepEqual(plan.sameProfile, []);
});

test('create: deleted player is not a same-profile candidate', () => {
  const gone = player({ deleted_at: '2026-12-01T00:00:00Z' });
  const plan = planDirectCreate([gone], form({ name: '김민수', gender: '남', grade: 'B', years: '2', months: '6' }), {}, NOW);
  assert.equal(plan.ok, true);
});

test('create: invalid input -> invalid_player with field reasons', () => {
  const plan = planDirectCreate([], form({ name: '', gender: '?', grade: 'Z' }), {}, NOW);
  assert.equal(plan.code, 'invalid_player');
  assert.deepEqual(plan.errors.map((e) => e.field), ['이름', '성별', '급수']);
});

test('create: English name clash with a different profile -> name_taken', () => {
  const kimEn = player({ base_name: 'Kim', id: ID_LEE });
  const plan = planDirectCreate([kimEn], form({ name: 'Kim', gender: '여' }), {}, NOW);
  assert.deepEqual(plan, { ok: false, code: 'name_taken' });
});

test('create: all 26 suffixes in use -> suffix_exhausted', () => {
  const roster = [
    player({ id: ID_KIM, suffix: '' }),
    ...Array.from({ length: 26 }, (_, i) => player({ id: `id-${i}`, suffix: String.fromCharCode(65 + i), gender: '여' })),
  ];
  const plan = planDirectCreate(roster, form({ name: '김민수', gender: '남', grade: 'C' }), {}, NOW);
  assert.deepEqual(plan, { ok: false, code: 'suffix_exhausted' });
});

// --- update ---

const same = form({ name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02' });

test('update: identical values -> unchanged, no op', () => {
  const plan = planDirectUpdate([kim], ID_KIM, same, NOW);
  assert.deepEqual(plan, { ok: true, unchanged: true, displayName: '김민수' });
});

test('update: grade blank clears the grade (direct edit, unlike CSV)', () => {
  const plan = planDirectUpdate([kim], ID_KIM, { ...same, grade: '' }, NOW);
  assert.deepEqual(plan.op, { op: 'update', row: 1, id: ID_KIM, changes: { grade: null } });
});

test('update: blank years/months and date keep the stored values', () => {
  const plan = planDirectUpdate([kim], ID_KIM, { ...same, years: '', months: '', registered_on: '', gender: '여' }, NOW);
  assert.deepEqual(plan.op.changes, { gender: '여' });
});

test('update: renaming with a suffix splits base and suffix (김민수(주장) keeps base only)', () => {
  const plan = planDirectUpdate([kim], ID_KIM, { ...same, name: '김민수B' }, NOW);
  assert.deepEqual(plan.op.changes, { suffix: 'B' });
  assert.equal(plan.displayName, '김민수B');
  const paren = planDirectUpdate([kim], ID_KIM, { ...same, name: '김민수(주장)' }, NOW);
  assert.deepEqual(paren.op.changes, { base_name: '김민수(주장)' });
});

test('update: new display name that another active player has -> name_taken', () => {
  const other = player({ id: ID_LEE, base_name: '이영희' });
  const plan = planDirectUpdate([kim, other], ID_KIM, { ...same, name: '이영희' }, NOW);
  assert.deepEqual(plan, { ok: false, code: 'name_taken' });
});

test('update: unknown or deleted player -> player_not_found', () => {
  assert.deepEqual(planDirectUpdate([kim], ID_LEE, same, NOW), { ok: false, code: 'player_not_found' });
  const gone = player({ deleted_at: '2026-12-01T00:00:00Z' });
  assert.deepEqual(planDirectUpdate([gone], ID_KIM, same, NOW), { ok: false, code: 'player_not_found' });
});

test('update: invalid input -> invalid_player', () => {
  const plan = planDirectUpdate([kim], ID_KIM, { ...same, gender: '' }, NOW);
  assert.equal(plan.code, 'invalid_player');
  assert.equal(plan.errors[0].field, '성별');
});
