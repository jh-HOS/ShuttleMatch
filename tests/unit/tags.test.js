import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distinguishTags, formatTagged, formatExperience } from '../../shared/tags.js';

const p = (id, base_name, suffix, gender, grade, experience_months = 0, registered_on = '2026-01-01', deleted_at = null) => ({
  id, base_name, suffix, gender, grade, experience_months, registered_on, deleted_at,
});

test('PRD example: 김민수/A/B → 성별·급수', () => {
  const players = [p(1, '김민수', '', '남', 'B'), p(2, '김민수', 'A', '여', 'B'), p(3, '김민수', 'B', '남', 'D')];
  const tags = distinguishTags(players);
  assert.deepEqual(players.map((x) => formatTagged(x, tags.get(x.id))), ['김민수 · 남 · B', '김민수A · 여 · B', '김민수B · 남 · D']);
});

test('gender alone distinguishes → 1 field', () => {
  const tags = distinguishTags([p(1, '김민수', '', '남', 'B'), p(2, '김민수', 'A', '여', 'B')]);
  assert.deepEqual(tags.get(1), ['남']);
  assert.deepEqual(tags.get(2), ['여']);
});

test('singletons and deleted players get no tag', () => {
  const tags = distinguishTags([
    p(1, '김민수', '', '남', 'B'),
    p(2, '김민수', 'A', '여', 'B', 0, '2026-01-01', '2026-12-01T00:00:00Z'),
    p(3, '이영희', '', '여', null),
  ]);
  assert.equal(tags.size, 0);
  assert.equal(formatTagged(p(3, '이영희', '', '여', null)), '이영희');
});

test('empty grade shown as 급수없음 and compared as one value', () => {
  const tags = distinguishTags([p(1, '김민수', '', '남', null), p(2, '김민수', 'A', '남', 'B')]);
  assert.deepEqual(tags.get(1), ['남', '급수없음']);
  assert.deepEqual(tags.get(2), ['남', 'B']);
});

test('experience and registered_on stages', () => {
  const t3 = distinguishTags([p(1, '김민수', '', '남', 'B', 27), p(2, '김민수', 'A', '남', 'B', 12)]);
  assert.deepEqual(t3.get(1), ['남', 'B', '2년 3개월']);
  assert.deepEqual(t3.get(2), ['남', 'B', '1년']);
  const t4 = distinguishTags([p(1, '김민수', '', '남', 'B', 5, '2026-01-01'), p(2, '김민수', 'A', '남', 'B', 5, '2026-02-01')]);
  assert.deepEqual(t4.get(1), ['남', 'B', '5개월', '2026-01-01']);
});

test('indistinguishable → all 4 fields for whole group', () => {
  const tags = distinguishTags([
    p(1, '김민수', '', '남', 'B', 5),
    p(2, '김민수', 'A', '남', 'B', 5),
    p(3, '김민수', 'B', '여', 'C', 5),
  ]);
  for (const id of [1, 2, 3]) assert.equal(tags.get(id).length, 4);
  assert.deepEqual(tags.get(3), ['여', 'C', '5개월', '2026-01-01']);
});

test('formatExperience', () => {
  assert.equal(formatExperience(0), '0개월');
  assert.equal(formatExperience(11), '11개월');
  assert.equal(formatExperience(24), '2년');
  assert.equal(formatExperience(27), '2년 3개월');
});
