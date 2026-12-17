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
