// Withdrawal (DELETE) is the second and last handler allowed to use the service role
// (merge discard is the first); it only ever deletes the verified caller's own user.
import { userClient as defaultUserClient, adminClient as defaultAdminClient, bearerToken } from '../supabase.js';
import { jsonError, readJson, unauthorized } from '../http.js';

export const CLUB_NAME_MAX = 20;

// PRD 4.1.2: trimmed, 1–20 characters (code points, matching Postgres char_length).
export function validateClubName(raw) {
  if (typeof raw !== 'string') return { ok: false, code: 'invalid_name' };
  const name = raw.trim().normalize('NFC');
  const length = [...name].length;
  if (length < 1 || length > CLUB_NAME_MAX) return { ok: false, code: 'invalid_name' };
  return { ok: true, name };
}

const clubExists = () => jsonError(409, 'club_exists', 'This account already has a club');

// POST /api/club { name } -> 201 { ok, club: { id, name } }
export function createClubHandler({ userClient = defaultUserClient } = {}) {
  return async function createClub(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const body = await readJson(request);
    const checked = validateClubName(body?.name);
    if (!checked.ok) {
      return jsonError(400, checked.code, `Club name must be 1-${CLUB_NAME_MAX} characters`);
    }

    const db = userClient(jwt);

    const existing = await db.from('clubs').select('id').maybeSingle();
    if (existing.status === 401) return unauthorized();
    if (existing.error) throw new Error(`club lookup: ${existing.error.message}`);
    if (existing.data) return clubExists();

    // owner_id has no SQL default; take it from the Auth-server-verified user (RLS re-checks it).
    const { data: auth, error: authError } = await db.auth.getUser(jwt);
    if (authError || !auth?.user) return unauthorized();

    const { data, error } = await db
      .from('clubs')
      .insert({ owner_id: auth.user.id, name: checked.name })
      .select('id, name')
      .single();
    // 23505: clubs.owner_id unique — a concurrent create won the race.
    if (error?.code === '23505') return clubExists();
    if (error?.code === '23514') return jsonError(400, 'invalid_name', 'Invalid club name');
    if (error) throw new Error(`club insert: ${error.message}`);

    return Response.json({ ok: true, club: { id: data.id, name: data.name } }, { status: 201 });
  };
}

export const createClub = createClubHandler();

// Same normalization as the merge discard name check.
const sameName = (typed, actual) =>
  typeof typed === 'string' && typeof actual === 'string'
  && typed.trim().normalize('NFC') === actual.normalize('NFC');

// DELETE /api/club { name } -> 200 { ok } (PRD 4.6 withdrawal). Hard-deletes the caller's auth
// user; FK cascades remove the club, players, sessions and merge tickets. No grace period.
export function deleteClubHandler({ userClient = defaultUserClient, adminClient = defaultAdminClient } = {}) {
  return async function deleteClub(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();
    const body = await readJson(request);

    const db = userClient(jwt);
    const { data: auth, error: authError } = await db.auth.getUser(jwt);
    if (authError || !auth?.user) return unauthorized();
    const callerId = auth.user.id;

    // RLS: only the caller's own club is visible.
    const club = await db.from('clubs').select('id, name').maybeSingle();
    if (club.status === 401) return unauthorized();
    if (club.error) throw new Error(`club lookup: ${club.error.message}`);
    if (!club.data) return jsonError(404, 'club_not_found', 'This account has no club');
    if (!sameName(body?.name, club.data.name)) {
      return jsonError(400, 'name_mismatch', 'The typed club name does not match');
    }

    const { error } = await adminClient().auth.admin.deleteUser(callerId);
    if (error) throw new Error(`withdraw deleteUser: ${error.message}`);
    return Response.json({ ok: true });
  };
}

export const deleteClub = deleteClubHandler();
