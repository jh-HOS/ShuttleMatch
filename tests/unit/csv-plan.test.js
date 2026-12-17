import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCsvImport, todaySeoul, isValidDate } from '../../shared/csv-plan.js';
import { serializeCsv, readCsvRows, decodeCsvBytes } from '../../shared/csv.js';

const TODAY = '2026-12-16';
const NOW = new Date('2026-12-16T03:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const P = (id, base_name, suffix, gender, experience_months, grade, registered_on = '2025-01-01', deleted_at = null) => ({
  id, base_name, suffix, gender, experience_months, grade, registered_on, deleted_at,
});
let n = 1;
const R = (cells) => ({ row: ++n, id: '', name: '', gender: '', years: '', months: '', grade: '', registered_on: '', ...cells });
const plan = (roster, rows) => planCsvImport(roster, rows, TODAY);
const roster0 = () => [
  P(1, '김민수', '', '남', 24, 'B'),
  P(2, '김민수', 'A', '여', 12, 'B'),
  P(3, '이영희', '', '여', 5, null, '2025-06-01'),
  P(4, '박철수', '', '남', 0, 'C', '2025-01-01', '2026-12-01T00:00:00Z'), // 삭제됨
];

test('todaySeoul uses Asia/Seoul date', () => {
  assert.equal(todaySeoul(new Date('2026-12-15T15:00:00Z')), '2026-12-16'); // KST 00:00
  assert.equal(todaySeoul(new Date('2026-12-15T14:59:59Z')), '2026-12-15');
});

test('isValidDate rejects impossible dates', () => {
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2025-02-29'), false);
  assert.equal(isValidDate('2025-13-01'), false);
  assert.equal(isValidDate('2025-1-01'), false);
});

test('step 1: unknown / deleted ID → error 존재하지 않는 ID', () => {
  const { results, ops, counts } = plan(roster0(), [
    R({ id: '999', name: '김민수', gender: '남' }),
    R({ id: '4', name: '박철수', gender: '남' }),
  ]);
  assert.equal(ops.length, 0);
  assert.equal(counts.error, 2);
  for (const r of results) assert.deepEqual(r.errors, [{ field: '내부 ID', reason: '존재하지 않는 ID입니다' }]);
});

test('step 2: format errors (with and without ID), multiple fields reported', () => {
  const { results, ops } = plan(roster0(), [
    R({ name: '', gender: '남' }),
    R({ name: '홍길동', gender: '' }),
    R({ name: '홍길동', gender: '남자' }),
    R({ name: '홍길동', gender: '남', grade: 'F' }),
    R({ name: '홍길동', gender: '남', registered_on: '2025-02-30' }),
    R({ name: '홍길동', gender: '남', years: '-1' }),
    R({ name: '홍길동', gender: '남', years: '1.5' }),
    R({ name: '홍길동', gender: '남', months: '12' }),
    R({ id: '1', name: '김민수', gender: '남', grade: 'Z', months: 'x' }),
  ]);
  assert.equal(ops.length, 0);
  assert.deepEqual(results.map((r) => r.errors[0].field), ['이름', '성별', '성별', '급수', '등록일', '구력(년)', '구력(년)', '구력(개월)', '급수']);
  assert.deepEqual(results.at(-1).errors.map((e) => e.field), ['급수', '구력(개월)']);
  assert.ok(results.every((r) => r.outcome === 'error' && typeof r.row === 'number'));
});

test('3-1 unchanged / 3-2 updated / blank cells keep existing values', () => {
  const { results, ops, counts } = plan(roster0(), [
    R({ id: '1', name: '김민수', gender: '남', years: '2', months: '0', grade: 'B', registered_on: '2025-01-01' }),
    R({ id: '2', name: '김민수A', gender: '여' }), // 모두 빈칸 → 유지 → 변경 없음
    R({ id: '3', name: '이영희', gender: '여', years: '1' }), // 개월 빈칸 = 0 → 12
  ]);
  assert.deepEqual(results.map((r) => r.outcome), ['unchanged', 'unchanged', 'updated']);
  assert.deepEqual(ops, [{ op: 'update', row: results[2].row, id: 3, changes: { experience_months: 12 } }]);
  assert.deepEqual(counts, { created: 0, updated: 1, unchanged: 2, existing: 0, error: 0 });
});

