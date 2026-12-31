// ES module port of Matching.gs (v1, Apps Script V8). Shared by browser (optimistic) and server (commit).
// Function bodies are copied verbatim from Matching.gs; only `export` was added.
// Sole logic diff vs v1: the 'closing' session status is removed (PRD 4.2.1 has no "마감 중";
// v1 `close` already goes straight to 'closed', so no v1 command path ever produced 'closing'):
//   - validateSession_: status set is ['active', 'closed']; the "closing needs a match" check is dropped.
//   - resolveMatch_: the "closing -> closed when all courts empty" branch is dropped.
//   - changeSession_: the "closing allows complete/close" exception is dropped.
// Added rule vs v1: chooseTeams_ never pits an all-male pair against an all-female pair, in any mode.
// CommandError_ is ported from Code.gs (same fields: message, refreshRequired) and also exported as CommandError.

export class CommandError_ extends Error {
  constructor(message, refreshRequired = false) {
    super(message);
    this.refreshRequired = refreshRequired;
  }
}

export { CommandError_ as CommandError };

export const MAX_PARTICIPANTS_ = 40;
export const MAX_COURTS_ = 8;
export const MATCHING_MODES_ = ['balanced_random', 'random'];
export const ABSENCE_STATUSES_ = ['resting', 'left'];

export function courtCountIsValid_(count) {
  return Number.isInteger(count) && count >= 1 && count <= MAX_COURTS_;
}

export function participantFromRoster_(player, status) {
  return {
    player_id: player.player_id,
    name: player.name,
    experience_months: player.experience_months,
    gender: player.gender,
    status,
    pending_status: null,
  };
}

export function validateSession_(sessionId, state) {
  const valid = (condition) => {
    if (!condition) throw new Error('저장된 모임 상태에 오류가 있습니다.');
  };

  valid(typeof sessionId === 'string' && sessionId.length > 0);
  valid(state && ['active', 'closed'].includes(state.status));
  valid(courtCountIsValid_(state.target_court_count) && MATCHING_MODES_.includes(state.matching_mode));
  valid(Number.isSafeInteger(state.next_match_number) && state.next_match_number > 0);
  valid(Array.isArray(state.participants) && state.participants.length <= MAX_PARTICIPANTS_);
  valid(Array.isArray(state.queue) && Array.isArray(state.courts));

  const participants = new Map();
  let waitingCount = 0;
  let playingCount = 0;
  for (const player of state.participants) {
    valid(player && typeof player.player_id === 'string' && player.player_id.length > 0);
    valid(!participants.has(player.player_id));
    valid(typeof player.name === 'string' && player.name.trim().length > 0);
    valid(Number.isSafeInteger(player.experience_months) && player.experience_months >= 0);
    valid(['male', 'female'].includes(player.gender));
    valid(['waiting', 'playing', ...ABSENCE_STATUSES_].includes(player.status));
    valid(player.pending_status === null ||
      (player.status === 'playing' && ABSENCE_STATUSES_.includes(player.pending_status)));
    participants.set(player.player_id, player);
    if (player.status === 'waiting') waitingCount++;
    if (player.status === 'playing') playingCount++;
  }

  valid(state.queue.length === waitingCount && new Set(state.queue).size === waitingCount);
  valid(state.queue.every((id) => participants.get(id)?.status === 'waiting'));

  const courtNumbers = new Set();
  const playingIds = new Set();
  const matchIds = new Set();
  const matchPrefix = `${sessionId}-`;
  for (const court of state.courts) {
    valid(court && courtCountIsValid_(court.court_number) && !courtNumbers.has(court.court_number));
    courtNumbers.add(court.court_number);
    const status = court.court_number <= state.target_court_count
      ? 'enabled' : court.match ? 'retiring' : 'disabled';
    valid(court.status === status);
    if (court.match === null) continue;

    const match = court.match;
    valid(match && typeof match.match_id === 'string' && match.match_id.startsWith(matchPrefix));
    const serial = match.match_id.slice(matchPrefix.length);
    const number = Number(serial);
    valid(Number.isSafeInteger(number) && number >= 1 && number < state.next_match_number);
    valid(String(number) === serial && !matchIds.has(match.match_id));
    matchIds.add(match.match_id);
    valid(Array.isArray(match.selection_order) && match.selection_order.length === 4);
    valid(teamsMatchSelection_(match.selection_order, match.team_a, match.team_b));
    for (const id of match.selection_order) {
      valid(!playingIds.has(id) && participants.get(id)?.status === 'playing');
      playingIds.add(id);
    }
  }

  for (let number = 1; number <= state.target_court_count; number++) valid(courtNumbers.has(number));
  valid(playingIds.size === playingCount);
  valid(state.status !== 'closed' || matchIds.size === 0);
}

