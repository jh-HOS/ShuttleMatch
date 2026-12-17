import { userClient as defaultUserClient, bearerToken } from '../supabase.js';
import { unauthorized } from '../http.js';

// GET /api/bootstrap (PRD 4.1.2): which screen to show after login.
export function createBootstrapHandler({ userClient = defaultUserClient } = {}) {
  return async function bootstrap(request) {
    const jwt = bearerToken(request);
    if (!jwt) return unauthorized();

    // RLS limits clubs to the caller's own row (owner_id = auth.uid()).
    const db = userClient(jwt);
    const { data, error, status } = await db.from('clubs').select('id, name').maybeSingle();
    if (status === 401) return unauthorized();
    if (error) throw new Error(`bootstrap: ${error.message}`);

    if (!data) return Response.json({ ok: true, state: 'first_login' });

    // Current session snapshot for the client queue (4.2.3/4.2.4). No row yet -> state null, version 0.
    const read = await db.from('club_sessions').select('state, version').maybeSingle();
    if (read.status === 401) return unauthorized();
    if (read.error) throw new Error(`bootstrap session: ${read.error.message}`);

    return Response.json({
      ok: true,
      state: 'club',
      club: { id: data.id, name: data.name },
      session: { state: read.data?.state ?? null, version: read.data?.version ?? 0 },
    });
  };
}

export const bootstrap = createBootstrapHandler();
