// Court / participant display models (plan P7). DOM-free: app.js draws these with textContent.

const COURT_STATUS_LABELS = {
  enabled: '경기 중',
  retiring: '마지막 경기',
  disabled: '사용 안 함',
};
const EMPTY_COURT_LABEL = '빈 코트';
const UNKNOWN_PLAYER = '알 수 없음';

const PARTICIPANT_STATUS_LABELS = {
  waiting: '대기',
  playing: '경기 중',
  resting: '휴식',
  left: '귀가',
};

// playersById: Map player_id -> participant ({ name, ... }).
export function courtModel(court, playersById) {
  const nameOf = (id) => playersById.get(id)?.name ?? UNKNOWN_PLAYER;
  const match = court.match ?? null;
  const empty = match === null;
  return {
    courtNumber: court.court_number,
    title: `${court.court_number}번 코트`,
    status: court.status,
    statusLabel: empty && court.status === 'enabled' ? EMPTY_COURT_LABEL : COURT_STATUS_LABELS[court.status] ?? '',
    empty,
    teamA: empty ? [] : match.team_a.map(nameOf),
    teamB: empty ? [] : match.team_b.map(nameOf),
    selectionOrder: empty ? [] : [...match.selection_order],
  };
}

export function participantModel(participant) {
  return {
    playerId: participant.player_id,
    name: participant.name,
    statusLabel: PARTICIPANT_STATUS_LABELS[participant.status] ?? '',
  };
}

// Waiting players who are certain to be in the next match (mirrors fillCourts_ in shared/matching.js).
// With one court and 5-8 people left after the match, only the first two are fixed; the rest are drawn.
export function nextMatchPlayers(state) {
  if (state?.status !== 'active') return [];
  let certain = 4;
  if (state.target_court_count === 1) {
    const playing = state.courts.flatMap((court) => court.match?.selection_order ?? []);
    const pending = new Map(state.participants.map((p) => [p.player_id, p.pending_status]));
    const after = state.queue.length + playing.filter((id) => !pending.get(id)).length;
    if (playing.length && after > 4 && after <= 8) certain = 2;
  }
  return state.queue.slice(0, certain);
}
