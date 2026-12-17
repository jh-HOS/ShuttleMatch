// PRD 4.3.3 이름 정규화 + 4.3.4 동명이인 알파벳 배정. 브라우저·Node 공용 순수 모듈.

// 보이지 않는 문자: 제어문자, soft hyphen, zero-width, 방향 표시, BOM, 한글 채움 문자 등.
const INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u{AD}\u{34F}\u{61C}\u{115F}\u{1160}\u{17B4}\u{17B5}\u{180E}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{206F}\u{3164}\u{FEFF}\u{FFA0}]/gu;
// 공백 계열(NBSP 등)은 일반 공백으로 바꾼 뒤 앞뒤를 trim 한다.
const ODD_SPACES = /[\u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}]/gu;
const HANGUL = /[\u{1100}-\u{11FF}\u{3131}-\u{318E}\u{A960}-\u{A97F}가-힣\u{D7B0}-\u{D7FF}]/u;
// 끝 글자가 ASCII 알파벳 1자이고 바로 앞 글자는 알파벳·공백이 아닐 때만 "끝에 붙은 한 글자"로 본다.
// (해석: "김민수 A"·"김민수ab"는 접미사로 떼지 않는다)
const TRAILING_LETTER = /^([\s\S]*[^A-Za-z\s])([A-Za-z])$/;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function isHangulName(name) {
  return HANGUL.test(String(name ?? ''));
}

export function displayName(base, suffix) {
  return `${base ?? ''}${suffix ?? ''}`;
}

export function playerDisplayName(p) {
  return displayName(p.base_name, p.suffix);
}

// 반환: { base, suffix, display }
export function normalizeName(raw) {
  const s = String(raw ?? '')
    .replace(INVISIBLE, '')
    .normalize('NFC')
    .replace(ODD_SPACES, ' ')
    .trim();
  if (isHangulName(s)) {
    const m = s.match(TRAILING_LETTER);
    if (m) {
      const suffix = m[2].toUpperCase();
      return { base: m[1], suffix, display: m[1] + suffix };
    }
  }
  return { base: s, suffix: '', display: s };
}

// 사용 중 알파벳 = 활성 선수의 접미사 ('' 제외). 삭제된 선수의 알파벳은 바로 다시 쓸 수 있다.
export function usedSuffixes(baseName, roster) {
  const used = new Set();
  for (const p of roster) {
    if (p.base_name === baseName && p.suffix && p.deleted_at == null) used.add(p.suffix);
  }
  return used;
}

// 반환: { ok: true, suffix } | { ok: false, code: 'suffix_exhausted' }
export function nextSuffix(baseName, roster) {
  const used = usedSuffixes(baseName, roster);
  for (const letter of LETTERS) {
    if (!used.has(letter)) return { ok: true, suffix: letter };
  }
  return { ok: false, code: 'suffix_exhausted' };
}

// 신규 선수 이름 결정 (4.3.4). normalized = normalizeName() 결과.
// 정규화된 이름이 활성 선수의 표시 이름과 완전히 같을 때만 자동 배정한다. 삭제된 선수와는 비교하지 않는다.
// 반환: { ok: true, base, suffix, display, autoAssigned, collidedWith? } | { ok: false, code: 'english_duplicate' | 'suffix_exhausted', collidedWith }
export function resolveNewName(normalized, roster) {
  const collidedWith = roster.find((p) => p.deleted_at == null && playerDisplayName(p) === normalized.display);
  if (!collidedWith) {
    return { ok: true, base: normalized.base, suffix: normalized.suffix, display: normalized.display, autoAssigned: false };
  }
  if (!isHangulName(normalized.base)) return { ok: false, code: 'english_duplicate', collidedWith };
  const next = nextSuffix(normalized.base, roster);
  if (!next.ok) return { ok: false, code: next.code, collidedWith };
  return {
    ok: true,
    base: normalized.base,
    suffix: next.suffix,
    display: displayName(normalized.base, next.suffix),
    autoAssigned: true,
    collidedWith,
  };
}
