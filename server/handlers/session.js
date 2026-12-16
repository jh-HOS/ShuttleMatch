import { userClient as defaultUserClient, bearerToken } from '../supabase.js';
import { jsonError, readJson, unauthorized } from '../http.js';
import { applyCommand, isUuid, SESSION_COMMANDS } from '../../shared/session-commands.js';
import { CommandError_ } from '../../shared/matching.js';

const isUint32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xFFFFFFFF;

function validateBody(body) {
  if (!body) return 'invalid_body';
  if (!isUuid(body.request_id)) return 'invalid_request_id';
  if (!Number.isSafeInteger(body.base_version) || body.base_version < 0) return 'invalid_base_version';
  if (!SESSION_COMMANDS.includes(body.command)) return 'invalid_command';
  if (body.args !== undefined && (!body.args || typeof body.args !== 'object' || Array.isArray(body.args))) {
    return 'invalid_args';
  }
  if (!isUint32(body.seed)) return 'invalid_seed';
  return null;
}

const COMMIT_STATUS = { version_conflict: 409, club_not_found: 404 };

// POST /api/session/command { request_id, base_version, command, args, seed } (PRD 4.2.3, plan P5)
// Two round trips: one RLS-scoped read of club_sessions, one commit_session RPC.
// The RPC result (success, stored idempotent result, version_conflict with current state) is
// returned unchanged as the body.
export function createSessionCommandHandler({ userClient = defaultUserClient } = {}) {
  return async function sessionCommand(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    const body = await readJson(request);
    const invalid = validateBody(body);
    if (invalid) return jsonError(400, invalid, 'Invalid session command request');

    const db = userClient(jwt);

    const read = await db.from('club_sessions').select('session_id, status, state, version').maybeSingle();
    if (read.status === 401) return unauthorized();
    if (read.error) throw new Error(`session lookup: ${read.error.message}`);
    const row = read.data;

    let session = { session_id: row?.session_id ?? null, status: row?.status ?? null, state: row?.state ?? null };
    let response = null;
    // Stale base version: the client is behind, or this is a resend of a request that already
    // committed. commit_session decides (stored result vs version_conflict) and writes nothing,
    // so the command is not applied to a state it was not based on.
    if ((row?.version ?? 0) === body.base_version) {
      let next;
      try {
        next = applyCommand(row?.state ?? null, { ...body.args, action: body.command }, body.seed);
      } catch (err) {
        if (!(err instanceof CommandError_)) throw err;
        return Response.json(
          { ok: false, code: 'command_rejected', message: err.message, refresh_required: err.refreshRequired },
          { status: 422 },
        );
      }
      session = { session_id: next.session_id, status: next.status, state: next };
      response = { state: next };
    }

    const { data, error, status } = await db.rpc('commit_session', {
      p_request_id: body.request_id,
      p_base_version: body.base_version,
      p_session_id: session.session_id,
      p_status: session.status,
      p_state: session.state,
      p_response: response,
    });
    if (status === 401) return unauthorized();
    if (error) throw new Error(`commit_session: ${error.message}`);

    return Response.json(data, { status: data?.ok ? 200 : COMMIT_STATUS[data?.code] ?? 409 });
  };
}

export const sessionCommand = createSessionCommandHandler();
