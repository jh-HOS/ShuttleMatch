import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { userClient, adminClient } from '../../server/supabase.js';
import { route } from '../../server/router.js';

const handlersDir = new URL('../../server/handlers/', import.meta.url);

// Allowlist is exactly two handlers: merge.js (discard, PRD 4.1.3) and club.js (withdrawal, PRD 4.6).
test('only handlers/merge.js and handlers/club.js import adminClient (PRD 4.1.3, 4.6)', () => {
  const files = readdirSync(handlersDir).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('merge.js'));
  assert.ok(files.includes('club.js'));
  const importers = files.filter((f) => /\badminClient\b/.test(readFileSync(new URL(f, handlersDir), 'utf8')));
  assert.deepEqual(importers.sort(), ['club.js', 'merge.js']);
});

test('club.js calls the service role in exactly one place (DELETE /api/club)', () => {
  const source = readFileSync(new URL('club.js', handlersDir), 'utf8');
  assert.equal(source.match(/\badminClient\(\)/g)?.length, 1);
  const createPart = source.slice(source.indexOf('export function createClubHandler'), source.indexOf('export const createClub ='));
  assert.doesNotMatch(createPart, /adminClient/);
});

test('only server/supabase.js reads SUPABASE_SECRET_KEY', () => {
  const serverDir = new URL('../../server/', import.meta.url);
  const files = readdirSync(serverDir, { recursive: true })
    .filter((f) => f.endsWith('.js'))
    .filter((f) => readFileSync(new URL(f.replaceAll('\\', '/'), serverDir), 'utf8').includes('SUPABASE_SECRET_KEY'));
  assert.deepEqual(files, ['supabase.js']);
});

test('clients throw a clear error when env is missing', (t) => {
  for (const name of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']) {
    const saved = process.env[name];
    delete process.env[name];
    t.after(() => { if (saved !== undefined) process.env[name] = saved; });
  }
  assert.throws(() => userClient('jwt'), /Missing environment variable SUPABASE_URL/);
  assert.throws(() => adminClient(), /Missing environment variable SUPABASE_URL/);
  process.env.SUPABASE_URL = 'http://localhost:54321';
  assert.throws(() => userClient('jwt'), /SUPABASE_PUBLISHABLE_KEY/);
  assert.throws(() => adminClient(), /SUPABASE_SECRET_KEY/);
  assert.throws(() => userClient(''), /requires a user JWT/);
  delete process.env.SUPABASE_URL;
});

test('new routes are registered; wrong methods -> 405', async () => {
  const cases = [
    ['/api/bootstrap', 'POST', 'GET'],
    ['/api/club', 'GET', 'POST, DELETE'],
    ['/api/merge/ticket', 'GET', 'POST'],
    ['/api/merge/preview', 'GET', 'POST'],
    ['/api/merge/discard', 'GET', 'POST'],
  ];
  for (const [path, wrong, allow] of cases) {
    const res = await route(new Request(`http://localhost${path}`, { method: wrong }));
    assert.equal(res.status, 405, path);
    assert.equal(res.headers.get('Allow'), allow, path);
  }
});

test('new routes require a bearer token -> 401 via router', async () => {
  for (const [path, method] of [['/api/bootstrap', 'GET'], ['/api/club', 'POST'], ['/api/club', 'DELETE'], ['/api/merge/discard', 'POST']]) {
    const res = await route(new Request(`http://localhost${path}`, { method }));
    assert.equal(res.status, 401, path);
    assert.equal((await res.json()).code, 'unauthorized');
  }
});