test('3-2: months only → years treated as 0; name re-split into base + suffix', () => {
  const { ops } = plan(roster0(), [
    R({ id: '3', name: '이영희b', gender: '여', months: '7' }),
  ]);
  assert.deepEqual(ops[0].changes, { suffix: 'B', experience_months: 7 });
});

test('3-3: renamed display name clashes with other active player → error, nothing applied', () => {
  const { results, ops } = plan(roster0(), [
    R({ id: '3', name: '김민수A', gender: '여', grade: 'A' }),
  ]);
  assert.equal(ops.length, 0);
  assert.equal(results[0].outcome, 'error');
  assert.equal(results[0].errors[0].field, '이름');
  assert.match(results[0].errors[0].reason, /김민수A/);
});

test('6-12: grade B→A updates 1; blank grade keeps; ID row missing gender → error unchanged', () => {
  const roster = roster0();
  const base = readCsvRows(serializeCsv(roster)).rows;
  const edited = base.map((r) => (r.id === '1' ? { ...r, grade: 'A' } : r));
  const a = plan(roster, edited);
  assert.equal(a.counts.updated, 1);
  assert.deepEqual(a.ops, [{ op: 'update', row: 2, id: 1, changes: { grade: 'A' } }]);

  const blank = base.map((r) => (r.id === '1' ? { ...r, grade: '' } : r));
  const b = plan(roster, blank);
  assert.equal(b.counts.updated, 0);
  assert.equal(b.ops.length, 0);

  const noGender = base.map((r) => (r.id === '1' ? { ...r, gender: '', grade: 'A' } : r));
  const c = plan(roster, noGender);
  assert.equal(c.ops.length, 0);
  assert.equal(c.counts.error, 1);
  assert.deepEqual(c.results[0].errors, [{ field: '성별', reason: '성별이 비어 있습니다' }]);
});

test('6-7: download → re-upload = 0 created / 0 updated (via bytes)', () => {
  const roster = roster0();
  const text = decodeCsvBytes(new TextEncoder().encode(serializeCsv(roster)));
  const { rows } = readCsvRows(text);
  assert.equal(rows.length, 3); // 삭제된 선수 제외
  const { counts, ops } = plan(roster, rows);
  assert.deepEqual(counts, { created: 0, updated: 0, unchanged: 3, existing: 0, error: 0 });
  assert.equal(ops.length, 0);
});

test('6-7: error rows report original row numbers', () => {
  const text = 'X\n'.replace('X', '내부 ID,이름,성별,구력(년),구력(개월),급수,등록일') + ',홍길동,남,,,,\n,,,,,,\n,김,,,,,\n';
  const { rows } = readCsvRows(text);
  const { results } = plan([], rows);
  const err = results.find((r) => r.outcome === 'error');
  assert.equal(err.row, 4);
  assert.equal(err.inputName, '김');
});

test('6-7: normal file registered then downloaded matches input fields', () => {
  const header = '내부 ID,이름,성별,구력(년),구력(개월),급수,등록일';
  const input = `${header}\n,홍길동,남,2,3,B,2025-03-04\n,성춘향,여,,,,\n`;
  const { ops } = plan([], readCsvRows(input).rows);
  const created = ops.map((o, i) => ({ id: 100 + i, base_name: o.base_name, suffix: o.suffix, gender: o.gender, experience_months: o.experience_months, grade: o.grade, registered_on: o.registered_on, deleted_at: null }));
  const out = readCsvRows(serializeCsv(created)).rows;
  assert.deepEqual(out.map(({ row, id, ...rest }) => rest), [
    { name: '홍길동', gender: '남', years: '2', months: '3', grade: 'B', registered_on: '2025-03-04' },
    { name: '성춘향', gender: '여', years: '0', months: '0', grade: '', registered_on: TODAY },
  ]);
});

test('duplicate ID in file → second row error', () => {
  const { results, counts } = plan(roster0(), [
    R({ id: '1', name: '김민수', gender: '남' }),
    R({ id: '1', name: '김민수', gender: '남', grade: 'A' }),
  ]);
  assert.equal(results[0].outcome, 'unchanged');
  assert.deepEqual(results[1].errors, [{ field: '내부 ID', reason: '같은 ID가 여러 행에 있습니다' }]);
  assert.equal(counts.error, 1);
});

