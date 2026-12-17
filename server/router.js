import { readFileSync } from 'node:fs';
import { jsonError } from './http.js';
import { bootstrap } from './handlers/bootstrap.js';
import { createClub, deleteClub } from './handlers/club.js';
import { issueTicket, previewMerge, discardMerge } from './handlers/merge.js';
import { sessionCommand } from './handlers/session.js';
import {
  listPlayers, importPlayers, exportPlayers, deletePlayer, createPlayer, updatePlayer,
} from './handlers/players.js';
import { createShare, revokeShare, readShare } from './handlers/share.js';

export { jsonError };

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

// pathname -> { METHOD: handler(request, params) }. 이후 단계에서 register()로 핸들러를 추가한다.
// Exact pathnames are looked up first. A pattern with ":name" segments (e.g. /api/players/:id)
// matches one non-empty path segment per parameter; handlers get the decoded values as `params`.
const routes = new Map();
const patterns = [];

export function register(method, pathname, handler) {
  let methods = routes.get(pathname);
  if (!methods) {
    methods = {};
    routes.set(pathname, methods);
    if (pathname.includes('/:')) patterns.push({ segments: pathname.split('/'), methods });
  }
  methods[method.toUpperCase()] = handler;
}

function match(pathname) {
  const exact = routes.get(pathname);
  if (exact && !pathname.includes('/:')) return { methods: exact, params: {} };
  const parts = pathname.split('/');
  for (const { segments, methods } of patterns) {
    if (segments.length !== parts.length) continue;
    const params = {};
    const ok = segments.every((seg, i) => {
      if (!seg.startsWith(':')) return seg === parts[i];
      if (!parts[i]) return false;
      try {
        params[seg.slice(1)] = decodeURIComponent(parts[i]);
      } catch {
        return false;
      }
      return true;
    });
    if (ok) return { methods, params };
  }
  return null;
}

register('GET', '/api/health', () => Response.json({ ok: true, version }));
register('GET', '/api/bootstrap', bootstrap);
register('POST', '/api/club', createClub);
register('DELETE', '/api/club', deleteClub);
register('POST', '/api/merge/ticket', issueTicket);
register('POST', '/api/merge/preview', previewMerge);
register('POST', '/api/merge/discard', discardMerge);
register('POST', '/api/session/command', sessionCommand);
register('GET', '/api/players', listPlayers);
register('POST', '/api/players/import', importPlayers);
register('GET', '/api/players/export', exportPlayers);
register('POST', '/api/players', createPlayer);
register('PATCH', '/api/players/:id', updatePlayer);
register('DELETE', '/api/players/:id', deletePlayer);
register('POST', '/api/share', createShare);
register('DELETE', '/api/share', revokeShare);
register('GET', '/api/share/:token', readShare);

export async function route(request) {
  const { pathname } = new URL(request.url);
  const found = match(pathname);
  if (!found) return jsonError(404, 'not_found', 'Not found');
  const { methods, params } = found;

  const handler = methods[request.method.toUpperCase()];
  if (!handler) {
    return jsonError(405, 'method_not_allowed', 'Method not allowed', {
      Allow: Object.keys(methods).join(', '),
    });
  }

  try {
    return await handler(request, params);
  } catch (err) {
    console.error({ route: `${request.method} ${pathname}`, code: 'internal_error', message: err?.message });
    return jsonError(500, 'internal_error', 'Internal server error');
  }
}
