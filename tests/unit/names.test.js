import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, displayName, isHangulName, nextSuffix, resolveNewName, usedSuffixes } from '../../shared/names.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-16T12:00:00Z');
const p = (id, base_name, suffix = '', extra = {}) => ({
  id, base_name, suffix, gender: '남', experience_months: 0, grade: null, registered_on: '2026-01-01', deleted_at: null, ...extra,
});

test('normalizeName: trim + invisible chars', () => {
  assert.deepEqual(normalizeName('  김민수 '), { base: '김민수', suffix: '', display: '김민수' });
  assert.equal(normalizeName('\u{FEFF}김\u{200B}민수\u{200D}').display, '김민수');
  assert.equal(normalizeName('\u{A0}김민수\u{A0}').display, '김민수');
  assert.equal(normalizeName('김민수\u0007').display, '김민수');
});

test('normalizeName: NFD (Mac) → NFC', () => {
  const nfd = '김민수A'.normalize('NFD');
  assert.notEqual(nfd, '김민수A');
  assert.deepEqual(normalizeName(nfd), { base: '김민수', suffix: 'A', display: '김민수A' });
});

test('normalizeName: Hangul trailing letter → uppercase suffix', () => {
  assert.deepEqual(normalizeName('김민수a'), { base: '김민수', suffix: 'A', display: '김민수A' });
  assert.deepEqual(normalizeName('김민수B'), { base: '김민수', suffix: 'B', display: '김민수B' });
  assert.deepEqual(normalizeName('김민수(주장)'), { base: '김민수(주장)', suffix: '', display: '김민수(주장)' });
  // 앞 글자가 알파벳·공백이면 접미사로 보지 않는다
  assert.equal(normalizeName('김민수ab').suffix, '');
  assert.equal(normalizeName('김민수 A').suffix, '');
});

test('normalizeName: English names keep last letter in base', () => {
  assert.deepEqual(normalizeName('JohnA'), { base: 'JohnA', suffix: '', display: 'JohnA' });
  assert.deepEqual(normalizeName('john b'), { base: 'john b', suffix: '', display: 'john b' });
});

test('displayName / isHangulName', () => {
  assert.equal(displayName('김민수', 'A'), '김민수A');
  assert.equal(displayName('김민수', ''), '김민수');
  assert.equal(isHangulName('김민수'), true);
  assert.equal(isHangulName('John'), false);
});

test('nextSuffix: first free letter, ignores empty suffix', () => {
  assert.deepEqual(nextSuffix('김민수', [p(1, '김민수')]), { ok: true, suffix: 'A' });
  assert.deepEqual(nextSuffix('김민수', [p(1, '김민수'), p(2, '김민수', 'A')]), { ok: true, suffix: 'B' });
  assert.deepEqual(nextSuffix('김민수', [p(1, '김민수'), p(2, '김민수', 'B')]), { ok: true, suffix: 'A' });
  assert.deepEqual(nextSuffix('김민수', [p(1, '이민수', 'A')]), { ok: true, suffix: 'A' });
});

test('nextSuffix: a deleted player suffix is free again right away (no reuse window)', () => {
  const del = (ms) => p(2, '김민수', 'A', { deleted_at: new Date(NOW.getTime() - ms).toISOString() });
  assert.equal(nextSuffix('김민수', [p(1, '김민수'), del(1)]).suffix, 'A');
  assert.equal(nextSuffix('김민수', [p(1, '김민수'), del(29 * DAY)]).suffix, 'A');
  assert.equal(nextSuffix('김민수', [p(1, '김민수'), del(31 * DAY)]).suffix, 'A');
  assert.deepEqual([...usedSuffixes('김민수', [del(1)])], []);
  // active A still blocks A
  assert.equal(nextSuffix('김민수', [p(1, '김민수'), p(3, '김민수', 'A'), del(1)]).suffix, 'B');
});

test('nextSuffix: Z exhausted → suffix_exhausted', () => {
  const roster = [p(0, '김민수'), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l, i) => p(i + 1, '김민수', l))];
  assert.deepEqual(nextSuffix('김민수', roster), { ok: false, code: 'suffix_exhausted' });
  assert.equal(resolveNewName(normalizeName('김민수'), roster).code, 'suffix_exhausted');
});

test('resolveNewName: only auto-assign on exact active display match', () => {
  const r1 = resolveNewName(normalizeName('김민수'), [p(1, '김민수')]);
  assert.equal(r1.ok, true);
  assert.equal(r1.display, '김민수A');
  assert.equal(r1.autoAssigned, true);
  // 김민수A만 있으면 새 김민수는 그대로
  const r2 = resolveNewName(normalizeName('김민수'), [p(1, '김민수', 'A')]);
  assert.equal(r2.display, '김민수');
  assert.equal(r2.autoAssigned, false);
  // 삭제된 김민수와는 비교하지 않는다
  const deleted = p(1, '김민수', '', { deleted_at: new Date(NOW.getTime() - DAY).toISOString() });
  assert.equal(resolveNewName(normalizeName('김민수'), [deleted]).display, '김민수');
  // 김민수 + 김민수A 활성 → 김민수A 입력은 B로
  const r3 = resolveNewName(normalizeName('김민수a'), [p(1, '김민수'), p(2, '김민수', 'A')]);
  assert.equal(r3.display, '김민수B');
});

test('resolveNewName: English duplicate → english_duplicate', () => {
  const r = resolveNewName(normalizeName('John'), [p(1, 'John')]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'english_duplicate');
  assert.equal(resolveNewName(normalizeName('Johnny'), [p(1, 'John')]).display, 'Johnny');
});