export function teamsMatchSelection_(selection, teamA, teamB) {
  if (!Array.isArray(teamA) || teamA.length !== 2 || !Array.isArray(teamB) || teamB.length !== 2) {
    return false;
  }
  const ids = new Set([...teamA, ...teamB]);
  return ids.size === 4 && new Set(selection).size === 4 && selection.every((id) => ids.has(id));
}

export function sameTeamOrder_(first, second) {
  return Array.isArray(first) && first.length === second.length && first.every((id, i) => id === second[i]);
}

// 남복 vs 여복: one pair all male, the other all female.
export function isMenVersusWomen_([first, second], participants) {
  const gender = (id) => participants.get(id).gender;
  return gender(first[0]) === gender(first[1]) && gender(second[0]) === gender(second[1]) &&
    gender(first[0]) !== gender(second[0]);
}

export function chooseTeams_(selection, participants, mode, random) {
  const [a, b, c, d] = selection;
  let pairings = [[[a, b], [c, d]], [[a, c], [b, d]], [[a, d], [b, c]]];
  // Only a 2 men + 2 women court has such a pairing, and its other two are both mixed doubles,
  // so at least two pairings always remain.
  pairings = pairings.filter((pairing) => !isMenVersusWomen_(pairing, participants));
  if (mode === 'balanced_random') {
    // Split before adding so even two maximum safe month counts compare exactly.
    const base = 2 ** 26;
    const months = (id) => participants.get(id).experience_months;
    const gaps = pairings.map(([[first, second], [third, fourth]]) => {
      const values = [months(first), months(second), months(third), months(fourth)];
      const [aHigh, bHigh, cHigh, dHigh] = values.map((value) => Math.floor(value / base));
      const [aLow, bLow, cLow, dLow] = values.map((value) => value % base);
      const rawLow = aLow + bLow - cLow - dLow;
      const carry = Math.floor(rawLow / base);
      const high = aHigh + bHigh - cHigh - dHigh + carry;
      const low = rawLow - carry * base;
      if (high >= 0) return [high, low];
      return low === 0 ? [-high, 0] : [-high - 1, base - low];
    });
    const compare = (left, right) => left[0] - right[0] || left[1] - right[1];
    const min = gaps.reduce((best, gap) => compare(gap, best) < 0 ? gap : best);
    pairings = pairings.filter((_, i) => compare(gaps[i], min) === 0);
  }
  return pairings[Math.floor(random() * pairings.length)];
}

export function fillCourts_(sessionId, state, random, mixSmallGroup = false) {
  validateSession_(sessionId, state);
  if (state.status !== 'active') return;

  const participants = new Map(state.participants.map((player) => [player.player_id, player]));
  const vacant = state.courts.filter((court) => court.status === 'enabled' && court.match === null)
    .sort((first, second) => first.court_number - second.court_number);
  for (const court of vacant) {
    if (state.queue.length < 4) break;
    if (state.next_match_number === Number.MAX_SAFE_INTEGER) throw new Error('경기 번호 한도를 초과했습니다.');
    let selection;
    if (mixSmallGroup && state.target_court_count === 1 && state.queue.length > 4 && state.queue.length <= 8 &&
        state.courts.every(slot => slot.match === null)) {
      // Keep the first two waiting positions and draw the other two without replacement.
      const candidates = state.queue.slice(2);
      const first = candidates.splice(Math.floor(random() * candidates.length), 1)[0];
      const second = candidates[Math.floor(random() * candidates.length)];
      const chosen = new Set([...state.queue.slice(0, 2), first, second]);
      selection = state.queue.filter(id => chosen.has(id));
      state.queue = state.queue.filter(id => !chosen.has(id));
    } else {
      selection = state.queue.splice(0, 4);
    }
    const [team_a, team_b] = chooseTeams_(selection, participants, state.matching_mode, random);
    court.match = {
      match_id: `${sessionId}-${state.next_match_number++}`,
      selection_order: selection,
      team_a,
      team_b,
    };
    for (const id of selection) participants.get(id).status = 'playing';
  }
}

