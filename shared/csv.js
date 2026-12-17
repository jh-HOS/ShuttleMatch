// PRD 4.3.3 CSV 파일 형식: 디코드, 파싱, 다운로드 직렬화. 브라우저·Node 공용 순수 모듈.
import { playerDisplayName } from './names.js';

export const CSV_HEADERS = ['내부 ID', '이름', '성별', '구력(년)', '구력(개월)', '급수', '등록일'];
const FIELD_KEYS = ['id', 'name', 'gender', 'years', 'months', 'grade', 'registered_on'];

// UTF-8(BOM 유무 무관) 우선, 잘못된 UTF-8이면 CP949(euc-kr)로 재시도. BOM은 TextDecoder 기본값(ignoreBOM:false)으로 제거된다.
export function decodeCsvBytes(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8);
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    return new TextDecoder('euc-kr').decode(u8);
  }
}

// RFC 4180 수준 파서. 반환: [{ line, cells }] — line은 레코드가 시작한 원본 줄 번호(1부터).
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^\u{FEFF}/u, '');
  const records = [];
  let cells = [];
  let field = '';
  let inQuotes = false;
  let touched = false; // 현재 레코드에 내용(구분자·따옴표 포함)이 있었는지
  let line = 1;
  let startLine = 1;
  const endRecord = () => {
    cells.push(field);
    records.push({ line: startLine, cells });
    cells = [];
    field = '';
    touched = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else {
        if (c === '\n' || (c === '\r' && s[i + 1] !== '\n')) line++;
        field += c;
      }
      continue;
    }
    if (c === '"') { inQuotes = true; touched = true; }
    else if (c === ',') { cells.push(field); field = ''; touched = true; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      endRecord();
      line++;
      startLine = line;
    } else { field += c; touched = true; }
  }
  if (touched || field !== '' || cells.length > 0) endRecord();
  return records;
}

// 수식 방어 역변환: `'` 뒤가 = + - @ 탭 CR 이면 맨 앞 `'` 하나 제거.
export function unguardCell(value) {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

// 수식 방어: = + - @ 탭 CR 로 시작하면 `'` 접두 (PRD 문구 + 탭/CR 확장). 원래 `'=`로 시작하는 값은 재업로드 시 `'`가 빠진다(PRD 역변환 규칙의 한계).
export function guardCell(value) {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

// 텍스트 → 행 객체. 헤더는 CSV_HEADERS와 정확히 같아야 한다. 모든 칸이 빈 레코드는 건너뛴다(엑셀의 빈 줄).
// 반환: { ok: true, rows: [{ row, id, name, gender, years, months, grade, registered_on }] } | { ok: false, error: { code, reason } }
export function readCsvRows(text) {
  const records = parseCsv(text);
  if (records.length === 0) return { ok: false, error: { code: 'empty', reason: '빈 파일입니다' } };
  const header = records[0].cells.map((c) => c.trim());
  const headerOk = header.length === CSV_HEADERS.length && header.every((h, i) => h === CSV_HEADERS[i]);
  if (!headerOk) {
    return { ok: false, error: { code: 'bad_header', reason: `열 이름은 ${CSV_HEADERS.join(', ')} 이어야 합니다` } };
  }
  const rows = [];
  for (const rec of records.slice(1)) {
    const values = FIELD_KEYS.map((_, i) => unguardCell((rec.cells[i] ?? '').trim()));
    if (values.every((v) => v === '')) continue;
    const row = { row: rec.line };
    FIELD_KEYS.forEach((k, i) => { row[k] = values[i]; });
    rows.push(row);
  }
  return { ok: true, rows };
}

function quoteCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// 다운로드: 활성 선수만, UTF-8 BOM + CRLF, 수식 방어, 구력 개월 → 년/개월 분리.
export function serializeCsv(players) {
  const lines = [CSV_HEADERS];
  for (const p of players) {
    if (p.deleted_at != null) continue;
    const months = Number(p.experience_months) || 0;
    lines.push([
      String(p.id),
      playerDisplayName(p),
      p.gender,
      String(Math.floor(months / 12)),
      String(months % 12),
      p.grade ?? '',
      String(p.registered_on ?? ''),
    ]);
  }
  return '\u{FEFF}' + lines.map((cells) => cells.map((c) => quoteCell(guardCell(String(c)))).join(',')).join('\r\n') + '\r\n';
}
