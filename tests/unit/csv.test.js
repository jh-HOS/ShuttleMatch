import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCsvBytes, parseCsv, readCsvRows, serializeCsv, guardCell, unguardCell, CSV_HEADERS } from '../../shared/csv.js';

const HEADER = CSV_HEADERS.join(',');
const utf8 = (s) => new TextEncoder().encode(s);

test('decode: UTF-8 with BOM strips BOM', () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('김민수')]);
  assert.equal(decodeCsvBytes(bytes), '김민수');
});

test('decode: UTF-8 without BOM', () => {
  assert.equal(decodeCsvBytes(utf8('김민수,남')), '김민수,남');
});

test('decode: CP949 bytes fall back to euc-kr', () => {
  // 김=0xB1E8 민=0xB9CE 수=0xBCF6 (KS X 1001)
  const bytes = new Uint8Array([0xb1, 0xe8, 0xb9, 0xce, 0xbc, 0xf6, 0x2c, 0xb3, 0xb2]); // "김민수,남" (남=0xB3B2)
  assert.equal(decodeCsvBytes(bytes), '김민수,남');
});

test('parseCsv: quotes, escaped quotes, CRLF/LF, trailing newline, line numbers', () => {
  const recs = parseCsv('a,"b,c","d ""q"""\r\n1,2,3\n"x\ny",z\n');
  assert.deepEqual(recs.map((r) => r.cells), [['a', 'b,c', 'd "q"'], ['1', '2', '3'], ['x\ny', 'z']]);
  assert.deepEqual(recs.map((r) => r.line), [1, 2, 3]);
  assert.deepEqual(parseCsv('a,b').map((r) => r.cells), [['a', 'b']]);
  assert.deepEqual(parseCsv('a,\n').map((r) => r.cells), [['a', '']]);
  assert.deepEqual(parseCsv(''), []);
});

test('readCsvRows: header must match exactly', () => {
  assert.equal(readCsvRows('ID,이름\n1,김').ok, false);
  assert.equal(readCsvRows('').error.code, 'empty');
  const r = readCsvRows(`\u{FEFF}${HEADER}\r\n,김민수,남,2,3,B,2026-01-01\r\n`);
  assert.equal(r.ok, true);
  assert.deepEqual(r.rows, [{ row: 2, id: '', name: '김민수', gender: '남', years: '2', months: '3', grade: 'B', registered_on: '2026-01-01' }]);
});

test('readCsvRows: blank records skipped but original row numbers kept', () => {
  const r = readCsvRows(`${HEADER}\n,,,,,,\n\n,김,남,,,,\n`);
  assert.deepEqual(r.rows.map((x) => x.row), [4]);
});

test('formula guard: unguard strips one leading quote only before = + - @', () => {
  assert.equal(unguardCell("'=SUM(A1)"), '=SUM(A1)');
  assert.equal(unguardCell("'-1"), '-1');
  assert.equal(unguardCell("'@x"), '@x');
  assert.equal(unguardCell("'+1"), '+1');
  assert.equal(unguardCell("''=x"), "''=x");
  assert.equal(unguardCell("'abc"), "'abc");
  assert.equal(guardCell('=x'), "'=x");
  assert.equal(guardCell("'=x"), "'=x");
  assert.equal(guardCell('abc'), 'abc');
});

test('formula guard: leading tab and CR are guarded and round-trip', () => {
  assert.equal(guardCell('\tx'), "'\tx");
  assert.equal(guardCell('\rx'), "'\rx");
  assert.equal(unguardCell("'\tx"), '\tx');
  assert.equal(unguardCell("'\rx"), '\rx');
});

test('serializeCsv: active only, BOM + CRLF, 27 months → 2/3, guard', () => {
  const out = serializeCsv([
    { id: 7, base_name: '김민수', suffix: 'A', gender: '남', experience_months: 27, grade: 'B', registered_on: '2026-01-01', deleted_at: null },
    { id: 8, base_name: '=HYPER', suffix: '', gender: '여', experience_months: 0, grade: null, registered_on: '2026-02-01', deleted_at: null },
    { id: 9, base_name: '삭제', suffix: '', gender: '여', experience_months: 0, grade: null, registered_on: '2026-02-01', deleted_at: '2026-03-01T00:00:00Z' },
  ]);
  assert.ok(out.startsWith('\u{FEFF}'));
  assert.equal(out, `\u{FEFF}${HEADER}\r\n7,김민수A,남,2,3,B,2026-01-01\r\n8,'=HYPER,여,0,0,,2026-02-01\r\n`);
});

test('formula guard round-trip through serialize → bytes → decode → read', () => {
  const players = [
    { id: 1, base_name: '-마이너스', suffix: '', gender: '남', experience_months: 5, grade: null, registered_on: '2026-01-01', deleted_at: null },
    { id: 2, base_name: "'=tricky", suffix: '', gender: '여', experience_months: 0, grade: '초심', registered_on: '2026-01-02', deleted_at: null },
    { id: 3, base_name: '쉼표,"따옴표"', suffix: '', gender: '여', experience_months: 12, grade: 'A', registered_on: '2026-01-03', deleted_at: null },
  ];
  const r = readCsvRows(decodeCsvBytes(utf8(serializeCsv(players))));
  // '=tricky 처럼 원래 '= 로 시작하는 값은 PRD 역변환 규칙상 ' 가 빠진다 (알려진 한계)
  assert.deepEqual(r.rows.map((x) => x.name), ['-마이너스', '=tricky', '쉼표,"따옴표"']);
  assert.deepEqual(r.rows.map((x) => [x.years, x.months]), [['0', '5'], ['0', '0'], ['1', '0']]);
});
