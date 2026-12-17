// Session command wrapper (impl plan P5). Pure: no I/O, never mutates its input.
// Browser (optimistic) and server (commit) both run applyCommand with the same seed, so they
// compute the same next state. Assignment rules stay in shared/matching.js (v1 Matching.gs port);
// this module only adds:
//   - session state envelope: the matching state plus `session_id` and `notices`
//   - start_session (v1 Code.gs saveSessionCommand_ checks) and the new dismiss_notice command
//   - assignment notices (PRD 4.4.2), kept outside the assignment rules
//
// Stored state = matching state (validateSession_ shape) + {
//   session_id: uuid string (also the match_id prefix),
//   notices: [{ match_id, court_number }]  // match_id order; the UI shows the first NOTICE_DISPLAY_LIMIT
// }
import { CommandError_, startSession_, changeSession_, MAX_PARTICIPANTS_ } from './matching.js';
import { seededRandom } from './seeded-random.js';

export const NOTICE_DISPLAY_LIMIT = 2;

export const SESSION_COMMANDS = [
  'start_session', 'join', 'set_status', 'schedule_status', 'complete',
  'leave_match', 'rematch', 'settings', 'close', 'dismiss_notice',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);

const matchSerial = (matchId) => Number(matchId.slice(matchId.lastIndexOf('-') + 1));

function activeMatches(state) {
  const matches = new Map();
  for (const court of state?.courts ?? []) {
    if (court.match) matches.set(court.match.match_id, court.court_number);
  }
  return matches;
}

// Notices follow the courts: a match that left its court (complete, leave_match, close) loses its
// notice, and every newly assigned match gets one. Dismissed notices are not re-added because
// their match was already on a court before this command.
function nextNotices(before, after) {
  const previous = activeMatches(before);
  const current = activeMatches(after);
  const kept = (before?.notices ?? [])
    .filter((notice) => current.get(notice.match_id) === notice.court_number);
  const added = [...current]
    .filter(([matchId]) => !previous.has(matchId))
    .map(([match_id, court_number]) => ({ match_id, court_number }));
  return [...kept, ...added].sort((a, b) => matchSerial(a.match_id) - matchSerial(b.match_id));
}

// The notices the UI shows (PRD 4.4.2: at most two, earliest assigned first).
export function visibleNotices(state) {
  return (state?.notices ?? []).slice(0, NOTICE_DISPLAY_LIMIT);
}

function startSession(current, command, random) {
  if (current && current.status !== 'closed') {
    throw new CommandError_('아직 종료되지 않은 모임이 있습니다.', true);
  }
  const { session_id: sessionId, attendance, court_count, mode } = command;
  if (!isUuid(sessionId)) throw new CommandError_('모임 ID를 확인해 주세요.');
  if (sessionId === current?.session_id) throw new CommandError_('새 모임 ID가 필요합니다.');
  if (!Array.isArray(attendance) || attendance.length > MAX_PARTICIPANTS_) {
    throw new CommandError_('출석 명단은 최대 40명입니다.');
  }
  const state = startSession_(sessionId, attendance, court_count, mode, random);
  return { ...state, session_id: sessionId, notices: [] };
}

// applyCommand(state, command, seed) -> next state (new object).
//   state:   stored session state, or null when the club has never started a session
//   command: { action, ...fields } — v1 command fields (session_id, player_id, court_number,
//            match_id, expected, payload) plus:
//              start_session: { session_id (new uuid), attendance: [roster player + status], court_count, mode }
//              join:          { player: roster player ({ player_id, name, experience_months, gender, is_active }) }
//              dismiss_notice: { session_id, match_id }
//   seed:    uint32; the only source of randomness
// Throws CommandError_ (refreshRequired when the client view is stale) on a rejected command.
export function applyCommand(state, command, seed) {
  const random = seededRandom(seed);
  const current = state ? structuredClone(state) : null;
  const cmd = structuredClone(command ?? {});

  if (!SESSION_COMMANDS.includes(cmd.action)) throw new CommandError_('지원하지 않는 모임 조작입니다.');

  let next;
  if (cmd.action === 'start_session') {
    next = startSession(current, cmd, random);
  } else {
    if (!current || current.status !== 'active') {
      throw new CommandError_('조작할 진행 중인 모임이 없습니다.', true);
    }
    if (cmd.session_id !== current.session_id) throw new CommandError_('현재 모임을 확인해 주세요.', true);

    if (cmd.action === 'dismiss_notice') {
      // Idempotent: dismissing a notice that is already gone changes nothing.
      return { ...current, notices: (current.notices ?? []).filter((n) => n.match_id !== cmd.match_id) };
    }
    const { player, ...matchingCommand } = cmd;
    next = changeSession_(current.session_id, current, matchingCommand, player, random);
  }

  next.notices = nextNotices(state, next);
  return next;
}
