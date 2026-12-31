// Session operation view models (PRD 2, 4.2, 4.4; v1 Index.html operation flow). DOM-free:
// maps session state / roster rows to { label, command, args } that app.js turns into
// [data-mutation] buttons calling enqueueSessionCommand(command, args).
import { playerDisplayName } from '../shared/names.js';
import { formatExperience } from '../shared/tags.js';
import { MAX_PARTICIPANTS_ } from '../shared/matching.js';

export const MATCHING_MODE_OPTIONS = [['balanced_random', '균형 랜덤'], ['random', '완전 랜덤']];
export const DEFAULT_COURT_COUNT = 4;
export const DEFAULT_MATCHING_MODE = 'balanced_random';

const GENDER = { 남: 'male', 여: 'female', male: 'male', female: 'female' };

// What the badge next to a player's name shows on the board and the waiting list.
export const BADGE_MODE_OPTIONS = [['grade', '급수 표시'], ['experience', '구력 표시'], ['none', '표시 안 함']];

// Roster row -> badge text; '' hides the badge.
export function badgeText(rosterPlayer, mode) {
  if (!rosterPlayer) return '';
  if (mode === 'grade') return rosterPlayer.grade ?? '';
  if (mode === 'experience') return formatExperience(rosterPlayer.experience_months ?? 0);
  return '';
}

// Saved choice, falling back to the former show/hide setting ('1' = hidden).
export function initialBadgeMode(saved, legacyHidden) {
  if (BADGE_MODE_OPTIONS.some(([value]) => value === saved)) return saved;
  return legacyHidden === '1' ? 'none' : 'grade';
}

// PRD 4.2: an active session opens the 경기 화면; none (null or closed) opens the 준비 화면.
export function screenForSession(state) {
  return state?.status === 'active' ? 'board' : 'prep';
}

// Roster row (GET /api/players) -> session player (start_session attendance / join player).
export function sessionPlayer(rosterPlayer, status) {
  const player = {
    player_id: rosterPlayer.id,
    name: playerDisplayName(rosterPlayer),
    experience_months: rosterPlayer.experience_months ?? 0,
    gender: GENDER[rosterPlayer.gender],
    is_active: rosterPlayer.deleted_at == null,
  };
  if (status !== undefined) player.status = status;
  return player;
}

// 준비 화면 [모임 시작]. attendance: Set of roster ids. Returns { ok, args } or { ok: false, message }.
export function startSessionArgs({ sessionId, roster, attendance, courtCount, mode }) {
  const players = roster.filter((p) => p.deleted_at == null && attendance.has(p.id));
  if (players.length === 0) return { ok: false, message: '참가할 선수를 1명 이상 고르세요.' };
  if (players.length > MAX_PARTICIPANTS_) return { ok: false, message: '참가자는 최대 40명까지 고를 수 있습니다.' };
  return {
    ok: true,
    args: {
      session_id: sessionId,
      court_count: Number(courtCount),
      mode,
      attendance: players.map((p) => sessionPlayer(p, 'waiting')),
    },
  };
}

// Roster row during a session: [참가] (join) for a player not yet in today's attendance.
export function rosterSessionAction(state, rosterPlayer) {
  if (state?.status !== 'active') return null;
  if (state.participants.some((p) => p.player_id === rosterPlayer.id)) return null;
  if (state.participants.length >= MAX_PARTICIPANTS_) return null;
  return {
    label: '참가',
    command: 'join',
    args: { session_id: state.session_id, player_id: rosterPlayer.id, player: sessionPlayer(rosterPlayer) },
  };
}

// Participant list (v1 statusActions + roster 참석): waiting -> 휴식/귀가, resting -> 복귀/귀가, left -> 참가.
// Playing participants are handled on their court (playerMatchActions).
export function participantActions(state, participant) {
  const change = (label, status, extra = {}) => ({
    label,
    command: 'set_status',
    args: {
      session_id: state.session_id,
      player_id: participant.player_id,
      expected: { status: participant.status },
      payload: { status },
    },
    ...extra,
  });
  const leave = change('귀가', 'left', { danger: true, confirm: `${participant.name}님을 귀가 처리할까요?` });
  if (participant.status === 'waiting') return [change('휴식', 'resting'), leave];
  if (participant.status === 'resting') return [change('복귀', 'waiting'), leave];
  if (participant.status === 'left') return [change('참가', 'waiting')];
  return [];
}