test('4-1 / 6-14 CSV: same profile without ID → existing (no op)', () => {
  const full = plan(roster0(), [R({ name: '김민수', gender: '남', years: '2', months: '0', grade: 'B', registered_on: '2025-01-01' })]);
  assert.equal(full.results[0].outcome, 'existing');
  assert.equal(full.results[0].playerId, 1);
  assert.deepEqual(full.results[0].warnings, []);
  assert.equal(full.ops.length, 0);
  // 구력·등록일이 비면 비교하지 않는다
  const partial = plan(roster0(), [R({ name: '김민수', gender: '남', grade: 'B' })]);
  assert.equal(partial.results[0].outcome, 'existing');
});

test('4-1: suffix differs → 이름 불일치 warning', () => {
  const { results } = plan(roster0(), [R({ name: '김민수C', gender: '여', grade: 'B' })]);
  assert.equal(results[0].outcome, 'existing');
  assert.equal(results[0].playerId, 2);
  assert.match(results[0].warnings[0], /^이름 불일치 — 기존 김민수A로 처리/);
  assert.match(results[0].warnings[0], /\[다른 선수로 등록\]/);
});

test('4-1: same profile row repeated in file → 중복 의심 warning', () => {
  const { results, counts } = plan(roster0(), [
    R({ name: '김민수', gender: '남', grade: 'B' }),
    R({ name: '김민수', gender: '남', grade: 'B' }),
  ]);
  assert.deepEqual(results.map((r) => r.outcome), ['existing', 'existing']);
  assert.equal(results[0].warnings.length, 0);
  assert.match(results[1].warnings[0], /^중복 의심/);
  assert.equal(counts.existing, 2);
});

test('4-1: earlier new row in same file → later identical row is existing + 중복 의심', () => {
  const { results, ops } = plan([], [
    R({ name: '홍길동', gender: '남', grade: 'C' }),
    R({ name: '홍길동', gender: '남', grade: 'C' }),
  ]);
  assert.deepEqual(results.map((r) => r.outcome), ['created', 'existing']);
  assert.equal(results[1].playerId, results[0].playerId);
  assert.match(results[1].warnings[0], /^중복 의심/);
  assert.equal(ops.length, 1);
});

test('4-2: 2+ profile matches → error', () => {
  const roster = [P(1, '김민수', '', '남', 24, 'B'), P(2, '김민수', 'A', '남', 24, 'B')];
  const { results } = plan(roster, [R({ name: '김민수', gender: '남', grade: 'B' })]);
  assert.deepEqual(results[0].errors, [{ field: '이름', reason: '같은 정보의 선수가 여럿입니다. 내부 ID를 입력하세요' }]);
});

test('4-3: new with candidates → auto suffix + 기존 ... 있음 warnings; defaults', () => {
  const { results, ops } = plan(roster0(), [R({ name: '김민수', gender: '남', grade: 'C' })]);
  assert.equal(results[0].outcome, 'created');
  assert.equal(results[0].displayName, '김민수B');
  assert.equal(results[0].autoAssigned, true);
  assert.deepEqual(results[0].warnings, [
    '기존 김민수(남·B) 있음 — 같은 사람이면 ID가 들어 있는 파일을 쓰세요',
    '기존 김민수A(여·B) 있음 — 같은 사람이면 ID가 들어 있는 파일을 쓰세요',
    '김민수B로 자동 배정',
  ]);
  assert.deepEqual(ops, [{
    op: 'insert', row: results[0].row, ref: `new:${results[0].row}`,
    base_name: '김민수', suffix: 'B', gender: '남', experience_months: 0, grade: 'C', registered_on: TODAY,
  }]);
});

test('4-3: new without candidates → no warnings; later rows see earlier creation', () => {
  const { results, ops } = plan([], [
    R({ name: '홍길동', gender: '남', grade: 'A' }),
    R({ name: '홍길동', gender: '여', grade: 'A' }),
    R({ name: '홍길동', gender: '여', grade: 'C' }),
  ]);
  assert.deepEqual(results.map((r) => r.displayName), ['홍길동', '홍길동A', '홍길동B']);
  assert.deepEqual(results[0].warnings, []);
  assert.equal(results[2].warnings.length, 3); // 기존 2명 + 자동 배정
  assert.equal(ops.length, 3);
});

