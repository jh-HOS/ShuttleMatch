// Two-club merge (PRD 4.1.1, plan P4 / R-3).
// ticket/preview run as the caller (userClient + security definer RPCs); only discard
// uses the service role (PRD 4.1.3), to consume the ticket and delete the discarded user.
import { createHash, randomBytes } from 'node:crypto';
import {
  userClient as defaultUserClient,
  adminClient as defaultAdminClient,
  bearerToken,
} from '../supabase.js';
import { jsonError, readJson, unauthorized } from '../http.js';

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

const ticketInvalid = () =>
  jsonError(400, 'ticket_invalid', 'The merge code is invalid, expired or already used');
const ticketSameUser = () =>
  jsonError(400, 'ticket_same_user', 'Log in with the other account to continue the merge');
const nameMismatch = () =>
  jsonError(400, 'name_mismatch', 'The typed club name does not match the club to discard');

const sameName = (typed, actual) =>
  typeof typed === 'string' && typeof actual === 'string'
  && typed.trim().normalize('NFC') === actual.normalize('NFC');

function readToken(body) {
  return typeof body?.token === 'string' && body.token.length > 0 ? body.token : null;
}

async function callerClubSummary(db) {
  const club = await db.from('clubs').select('id, name').maybeSingle();
  if (club.status === 401) return { unauthorized: true };
  if (club.error) throw new Error(`merge club lookup: ${club.error.message}`);
  if (!club.data) return { club: null };

  const players = await db
    .from('players')
    .select('id', { count: 'exact', head: true })
    .eq('club_id', club.data.id)
    .is('deleted_at', null);
  if (players.error) throw new Error(`merge player count: ${players.error.message}`);

  const session = await db
    .from('club_sessions')
    .select('status')
    .eq('club_id', club.data.id)
    .maybeSingle();
  if (session.error) throw new Error(`merge session lookup: ${session.error.message}`);

  return {
    club: {
      id: club.data.id,
      name: club.data.name,
      player_count: players.count ?? 0,
      has_active_session: session.data?.status === 'active',
    },
  };
}

// Calls inspect_merge_ticket as the caller. Returns a Response on rejection, else owner_club.
async function inspect(db, token) {
  const { data, error, status } = await db.rpc('inspect_merge_ticket', { p_token_hash: hashToken(token) });
  if (status === 401) return { response: unauthorized() };
  if (error) throw new Error(`inspect_merge_ticket: ${error.message}`);
  if (data?.ok) return { ownerClub: data.owner_club ?? null };
  if (data?.code === 'ticket_same_user') return { response: ticketSameUser() };
  return { response: ticketInvalid() };
}

export function createMergeHandlers({
  userClient = defaultUserClient,
  adminClient = defaultAdminClient,
  newToken = () => randomBytes(32).toString('base64url'),
} = {}) {
  // POST /api/merge/ticket (account A) -> { ok, token, expires_at }. The raw token is returned
  // only here; the DB stores its sha256 hash.
  async function ticket(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const token = newToken();
    const { data, error, status } = await userClient(jwt)
      .rpc('issue_merge_ticket', { p_token_hash: hashToken(token) });
    if (status === 401) return unauthorized();
    if (error) throw new Error(`issue_merge_ticket: ${error.message}`);
    if (!data?.ok) return jsonError(404, data?.code ?? 'club_not_found', 'Create a club first');

    return Response.json({ ok: true, token, expires_at: data.expires_at });
  }

  // POST /api/merge/preview { token } (account B) -> both clubs side by side (4.1.1 step 3).
  async function preview(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();
    const token = readToken(await readJson(request));
    if (!token) return ticketInvalid();

    const db = userClient(jwt);
    const inspected = await inspect(db, token);
    if (inspected.response) return inspected.response;

    const mine = await callerClubSummary(db);
    if (mine.unauthorized) return unauthorized();

    return Response.json({ ok: true, owner_club: inspected.ownerClub, my_club: mine.club });
  }

  // POST /api/merge/discard { token, keep: 'A'|'B', discard_name } (account B).
  // A = ticket owner, B = caller. The club of the other side is deleted with its auth user.
  async function discard(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();
    const body = await readJson(request);
    const token = readToken(body);
    if (!token) return ticketInvalid();
    const keep = body.keep;
    if (keep !== 'A' && keep !== 'B') return jsonError(400, 'invalid_keep', "keep must be 'A' or 'B'");

    const db = userClient(jwt);
    const { data: auth, error: authError } = await db.auth.getUser(jwt);
    if (authError || !auth?.user) return unauthorized();
    const callerId = auth.user.id;

    // Pre-check as the caller so a mistyped name does not burn the single-use ticket.
    const inspected = await inspect(db, token);
    if (inspected.response) return inspected.response;
    const mine = await callerClubSummary(db);
    if (mine.unauthorized) return unauthorized();
    const keptClub = keep === 'A' ? inspected.ownerClub : mine.club;
    if (!keptClub) return jsonError(409, 'club_not_found', 'The club to keep does not exist');
    const discardedClub = keep === 'A' ? mine.club : inspected.ownerClub;
    if (!discardedClub) return jsonError(409, 'club_not_found', 'The club to discard no longer exists');
    if (!sameName(body.discard_name, discardedClub.name)) return nameMismatch();

    // Atomic single-use consume (one UPDATE ... RETURNING); null = invalid/used/expired/same user.
    const admin = adminClient();
    const consumed = await admin.rpc('consume_merge_ticket', {
      p_token_hash: hashToken(token),
      p_caller: callerId,
    });
    if (consumed.error) throw new Error(`consume_merge_ticket: ${consumed.error.message}`);
    const ownerId = consumed.data;
    if (!ownerId) return ticketInvalid();

    const discardedUserId = keep === 'A' ? callerId : ownerId;

    // Re-check the typed name against the discarded user's club as stored now (service role).
    const stored = await admin
      .from('clubs')
      .select('id, name')
      .eq('owner_id', discardedUserId)
      .maybeSingle();
    if (stored.error) throw new Error(`merge discard club lookup: ${stored.error.message}`);
    if (!stored.data || !sameName(body.discard_name, stored.data.name)) return nameMismatch();

    // Hard delete (shouldSoftDelete defaults to false); FK cascades remove club, players, session.
    const { error: deleteError } = await admin.auth.admin.deleteUser(discardedUserId);
    if (deleteError) throw new Error(`merge deleteUser: ${deleteError.message}`);

    return Response.json({
      ok: true,
      kept: keep,
      discarded_club: { id: stored.data.id, name: stored.data.name },
      // 4.1.1 steps 5-6: the browser links the discarded side's login method to the kept account.
      relink: {
        sign_out_first: keep === 'A', // caller (B) was deleted; log in as A before linking
        action: 'link_identity',
      },
    });
  }

  return { ticket, preview, discard };
}

export const { ticket: issueTicket, preview: previewMerge, discard: discardMerge } = createMergeHandlers();
