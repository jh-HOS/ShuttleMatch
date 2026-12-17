// PRD 4.3.3 CSV 행 처리 계획. DB에 반영할 ops와 행별 결과를 만든다. 브라우저·Node 공용 순수 모듈.
//
// 입력 rows: readCsvRows()의 행 ({ row, id, name, gender, years, months, grade, registered_on } 모두 문자열).
// 입력 roster: [{ id, base_name, suffix, gender, experience_months, grade|null, registered_on, deleted_at|null }].
// 신규 선수는 아직 ID가 없으므로 `new:<행번호>` 참조(ref)로 식별한다. 같은 파일의 뒤 행이 이 선수와 일치하면 playerId에 ref가 들어간다.
// ref는 ID 칸 매칭 대상이 아니다: 단계 1의 ID 조회는 입력 roster에 원래 있던 활성 선수 ID만 본다.
//
// ops 계약 (서버 SQL `apply_player_ops`와 공유하는 정본 형식 — 바꾸지 말 것). 행 순서대로 적용한다.
//   insert: { op: 'insert', row, ref, base_name, suffix, gender, experience_months, grade, registered_on }
//   update: { op: 'update', row, id, changes: { ...바뀐 항목만 (base_name|suffix|gender|experience_months|grade|registered_on) } }
//
// 구력(년) 상한: PRD는 "0 이상 정수"만 정한다. int4 범위를 넘는 값이 트랜잭션 전체를 롤백시키지 않도록 0~100으로 제한한다.
import { normalizeName, playerDisplayName, resolveNewName } from './names.js';
import { NO_GRADE_LABEL } from './tags.js';

export const GRADES = ['자강', '준자강', 'A', 'B', 'C', 'D', 'E', '초심'];
export const GENDERS = ['남', '여'];
export const MAX_EXPERIENCE_YEARS = 100;

const MSG = {
  unknownId: '존재하지 않는 ID입니다',
  dupId: '같은 ID가 여러 행에 있습니다',
  nameMissing: '이름이 비어 있습니다',
  genderMissing: '성별이 비어 있습니다',
  genderInvalid: '성별은 남 또는 여만 입력할 수 있습니다',
  gradeInvalid: `급수는 ${GRADES.join('/')} 중 하나이거나 빈 값이어야 합니다`,
  dateInvalid: '등록일은 실제로 있는 YYYY-MM-DD 날짜이거나 빈 값이어야 합니다',
  yearsInvalid: `구력(년)은 0~${MAX_EXPERIENCE_YEARS} 사이 정수여야 합니다`,
  monthsInvalid: '구력(개월)은 0~11 사이 정수여야 합니다',
  ambiguous: '같은 정보의 선수가 여럿입니다. 내부 ID를 입력하세요',
  englishDup: '영문 이름이 겹칩니다. 다른 표시 이름을 입력하세요',
  exhausted: 'A~Z 알파벳을 모두 사용 중이라 등록할 수 없습니다',
};

