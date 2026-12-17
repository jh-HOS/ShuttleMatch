// PRD 4.3.5 구분 태그. 브라우저·Node 공용 순수 모듈.
import { playerDisplayName } from './names.js';

export const NO_GRADE_LABEL = '급수없음';

export function formatExperience(months) {
  const m = Number(months) || 0;
  const y = Math.floor(m / 12);
  const r = m % 12;
  if (y > 0 && r > 0) return `${y}년 ${r}개월`;
  if (y > 0) return `${y}년`;
  return `${r}개월`;
}

// 비교 순서: 성별 → 급수 → 구력 → 등록일. 빈 급수는 "급수없음" 하나의 값으로 비교한다.
const FIELDS = [
  (p) => p.gender,
  (p) => p.grade || NO_GRADE_LABEL,
  (p) => formatExperience(p.experience_months),
  (p) => String(p.registered_on ?? ''),
];

// 반환: Map<id, string[]> — 기본 이름이 같은 활성 선수가 2명 이상인 그룹의 구성원만 포함.
export function distinguishTags(players) {
  const groups = new Map();
  for (const p of players) {
    if (p.deleted_at != null) continue;
    if (!groups.has(p.base_name)) groups.set(p.base_name, []);
    groups.get(p.base_name).push(p);
  }
  const tags = new Map();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    let depth = FIELDS.length; // 4개로도 구분 안 되면 전원 4개 항목
    for (let k = 1; k <= FIELDS.length; k++) {
      const keys = new Set(members.map((p) => FIELDS.slice(0, k).map((f) => f(p)).join('\u0001')));
      if (keys.size === members.length) { depth = k; break; }
    }
    for (const p of members) tags.set(p.id, FIELDS.slice(0, depth).map((f) => f(p)));
  }
  return tags;
}

// 예: "김민수A · 여 · B". 태그가 없으면 표시 이름만.
export function formatTagged(player, tags = []) {
  return [playerDisplayName(player), ...tags].join(' · ');
}
