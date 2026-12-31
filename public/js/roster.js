// Roster screen helpers (PRD 4.3): DOM-free so unit tests can run them in Node.
// ../shared/ is public/shared/, generated from shared/ by scripts/copy-shared.mjs (npm run build / pretest).
import { decodeCsvBytes, readCsvRows } from '../shared/csv.js';
import { todaySeoul } from '../shared/csv-plan.js';
import { normalizeName, playerDisplayName } from '../shared/names.js';
import { NO_GRADE_LABEL, formatExperience } from '../shared/tags.js';
import { playerMessage, deleteConfirmMessage } from '../shared/messages.js';

export { deleteConfirmMessage };

// Search by display name (4.3.2: deleted players never appear). Case-insensitive substring match on
// the normalized (NFC, invisible characters removed) query; empty query keeps every active player.
export function filterRoster(players, query) {
  const q = normalizeName(query).display.toLowerCase();
  return players
    .filter((p) => p.deleted_at == null)
    .filter((p) => !q || playerDisplayName(p).normalize('NFC').toLowerCase().includes(q));
}

// Roster list line under the name: 성별 · 구력.
export function rosterMeta(p) {
  return `${p.gender} · ${formatExperience(p.experience_months)}`;
}

export function playerLine(p) {
  return `${playerDisplayName(p)} · ${p.gender} · ${p.grade ?? NO_GRADE_LABEL}`;
}

// Uploaded file bytes -> POST /api/players/import body, or a Korean error message.
// Decoding (4.3.3): UTF-8 (BOM or not, fatal) first, CP949/euc-kr when that throws a TypeError.
export function prepareImport(bytes, requestId) {
  let text;
  try {
    text = decodeCsvBytes(bytes);
  } catch {
    return { ok: false, message: '파일을 읽지 못했습니다. UTF-8 또는 CP949 CSV 파일인지 확인하세요.' };
  }
  const parsed = readCsvRows(text);
  if (!parsed.ok) return { ok: false, message: parsed.error.reason };
  if (parsed.rows.length === 0) return { ok: false, message: '올릴 행이 없습니다.' };
  return { ok: true, body: { request_id: requestId, rows: parsed.rows } };
}

const OUTCOME_LABEL = { created: '신규', updated: '수정', unchanged: '변경 없음', existing: '기존 선수', error: '오류' };

// Import response -> { headline, lines } for the result panel (all plain text; rendered via textContent).
export function summarizeImport(body) {
  const counts = body?.summary?.counts;
  if (!counts) return { headline: playerMessage(body?.code), lines: [] };
  const headline = `신규 ${counts.created}명 · 수정 ${counts.updated}명 · 변경 없음 ${counts.unchanged}명 · `
    + `기존 선수 ${counts.existing}명 · 오류 ${counts.error}행`;
  const lines = [];
  for (const r of body.summary.results) {
    const name = r.displayName ?? r.inputName ?? '';
    const notes = [...r.errors.map((e) => `${e.field}: ${e.reason}`), ...r.warnings];
    if (r.outcome === 'unchanged' && notes.length === 0) continue;
    lines.push(`${r.row}행 ${name} — ${OUTCOME_LABEL[r.outcome] ?? r.outcome}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  }
  return { headline, lines };
}

// Delete response -> message to show ('' on success).
export function deleteResultMessage(status, body) {
  return status === 200 && body?.ok ? '' : playerMessage(body?.code);
}

// 4.3.6 안내 (등록 전): "같은 정보의 선수가 있습니다: 김민수 · 남 · B"
export function sameProfileText(players) {
  return `같은 정보의 선수가 있습니다: ${players.map(playerLine).join(', ')}`;
}

// [기존 선수 선택] (4.3.6): 후보가 1명이면 그 선수, 여럿이면 관리자가 고른 선수만. 고르지 않았으면 null.
export function pickExistingCandidate(candidates, selectedId) {
  if (candidates.length === 1) return candidates[0];
  return candidates.find((p) => String(p.id) === String(selectedId ?? '')) ?? null;
}

// 4.3.6 공지 (등록 후, 프로필이 완전히 같은 선수가 있었을 때)
export function sameProfileNotice(players) {
  return `프로필이 완전히 같은 선수가 있습니다: ${players.map(playerLine).join(', ')}`;
}

// Direct register/edit error body -> lines for the form. Field reasons when the server gives them.
export function playerFormErrorLines(body) {
  if (Array.isArray(body?.errors) && body.errors.length) return body.errors.map((e) => `${e.field}: ${e.reason}`);
  return [playerMessage(body?.code)];
}

// Empty 등록일 means today (Asia/Seoul), matching the server/CSV insert default.
export function registeredOnOrToday(value, date = new Date()) {
  return value || todaySeoul(date);
}

// New-player form: blank except 등록일, prefilled with today (Asia/Seoul).
export function newPlayerFormValues(date = new Date()) {
  return { name: '', gender: '', years: '', months: '', grade: '', registered_on: todaySeoul(date) };
}

// Roster player -> form values for editing. Experience is stored in months. A missing 등록일
// is prefilled with today so saving the edit stores it.
export function playerFormValues(p, date = new Date()) {
  const months = p.experience_months ?? 0;
  return {
    name: playerDisplayName(p),
    gender: p.gender,
    years: String(Math.floor(months / 12)),
    months: String(months % 12),
    grade: p.grade ?? '',
    registered_on: registeredOnOrToday(p.registered_on, date),
  };
}

// Seoul-date file name for the download link.
export function exportFileName(date = new Date()) {
  return `players-${todaySeoul(date)}.csv`;
}
