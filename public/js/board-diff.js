// What changed between two session states (plan P7 partial rendering). Pure: no DOM.
// Compares by value, keyed by court_number, player_id and notice match_id, so a fresh object
// with the same content (e.g. a re-fetched server state) is not reported.
//   -> { courts: [court_number...], participants: [player_id...], notices: { added, removed } }

function sameValue(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

function changedKeys(previousItems, nextItems, keyOf) {
  const before = new Map((previousItems ?? []).map((item) => [keyOf(item), item]));
  const after = new Map((nextItems ?? []).map((item) => [keyOf(item), item]));
  const changed = [];
  for (const [key, item] of after) if (!sameValue(before.get(key), item)) changed.push(key);
  for (const key of before.keys()) if (!after.has(key)) changed.push(key);
  return changed;
}

const noticeKey = (notice) => `${notice.match_id}@${notice.court_number}`;

export function diffBoard(previousState, nextState) {
  const beforeNotices = previousState?.notices ?? [];
  const afterNotices = nextState?.notices ?? [];
  const beforeKeys = new Set(beforeNotices.map(noticeKey));
  const afterKeys = new Set(afterNotices.map(noticeKey));
  return {
    courts: changedKeys(previousState?.courts, nextState?.courts, (court) => court.court_number),
    participants: changedKeys(previousState?.participants, nextState?.participants, (p) => p.player_id),
    notices: {
      added: afterNotices.filter((notice) => !beforeKeys.has(noticeKey(notice))),
      removed: beforeNotices.filter((notice) => !afterKeys.has(noticeKey(notice))),
    },
  };
}
