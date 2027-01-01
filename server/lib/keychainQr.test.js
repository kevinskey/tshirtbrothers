import test from 'node:test';
import assert from 'node:assert/strict';
import { keychainQr, keychainName, keychainColors, MAX_QR_VERSION } from './keychainQr.js';

test('a short link makes a square grid of 0/1 rows', () => {
  const qr = keychainQr(' https://tshirtbrothers.com ');
  assert.equal(qr.text, 'https://tshirtbrothers.com');
  assert.equal(qr.rows.length, qr.size);
  assert.ok(qr.rows.every((r) => r.length === qr.size && /^[01]+$/.test(r)));
  assert.equal(qr.size, 17 + 4 * qr.version);
  // top-left finder pattern: a solid 7-wide bar, then the quiet separator
  assert.equal(qr.rows[0].slice(0, 8), '11111110');
});

test('longer links drop to low error correction before being refused', () => {
  const qr = keychainQr('https://tshirtbrothers.com/stores/sensory-seasons?ref=keychain-2027');
  assert.ok(qr.version <= MAX_QR_VERSION);
  assert.ok(qr.moduleMm >= 0.8);
});

test('a link too long to print clearly is refused', () => {
  assert.throws(() => keychainQr('https://example.com/' + 'a'.repeat(120)), /too long/);
  assert.throws(() => keychainQr('   '), /Enter/);
});

test('name is trimmed, collapsed and length-checked', () => {
  assert.equal(keychainName('  Tshirt   Brothers '), 'TSHIRT BROTHERS');
  assert.throws(() => keychainName(''), /Enter/);
  assert.throws(() => keychainName('X'.repeat(33)), /32 characters/);
  assert.throws(() => keychainName('Café ☕'), /plain letters/);
});

test('colours default to the original set and only accept the list', () => {
  assert.deepEqual(keychainColors(undefined), { back: 'black', middle: 'white', face: 'beige', top: 'black' });
  assert.deepEqual(keychainColors({ face: 'orange', top: 'navy' }), { back: 'black', middle: 'white', face: 'orange', top: 'navy' });
  assert.throws(() => keychainColors({ face: '#ff0000' }), /from the list/);
  assert.throws(() => keychainColors({ face: 'black' }), /same colour/);
});
