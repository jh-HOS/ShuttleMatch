import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { route, register } from '../../server/router.js';

const req = (path, method = 'GET') => new Request(`http://localhost${path}`, { method });
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('GET /api/health -> 200 + version', async () => {
  const res = await route(req('/api/health'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version });
});

test('unknown path -> 404 not_found', async () => {
  const res = await route(req('/api/nope'));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'not_found');
});

test('wrong method -> 405 + Allow', async () => {
  const res = await route(req('/api/health', 'POST'));
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET');
  assert.equal((await res.json()).code, 'method_not_allowed');
});

test('handler throws -> 500 + structured log', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  register('GET', '/api/boom', () => { throw new Error('x'); });
  const res = await route(req('/api/boom'));
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, 'internal_error');
  assert.equal(log.mock.callCount(), 1);
  assert.equal(log.mock.calls[0].arguments[0].route, 'GET /api/boom');
});