test('4-3: ID row update is visible to later no-ID rows', () => {
  const { results } = plan(roster0(), [
    R({ id: '3', name: '이영희', gender: '여', grade: 'D' }),
    R({ name: '이영희', gender: '여', grade: 'D' }),
  ]);
  assert.deepEqual(results.map((r) => r.outcome), ['updated', 'existing']);
  assert.match(results[1].warnings[0], /^중복 의심/);
});

test('4-3: a deleted player suffix is reused right away (no 30-day window)', () => {
  const del = (days) => [P(1, '김민수', '', '남', 0, null), P(2, '김민수', 'A', '남', 0, 'E', '2025-01-01', new Date(NOW.getTime() - days * DAY).toISOString())];
  const row = () => [R({ name: '김민수', gender: '여' })];
  assert.equal(plan(del(1), row()).results[0].displayName, '김민수A');
  assert.equal(plan(del(31), row()).results[0].displayName, '김민수A');
});

test('4-3: Z exhausted → error', () => {
  const roster = [P(0, '김민수', '', '남', 0, null), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l, i) => P(i + 1, '김민수', l, '남', 0, null))];
  const { results, ops } = plan(roster, [R({ name: '김민수', gender: '여' })]);
  assert.equal(ops.length, 0);
  assert.equal(results[0].outcome, 'error');
  assert.match(results[0].errors[0].reason, /A~Z/);
});

test('4-3: English name duplicate → error', () => {
  const { results } = plan([P(1, 'John', '', '남', 0, null)], [R({ name: 'John', gender: '여' })]);
  assert.deepEqual(results[0].errors, [{ field: '이름', reason: '영문 이름이 겹칩니다. 다른 표시 이름을 입력하세요' }]);
});

test('NFD (Mac) names match NFC roster', () => {
  const { results } = plan(roster0(), [R({ name: '김민수'.normalize('NFD'), gender: '남', grade: 'B' })]);
  assert.equal(results[0].outcome, 'existing');
  assert.equal(results[0].playerId, 1);
});

test('error rows skipped, valid rows still applied', () => {
  const { counts, ops } = plan(roster0(), [
    R({ name: '홍길동', gender: '' }),
    R({ name: '성춘향', gender: '여' }),
  ]);
  assert.deepEqual(counts, { created: 1, updated: 0, unchanged: 0, existing: 0, error: 1 });
  assert.equal(ops.length, 1);
});

test('구력(년) upper bound 0~100: 100 ok, 101 / huge → format error, no ops', () => {
  const { results, ops } = plan([], [
    R({ name: '홍길동', gender: '남', years: '100', months: '11' }),
    R({ name: '성춘향', gender: '여', years: '101' }),
    R({ name: '이몽룡', gender: '남', years: '999999999' }),
  ]);
  assert.equal(results[0].outcome, 'created');
  assert.equal(ops[0].experience_months, 1211);
  assert.deepEqual(results.slice(1).map((r) => r.errors), [
    [{ field: '구력(년)', reason: '구력(년)은 0~100 사이 정수여야 합니다' }],
    [{ field: '구력(년)', reason: '구력(년)은 0~100 사이 정수여야 합니다' }],
  ]);
  assert.equal(ops.length, 1);
  // ID 행도 동일: 기존 값 유지
  const idRow = plan(roster0(), [R({ id: '1', name: '김민수', gender: '남', years: '101' })]);
  assert.equal(idRow.results[0].outcome, 'error');
  assert.equal(idRow.ops.length, 0);
});

test('step 1: new:<row> ref in ID cell is not matched to a player created earlier in the file', () => {
  const { results, ops } = plan([], [
    R({ name: '홍길동', gender: '남' }),
    R({ id: `new:${n}`, name: '홍길동', gender: '여', grade: 'A' }),
  ]);
  assert.equal(results[0].outcome, 'created');
  assert.deepEqual(results[1].errors, [{ field: '내부 ID', reason: '존재하지 않는 ID입니다' }]);
  assert.deepEqual(ops.map((o) => o.op), ['insert']);
});

test('CSV insert with an empty 등록일 defaults to today', () => {
  const { ops } = plan(roster0(), [R({ name: '새선수', gender: '남' })]);
  const insert = ops.find((o) => o.op === 'insert');
  assert.equal(insert.registered_on, TODAY);
});
