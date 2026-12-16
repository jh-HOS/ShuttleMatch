// PRD 4.3.6 직접 등록·수정 계획. DB에 반영할 op 하나와 결과 또는 거절 사유를 만든다. 브라우저·Node 공용 순수 모듈.
//
// 입력 input: 화면 폼 값 { name, gender, years, months, grade, registered_on } (모두 문자열, 빈 칸 = '').
// 검증 규칙은 CSV(csv-plan.js validateRow)와 같다. 차이는 두 가지다.
//   - 등록: 프로필이 같은 활성 선수가 있으면 거절하고 후보를 돌려준다. forceNew면 그대로 신규 등록한다 (CSV에는 없음).
//   - 수정: 급수 빈 칸은 "급수 없음"으로 지운다. CSV처럼 기존 값을 유지하지 않는다.
// 구력·등록일 빈 칸은 등록에서 0개월·오늘, 수정에서는 기존 값을 유지한다.
import { validateRow, profileMatches, todaySeoul } from './csv-plan.js';
import { normalizeName, playerDisplayName, resolveNewName } from './names.js';

const DIRECT_ROW = 1; // apply_player_ops의 row 필드는 되돌려주기만 하므로 고정값을 쓴다.

// 반환:
//   { ok: true, op, displayName, autoAssigned, sameProfile: [players] }   sameProfile은 forceNew일 때만 채워진다
//   { ok: false, code: 'invalid_player', errors }
//   { ok: false, code: 'same_profile_exists', candidates: [players] }
//   { ok: false, code: 'name_taken' | 'suffix_exhausted' }
export function planDirectCreate(roster, input, { forceNew = false } = {}, now = new Date()) {
  const { errors, value } = validateRow({ row: DIRECT_ROW, id: '', ...input });
  if (errors.length) return { ok: false, code: 'invalid_player', errors };

  const normalized = normalizeName(input.name);
  const active = roster.filter((p) => p.deleted_at == null);
  const matches = active.filter((p) => p.base_name === normalized.base && profileMatches(p, value));
  if (matches.length && !forceNew) return { ok: false, code: 'same_profile_exists', candidates: matches };

  const resolved = resolveNewName(normalized, roster);
  if (!resolved.ok) {
    return { ok: false, code: resolved.code === 'english_duplicate' ? 'name_taken' : 'suffix_exhausted' };
  }

  return {
    ok: true,
    op: {
      op: 'insert',
      row: DIRECT_ROW,
      ref: `new:${DIRECT_ROW}`,
      base_name: resolved.base,
      suffix: resolved.suffix,
      gender: value.gender,
      experience_months: value.experience ?? 0,
      grade: value.grade,
      registered_on: value.registered_on ?? todaySeoul(now),
    },
    displayName: resolved.display,
    autoAssigned: resolved.autoAssigned,
    sameProfile: forceNew ? matches : [],
  };
}

// 반환:
//   { ok: true, unchanged: true, displayName }
//   { ok: true, op: { op:'update', row, id, changes }, displayName }
//   { ok: false, code: 'player_not_found' | 'invalid_player' | 'name_taken', errors? }
export function planDirectUpdate(roster, id, input, now = new Date()) {
  const target = roster.find((p) => p.deleted_at == null && String(p.id) === String(id));
  if (!target) return { ok: false, code: 'player_not_found' };

  const { errors, value } = validateRow({ row: DIRECT_ROW, id: String(id), ...input });
  if (errors.length) return { ok: false, code: 'invalid_player', errors };

  const normalized = normalizeName(input.name);
  const next = {
    base_name: normalized.base,
    suffix: normalized.suffix,
    gender: value.gender,
    experience_months: value.experience ?? target.experience_months,
    grade: value.grade,
    registered_on: value.registered_on ?? target.registered_on,
  };
  const changes = {};
  for (const [k, v] of Object.entries(next)) if ((target[k] ?? null) !== v) changes[k] = v;

  const clash = roster.find((p) => p !== target && p.deleted_at == null && playerDisplayName(p) === normalized.display);
  if (clash) return { ok: false, code: 'name_taken' };

  if (Object.keys(changes).length === 0) return { ok: true, unchanged: true, displayName: playerDisplayName(target) };
  return {
    ok: true,
    op: { op: 'update', row: DIRECT_ROW, id: target.id, changes },
    displayName: normalized.display,
  };
}