export function startSession_(sessionId, players, courtCount, mode, random = Math.random) {
  if (!courtCountIsValid_(courtCount) || !MATCHING_MODES_.includes(mode)) {
    throw new CommandError_('코트 수와 매칭 방식을 확인해 주세요.');
  }
  if (!Array.isArray(players) || players.length > MAX_PARTICIPANTS_ ||
    players.some((player) => player?.is_active !== true || !['waiting', 'resting'].includes(player.status)) ||
    new Set(players.map((player) => player.player_id)).size !== players.length) {
    throw new CommandError_('출석 명단을 확인해 주세요.');
  }

  const state = {
    status: 'active',
    target_court_count: courtCount,
    matching_mode: mode,
    participants: players.map((player) => participantFromRoster_(player, player.status)),
    queue: players.filter((player) => player.status === 'waiting').map((player) => player.player_id),
    courts: Array.from({length: MAX_COURTS_}, (_, index) => ({
      court_number: index + 1,
      status: index < courtCount ? 'enabled' : 'disabled',
      match: null,
    })),
    next_match_number: 1,
  };
  validateSession_(sessionId, state);
  for (let i = state.queue.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
  }
  fillCourts_(sessionId, state, random);
  validateSession_(sessionId, state);
  return state;
}

export function resolveMatch_(state, court, immediatePlayerId, immediateStatus) {
  const byId = new Map(state.participants.map((player) => [player.player_id, player]));
  for (const id of court.match.selection_order) {
    const player = byId.get(id);
    player.status = (id === immediatePlayerId ? immediateStatus : player.pending_status) ?? 'waiting';
    player.pending_status = null;
    if (player.status === 'waiting') state.queue.push(id);
  }
  court.match = null;
  if (court.status === 'retiring') court.status = 'disabled';
}

export function applyManualRematch_(state, match, payload) {
  const { replacements = [], team_a, team_b } = payload;
  if (!Array.isArray(replacements) || replacements.length > match.selection_order.length) {
    throw new CommandError_('교체할 선수와 대기자를 확인해 주세요.');
  }
  const byId = new Map(state.participants.map((entry) => [entry.player_id, entry]));
  const incomingByOutgoing = new Map();
  const outgoingByIncoming = new Map();
  for (const replacement of replacements) {
    const { outgoing_id, incoming_id } = replacement ?? {};
    if (incomingByOutgoing.has(outgoing_id) || outgoingByIncoming.has(incoming_id)) {
      throw new CommandError_('현재 코트 선수와 대기자를 한 번씩 지정해 주세요.');
    }
    if (!match.selection_order.includes(outgoing_id) || !state.queue.includes(incoming_id)) {
      throw new CommandError_('선택한 코트 선수 또는 대기자가 변경되었습니다.', true);
    }
    incomingByOutgoing.set(outgoing_id, incoming_id);
    outgoingByIncoming.set(incoming_id, outgoing_id);
  }

  const selection = match.selection_order.map((id) => incomingByOutgoing.get(id) ?? id);
  if (!teamsMatchSelection_(selection, team_a, team_b)) {
    throw new CommandError_('선택한 선수 네 명을 두 팀으로 나눠 주세요.');
  }

  if (replacements.length) {
    for (const [outgoingId, incomingId] of incomingByOutgoing) {
      const outgoing = byId.get(outgoingId);
      outgoing.status = 'waiting';
      outgoing.pending_status = null;
      byId.get(incomingId).status = 'playing';
    }
    state.queue = state.queue.map((id) => outgoingByIncoming.get(id) ?? id);
    match.selection_order = selection;
  }
  match.team_a = [...team_a];
  match.team_b = [...team_b];
}