export function todaySeoul(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function isValidDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// 단계 2 형식 검사. 반환: { errors, value } — value.experience는 년·개월이 모두 비면 null(=입력 없음).
export function validateRow(row) {
  const errors = [];
  const normalized = normalizeName(row.name);
  if (!normalized.display) errors.push({ field: '이름', reason: MSG.nameMissing });
  if (!row.gender) errors.push({ field: '성별', reason: MSG.genderMissing });
  else if (!GENDERS.includes(row.gender)) errors.push({ field: '성별', reason: MSG.genderInvalid });
  if (row.grade && !GRADES.includes(row.grade)) errors.push({ field: '급수', reason: MSG.gradeInvalid });
  if (row.registered_on && !isValidDate(row.registered_on)) errors.push({ field: '등록일', reason: MSG.dateInvalid });
  if (row.years && !(/^\d+$/.test(row.years) && Number(row.years) <= MAX_EXPERIENCE_YEARS)) errors.push({ field: '구력(년)', reason: MSG.yearsInvalid });
  if (row.months && !(/^\d+$/.test(row.months) && Number(row.months) <= 11)) {
    errors.push({ field: '구력(개월)', reason: MSG.monthsInvalid });
  }
  // 년·개월 중 하나라도 있으면 한 값으로 합친다(빈 칸은 0). 둘 다 비면 입력 없음.
  const experience = row.years || row.months ? Number(row.years || 0) * 12 + Number(row.months || 0) : null;
  return {
    errors,
    value: { normalized, gender: row.gender, experience, grade: row.grade || null, registered_on: row.registered_on || null },
  };
}

function gradeLabel(grade) {
  return grade || NO_GRADE_LABEL;
}

// 단계 4 프로필 비교. 성별·급수는 항상 비교(빈 급수 = 급수 없음), 구력·등록일은 행에 값이 있을 때만 비교.
// (해석: PRD가 "구력 또는 등록일이 비어 있으면 비교하지 않는다"만 명시하므로 급수 빈 칸은 "급수 없음"과 비교한다)
export function profileMatches(p, v) {
  if (p.gender !== v.gender) return false;
  if ((p.grade ?? null) !== v.grade) return false;
  if (v.experience != null && p.experience_months !== v.experience) return false;
  if (v.registered_on != null && p.registered_on !== v.registered_on) return false;
  return true;
}

// 반환: { ops, results, counts }
//   ops: [{ op:'insert', row, ref, base_name, suffix, gender, experience_months, grade, registered_on }
//         | { op:'update', row, id, changes: {...바뀐 항목만} }] — 행 순서
//   results: [{ row, inputName, outcome, playerId?, displayName?, autoAssigned?, warnings, errors }]
export function planCsvImport(roster, rows, today = todaySeoul()) {
  const players = roster.map((p) => ({ ...p })); // 앞 행 결과를 반영하는 작업용 명단
  const active = () => players.filter((p) => p.deleted_at == null);
  const seenIds = new Set();
  const originalIds = new Set(roster.filter((p) => p.deleted_at == null).map((p) => String(p.id))); // ref(new:N)는 ID 매칭 제외
  const touchedAt = new Map(); // 플레이어 id/ref → 그 선수를 처음 처리한 행 번호 (중복 의심 판정용)
  const ops = [];
  const results = [];
  const counts = { created: 0, updated: 0, unchanged: 0, existing: 0, error: 0 };

  for (const row of rows) {
    const result = { row: row.row, inputName: row.name, outcome: null, warnings: [], errors: [] };
    results.push(result);
    const fail = (errors) => { result.outcome = 'error'; result.errors.push(...errors); counts.error++; };
    const id = String(row.id ?? '').trim();

    if (id) {
      // 같은 ID가 두 번 이상 나오면 둘째 행부터 오류 (첫 행의 성공 여부와 무관)
      if (seenIds.has(id)) { fail([{ field: '내부 ID', reason: MSG.dupId }]); continue; }
      seenIds.add(id);
    }

    // 단계 1: ID가 있는데 일치하는 활성 선수 없음 (삭제·다른 클럽·없는 ID 모두 같은 문구)
    const target = id && originalIds.has(id) ? active().find((p) => String(p.id) === id) : null;
    if (id && !target) { fail([{ field: '내부 ID', reason: MSG.unknownId }]); continue; }

    // 단계 2: 형식 오류
    const { errors, value } = validateRow(row);
    if (errors.length) { fail(errors); continue; }
    const { normalized } = value;

    if (target) {
      // 단계 3: ID 행 수정. 구력·급수·등록일 빈 칸은 기존 값 유지.
      const next = {
        base_name: normalized.base,
        suffix: normalized.suffix,
        gender: value.gender,
        experience_months: value.experience ?? target.experience_months,
        grade: value.grade ?? target.grade ?? null,
        registered_on: value.registered_on ?? target.registered_on,
      };
      const changes = {};
      for (const [k, v] of Object.entries(next)) if ((target[k] ?? null) !== v) changes[k] = v;
      result.playerId = target.id;
      if (Object.keys(changes).length === 0) {
        // 3-1
        result.outcome = 'unchanged';
        result.displayName = playerDisplayName(target);
        counts.unchanged++;
      } else {
        // 3-3: 고친 표시 이름이 다른 활성 선수와 겹침
        const clash = active().find((p) => p !== target && playerDisplayName(p) === normalized.display);
        if (clash) {
          delete result.playerId;
          fail([{ field: '이름', reason: `다른 활성 선수의 표시 이름(${normalized.display})과 겹칩니다` }]);
          continue;
        }
        // 3-2
        Object.assign(target, changes);
        ops.push({ op: 'update', row: row.row, id: target.id, changes });
        result.outcome = 'updated';
        result.displayName = playerDisplayName(target);
        counts.updated++;
      }
      if (!touchedAt.has(target.id)) touchedAt.set(target.id, row.row);
      continue;
    }

    // 단계 4: ID 없음 → 기본 이름이 같은 활성 선수 전체가 후보
    const candidates = active().filter((p) => p.base_name === normalized.base);
    const matches = candidates.filter((p) => profileMatches(p, value));

    if (matches.length === 1) {
      // 4-1: 기존 선수 (수정하지 않음)
      const p = matches[0];
      const pName = playerDisplayName(p);
      if (normalized.suffix !== p.suffix) {
        result.warnings.push(`이름 불일치 — 기존 ${pName}로 처리. 다른 사람이면 화면에서 [다른 선수로 등록]으로 추가하세요`);
      }
      if (touchedAt.has(p.id)) result.warnings.push(`중복 의심 — ${touchedAt.get(p.id)}행과 같은 선수입니다`);
      else touchedAt.set(p.id, row.row);
      result.outcome = 'existing';
      result.playerId = p.id;
      result.displayName = pName;
      counts.existing++;
      continue;
    }
    if (matches.length > 1) { fail([{ field: '이름', reason: MSG.ambiguous }]); continue; } // 4-2

    // 4-3: 신규 등록 (4.3.4 알파벳 규칙)
    const resolved = resolveNewName(normalized, players);
    if (!resolved.ok) {
      fail([{ field: '이름', reason: resolved.code === 'english_duplicate' ? MSG.englishDup : MSG.exhausted }]);
      continue;
    }
    const ref = `new:${row.row}`;
    const created = {
      id: ref,
      base_name: resolved.base,
      suffix: resolved.suffix,
      gender: value.gender,
      experience_months: value.experience ?? 0,
      grade: value.grade,
      registered_on: value.registered_on ?? today,
      deleted_at: null,
    };
    for (const c of candidates) {
      result.warnings.push(`기존 ${playerDisplayName(c)}(${c.gender}·${gradeLabel(c.grade)}) 있음 — 같은 사람이면 ID가 들어 있는 파일을 쓰세요`);
    }
    if (resolved.autoAssigned) result.warnings.push(`${resolved.display}로 자동 배정`);
    players.push(created);
    touchedAt.set(ref, row.row);
    const { id: _ignored, deleted_at: _d, ...fields } = created;
    ops.push({ op: 'insert', row: row.row, ref, ...fields });
    result.outcome = 'created';
    result.playerId = ref;
    result.displayName = resolved.display;
    result.autoAssigned = resolved.autoAssigned;
    counts.created++;
  }

  return { ops, results, counts };
}