// Court actions: [경기 종료] + 팀 변경 [대기자 포함 랜덤] (court 4 + waiting players, random 4, random split).
export function courtActions(state, court) {
  if (!court.match) return [];
  const base = { session_id: state.session_id, court_number: court.court_number, match_id: court.match.match_id };
  return [
    {
      label: '경기 종료',
      command: 'complete',
      args: { ...base, payload: { confirmed: true } },
      primary: true,
      confirm: `${court.court_number}번 코트 경기를 종료할까요?`,
    },
    {
      label: '대기자 포함 랜덤',
      command: 'rematch',
      args: {
        ...base,
        expected: { team_a: court.match.team_a, team_b: court.match.team_b },
        payload: { method: 'random_pool' },
      },
    },
  ];
}

// Explicit teams [a1, a2, b1, b2] -> 'manual' rematch. Picks outside the court must be waiting;
// court players left out go back to the queue in the incoming players' slots.
// Returns { ok: true, action } or { ok: false, message }.
export function manualTeamsAction(state, court, picks, label = '팀 적용') {
  const { match } = court;
  if (!match) return { ok: false, message: '진행 중인 경기가 없습니다.' };
  if (picks.length !== 4 || picks.some((id) => !id) || new Set(picks).size !== 4) {
    return { ok: false, message: '서로 다른 선수 4명을 골라 주세요.' };
  }
  const incoming = picks.filter((id) => !match.selection_order.includes(id));
  if (incoming.some((id) => !state.queue.includes(id))) {
    return { ok: false, message: '대기 중인 선수만 코트에 넣을 수 있습니다.' };
  }
  const outgoing = match.selection_order.filter((id) => !picks.includes(id));
  return {
    ok: true,
    action: {
      label,
      command: 'rematch',
      args: {
        session_id: state.session_id,
        court_number: court.court_number,
        match_id: match.match_id,
        expected: { team_a: match.team_a, team_b: match.team_b },
        payload: {
          method: 'manual',
          replacements: outgoing.map((outgoing_id, i) => ({ outgoing_id, incoming_id: incoming[i] })),
          team_a: picks.slice(0, 2),
          team_b: picks.slice(2),
        },
      },
    },
  };
}

// 선수 교체 (v1 manual rematch): swap one court player for one waiting player, keeping team slots.
export function swapAction(state, court, outgoingId, incomingId) {
  const { match } = court;
  if (!match || !match.selection_order.includes(outgoingId) || !state.queue.includes(incomingId)) return null;
  const swap = (team) => team.map((id) => (id === outgoingId ? incomingId : id));
  const result = manualTeamsAction(state, court, [...swap(match.team_a), ...swap(match.team_b)], '교체');
  return result.ok ? result.action : null;
}

// [선수 조정] 상대 팀 선수와 맞바꾸기: two court players on different teams trade slots.
export function teamSwapAction(state, court, firstId, secondId) {
  const { match } = court;
  if (!match) return null;
  const inA = (id) => match.team_a.includes(id);
  if (!match.selection_order.includes(firstId) || !match.selection_order.includes(secondId) ||
      inA(firstId) === inA(secondId)) return null;
  const swap = (team) => team.map((id) => (id === firstId ? secondId : id === secondId ? firstId : id));
  const result = manualTeamsAction(state, court, [...swap(match.team_a), ...swap(match.team_b)], '팀 맞바꾸기');
  return result.ok ? result.action : null;
}

export function settingsAction(state, courtCount, mode) {
  return {
    command: 'settings',
    args: {
      session_id: state.session_id,
      expected: { target_court_count: state.target_court_count, matching_mode: state.matching_mode },
      payload: { target_court_count: Number(courtCount), matching_mode: mode },
    },
  };
}

export const CLOSE_CONFIRM_MESSAGE = '모임을 마감할까요? 진행 중인 모든 경기가 즉시 종료됩니다.';

export function closeAction(state) {
  return {
    command: 'close',
    args: { session_id: state.session_id, expected: { status: state.status }, payload: { confirmed: true } },
    confirm: CLOSE_CONFIRM_MESSAGE,
  };
}

export function dismissNoticeAction(state, notice) {
  return { command: 'dismiss_notice', args: { session_id: state.session_id, match_id: notice.match_id } };
}
