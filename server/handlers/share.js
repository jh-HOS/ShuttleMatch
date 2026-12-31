// Read-only share links (valid until the session is closed, 24 hours at most). The raw token is returned to the owner once; the DB keeps
// only its sha256 hash (same scheme as merge tickets).
import { randomBytes } from 'node:crypto';
import { userClient as defaultUserClient, anonClient as defaultAnonClient, bearerToken } from '../supabase.js';
import { jsonError, unauthorized } from '../http.js';
import { hashToken } from './merge.js';

// POST /api/share -> 201 { ok, token, expires_at }
export function createShareHandler({ userClient = defaultUserClient, newToken = () => randomBytes(24).toString('base64url') } = {}) {
  return async function createShare(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();
    const token = newToken();
    const { data, error, status } = await userClient(jwt).rpc('create_share_link', { p_token_hash: hashToken(token) });
    if (status === 401) return unauthorized();
    if (error) throw new Error(`create_share_link: ${error.message}`);
    if (data?.code === 'no_active_session') return jsonError(409, data.code, 'No active session');
    if (!data?.ok) return jsonError(404, data?.code ?? 'club_not_found', 'Club not found');
    return Response.json({ ok: true, token, expires_at: data.expires_at }, { status: 201 });
  };
}

// DELETE /api/share -> { ok, revoked }
export function revokeShareHandler({ userClient = defaultUserClient } = {}) {
  return async function revokeShare(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();
    const { data, error, status } = await userClient(jwt).rpc('revoke_share_links');
    if (status === 401) return unauthorized();
    if (error) throw new Error(`revoke_share_links: ${error.message}`);
    return Response.json({ ok: true, revoked: data ?? 0 });
  };
}

const SHARE_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

// GET /api/share/:token -> { ok, club_name, expires_at, state, version } | 404 share_expired
export function readShareHandler({ anonClient = defaultAnonClient } = {}) {
  return async function readShare(_request, { token }) {
    const expired = () => jsonError(404, 'share_expired', 'Share link is invalid or expired',
      { 'Cache-Control': 'no-store' });
    if (!SHARE_TOKEN.test(token ?? '')) return expired();
    const { data, error } = await anonClient().rpc('read_shared_board', { p_token_hash: hashToken(token) });
    if (error) throw new Error(`read_shared_board: ${error.message}`);
    if (!data) return expired();
    return Response.json({ ok: true, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  };
}

export const createShare = createShareHandler();
export const revokeShare = revokeShareHandler();
export const readShare = readShareHandler();
