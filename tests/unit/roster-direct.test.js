import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameProfileText, sameProfileNotice, pickExistingCandidate, playerFormErrorLines, playerFormValues } from '../../public/js/roster.js';

// PRD 4.3.6 화면 문구 헬퍼.
const kim = { id: 'p1', base_name: '김민수', suffix: '', gender: '남', grade: 'B', experience_months: 30, registered_on: '2026-01-02' };

test('same-profile wording: 안내 (before) and 공지 (after) match the PRD', () => {
  assert.equal(sameProfileText([kim]), '같은 정보의 선수가 있습니다: 김민수 · 남 · B');
  assert.equal(sameProfileNotice([kim]), '프로필이 완전히 같은 선수가 있습니다: 김민수 · 남 · B');
});

test('[기존 선수 선택]: one candidate is picked as is; several need an explicit choice (W2)', () => {
  const kimA = { ...kim, id: 'p2', suffix: 'A' };
  assert.equal(pickExistingCandidate([kim], undefined), kim);
  assert.equal(pickExistingCandidate([kim, kimA], undefined), null); // no silent first-candidate pick
  assert.equal(pickExistingCandidate([kim, kimA], 'p2'), kimA);
  assert.equal(pickExistingCandidate([kim, kimA], 'p1'), kim);
  assert.equal(pickExistingCandidate([kim, kimA], 'nope'), null);
  assert.equal(pickExistingCandidate([], undefined), null);
});

test('form errors: field reasons when present, otherwise the code message', () => {
  assert.deepEqual(
    playerFormErrorLines({ code: 'invalid_player', errors: [{ field: '성별', reason: '성별이 비어 있습니다' }] }),
    ['성별: 성별이 비어 있습니다'],
  );
  assert.deepEqual(playerFormErrorLines({ code: 'name_taken' }), ['같은 표시 이름의 선수가 이미 있습니다. 다른 이름을 입력하세요.']);
});

test('edit form values: experience split into years and months; missing grade becomes blank, missing date becomes today (Seoul)', () => {
  assert.deepEqual(playerFormValues(kim), {
    name: '김민수', gender: '남', years: '2', months: '6', grade: 'B', registered_on: '2026-01-02',
  });
  assert.deepEqual(playerFormValues({ ...kim, base_name: '이영희', suffix: 'A', grade: null, registered_on: null, experience_months: 0 }, new Date('2026-12-15T15:00:00Z')), {
    name: '이영희A', gender: '남', years: '0', months: '0', grade: '', registered_on: '2026-12-16',
  });
});