export function changeSession_(sessionId, state, command, rosterPlayer, random = Math.random) {
  validateSession_(sessionId, state);
  if (!command || command.session_id !== sessionId) throw new CommandError_('현재 모임을 확인해 주세요.', true);
  const {action, expected = {}, payload = {}, player_id, court_number, match_id} = command;
  if (state.status !== 'active') {
    throw new CommandError_('현재 모임 상태에서는 이 조작을 할 수 없습니다.', true);
  }

  const player = state.participants.find((entry) => entry.player_id === player_id);
  const court = state.courts.find((entry) => entry.court_number === court_number);
  const match = court?.match;
  if (['schedule_status', 'leave_match', 'complete', 'rematch'].includes(action) &&
    (!match || match.match_id !== match_id)) {
    throw new CommandError_('해당 코트의 경기가 변경되었습니다.', true);
  }
  if (['schedule_status', 'leave_match'].includes(action) &&
    (!match.selection_order.includes(player_id) || !ABSENCE_STATUSES_.includes(payload?.status))) {
    throw new CommandError_('경기 참가자와 변경 상태를 확인해 주세요.');
  }

  switch (action) {
    case 'join': {
      if (player || rosterPlayer?.player_id !== player_id || !rosterPlayer?.is_active ||
          state.participants.length >= MAX_PARTICIPANTS_) {
        throw new CommandError_('참가자 등록 상태와 당일 출석 한도(40명)를 확인해 주세요.');
      }
      state.participants.push(participantFromRoster_(rosterPlayer, 'waiting'));
      state.queue.push(player_id);
      break;
    }
    case 'set_status': {
      const transitions = {waiting: ['resting', 'left'], resting: ['waiting', 'left'], left: ['waiting']};
      if (!player || player.status !== expected?.status) {
        throw new CommandError_('참가자의 현재 상태를 확인해 주세요.', true);
      }
      if (!transitions[player.status]?.includes(payload?.status)) {
        throw new CommandError_('변경할 참가자 상태를 확인해 주세요.');
      }
      if (player.status === 'waiting') state.queue.splice(state.queue.indexOf(player_id), 1);
      player.status = payload.status;
      if (player.status === 'waiting') state.queue.push(player_id);
      break;
    }
    case 'schedule_status':
      if (player.pending_status !== expected?.pending_status) {
        throw new CommandError_('참가자의 예정 상태가 변경되었습니다.', true);
      }
      player.pending_status = payload.status;
      break;
    case 'complete':
      if (payload?.confirmed !== true) throw new CommandError_('경기 종료를 확인해 주세요.');
      resolveMatch_(state, court);
      break;
    case 'leave_match':
      resolveMatch_(state, court, player_id, payload.status);
      break;
    case 'rematch': {
      if (!sameTeamOrder_(expected?.team_a, match.team_a) || !sameTeamOrder_(expected?.team_b, match.team_b)) {
        throw new CommandError_('현재 팀 편성이 변경되었습니다.', true);
      }
      const method = payload?.method;
      if (method === 'manual') {
        applyManualRematch_(state, match, payload);
      } else if (method === 'random_pool') {
        // 대기자 포함 랜덤: draw 4 from the court's 4 + every waiting player, split at random.
        // Displaced court players take the queue slots of the players who came in.
        const byId = new Map(state.participants.map((entry) => [entry.player_id, entry]));
        const pool = [...match.selection_order, ...state.queue];
        for (let i = pool.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        const chosen = pool.slice(0, match.selection_order.length);
        const outgoing = match.selection_order.filter((id) => !chosen.includes(id));
        const incoming = chosen.filter((id) => !match.selection_order.includes(id));
        const [team_a, team_b] = chooseTeams_(chosen, byId, 'random', random);
        applyManualRematch_(state, match, {
          replacements: outgoing.map((outgoing_id, index) => ({ outgoing_id, incoming_id: incoming[index] })),
          team_a,
          team_b,
        });
      } else {
        if (method !== 'current' && method !== 'random') throw new CommandError_('재편성 방식을 선택해 주세요.');
        const byId = new Map(state.participants.map((entry) => [entry.player_id, entry]));
        const mode = method === 'current' ? state.matching_mode : 'random';
        [match.team_a, match.team_b] = chooseTeams_(match.selection_order, byId, mode, random);
      }
      break;
    }
    case 'settings': {
      if (state.target_court_count !== expected?.target_court_count || state.matching_mode !== expected?.matching_mode) {
        throw new CommandError_('현재 코트 수 또는 매칭 방식이 변경되었습니다.', true);
      }
      if (!courtCountIsValid_(payload?.target_court_count) || !MATCHING_MODES_.includes(payload?.matching_mode)) {
        throw new CommandError_('현재 코트 수와 매칭 방식을 확인해 주세요.');
      }
      state.target_court_count = payload.target_court_count;
      state.matching_mode = payload.matching_mode;
      for (let number = 1; number <= state.target_court_count; number++) {
        if (!state.courts.some((entry) => entry.court_number === number)) {
          state.courts.push({court_number: number, status: 'enabled', match: null});
        }
      }
      for (const slot of state.courts) {
        slot.status = slot.court_number <= state.target_court_count
          ? 'enabled' : slot.match ? 'retiring' : 'disabled';
      }
      break;
    }
    case 'close':
      if (expected?.status !== state.status || payload?.confirmed !== true) {
        throw new CommandError_('종료할 모임을 확인해 주세요.');
      }
      for (const slot of state.courts) {
        slot.match = null;
        if (slot.status === 'retiring') slot.status = 'disabled';
      }
      state.queue = [];
      state.participants = [];
      state.status = 'closed';
      break;
    default:
      throw new CommandError_('지원하지 않는 모임 조작입니다.');
  }

  if (['join', 'set_status', 'complete', 'leave_match', 'settings'].includes(action)) {
    fillCourts_(sessionId, state, random, action === 'complete');
  }
  validateSession_(sessionId, state);
  return state;
}
