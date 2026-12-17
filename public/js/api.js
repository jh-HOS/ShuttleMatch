// Thin /api wrappers on top of auth.js apiFetch (bearer token stays in auth.js memory).
import { apiFetch } from './auth.js';

// POST /api/session/command (plan P5). payload: { request_id, base_version, command, args, seed }.
// Resolves { status, body }; rejects only on a network failure (fetch TypeError).
export function sendCommand(payload) {
  return apiFetch('/api/session/command', { method: 'POST', body: JSON.stringify(payload) });
}

// Session snapshot for the queue's resync (4.2.4 reconnect, 4.2.3 re-fetch).
// GET /api/bootstrap carries `session: { state, version }`; no session row yet -> { state: null, version: 0 }.
export async function fetchSessionSnapshot() {
  const { status, body } = await apiFetch('/api/bootstrap');
  if (status !== 200) throw new Error(`bootstrap ${status}`);
  return { state: body?.session?.state ?? null, version: body?.session?.version ?? 0 };
}
