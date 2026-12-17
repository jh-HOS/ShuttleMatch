import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  screenForBootstrap,
  screenForErrorCode,
  authErrorCodeFromUrl,
  GENERIC_ERROR_MESSAGE,
} from '../../public/js/screens.js';

test('bootstrap: first_login and club states map to their screens', () => {
  assert.equal(screenForBootstrap({ ok: true, state: 'first_login' }), 'first_login');
  assert.equal(screenForBootstrap({ ok: true, state: 'club', club: { id: 'c1', name: '가' } }), 'club');
});

test('bootstrap: missing, failed or unknown responses fall back to login', () => {
  for (const response of [null, undefined, {}, { ok: false, code: 'unauthorized' }, { ok: true, state: 'other' }, { ok: true, state: 'club' }]) {
    assert.equal(screenForBootstrap(response), 'login', JSON.stringify(response));
  }
});

test('error code: identity_already_exists uses the PRD 4.1 text', () => {
  assert.equal(screenForErrorCode('identity_already_exists'), '이 로그인 수단은 이미 다른 클럽에 연결돼 있습니다');
});

test('error code: merge and club codes have distinct Korean messages', () => {
  const codes = ['ticket_invalid', 'ticket_same_user', 'club_exists', 'invalid_name'];
  const messages = codes.map(screenForErrorCode);
  for (const [i, message] of messages.entries()) {
    assert.notEqual(message, GENERIC_ERROR_MESSAGE, codes[i]);
    assert.match(message, /[가-힣]/, codes[i]);
  }
  assert.equal(new Set(messages).size, codes.length);
});

test('error code: unknown or inherited keys get the generic message', () => {
  for (const code of ['nope', undefined, null, 'toString', '__proto__']) {
    assert.equal(screenForErrorCode(code), GENERIC_ERROR_MESSAGE, String(code));
  }
});

test('auth redirect error_code is read from query or hash', () => {
  assert.equal(
    authErrorCodeFromUrl('https://x.test/app.html?error=server_error&error_code=identity_already_exists'),
    'identity_already_exists',
  );
  assert.equal(
    authErrorCodeFromUrl('https://x.test/app.html#error=server_error&error_code=identity_already_exists&error_description=x'),
    'identity_already_exists',
  );
  assert.equal(authErrorCodeFromUrl('https://x.test/app.html'), null);
  assert.equal(authErrorCodeFromUrl('not a url'), null);
});
