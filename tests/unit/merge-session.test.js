import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TICKET_KEY,
  storeTicketToken,
  readTicketToken,
  clearTicketToken,
} from '../../public/js/merge-session.js';

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('merge ticket: store, read, clear round-trip', () => {
  const storage = fakeStorage();
  assert.equal(readTicketToken(storage), null);
  storeTicketToken(storage, 'tok-123');
  assert.equal(storage.map.get(TICKET_KEY), 'tok-123');
  assert.equal(readTicketToken(storage), 'tok-123');
  clearTicketToken(storage);
  assert.equal(readTicketToken(storage), null);
  assert.equal(storage.map.size, 0);
});

test('merge ticket: storing again replaces the previous token', () => {
  const storage = fakeStorage();
  storeTicketToken(storage, 'first');
  storeTicketToken(storage, 'second');
  assert.equal(readTicketToken(storage), 'second');
});

test('merge ticket: rejects empty or non-string tokens without writing', () => {
  const storage = fakeStorage();
  for (const bad of ['', null, undefined, 42]) {
    assert.throws(() => storeTicketToken(storage, bad), TypeError);
  }
  assert.equal(storage.map.size, 0);
});

test('merge ticket: an empty stored value reads as no token', () => {
  const storage = fakeStorage();
  storage.setItem(TICKET_KEY, '');
  assert.equal(readTicketToken(storage), null);
});
