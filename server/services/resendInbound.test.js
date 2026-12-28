// Run: node --test server/services/resendInbound.test.js
//
// This endpoint is PUBLIC and the rows it writes are what the Quote Agent
// later prices and quotes from. A forged POST is therefore a way to inject
// a fake customer and a fake order into the pipeline, so the signature
// check is the load-bearing part of this file and is tested as such.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { verifySignature, pickAlias } from './resendInbound.js';

const SECRET = `whsec_${Buffer.from('a-test-signing-key-32-bytes-long').toString('base64')}`;

function sign(body, { id = 'msg_123', timestamp = Math.floor(Date.now() / 1000), secret = SECRET } = {}) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': `v1,${sig}` };
}

const BODY = JSON.stringify({ type: 'email.received', data: { email_id: 'abc' } });

test('a correctly signed payload verifies', () => {
  assert.equal(verifySignature(BODY, sign(BODY), SECRET).ok, true);
});

test('the raw Buffer and the equivalent string both verify', () => {
  const h = sign(BODY);
  assert.equal(verifySignature(Buffer.from(BODY), h, SECRET).ok, true);
  assert.equal(verifySignature(BODY, h, SECRET).ok, true);
});

test('a tampered body is rejected', () => {
  const h = sign(BODY);
  const tampered = JSON.stringify({ type: 'email.received', data: { email_id: 'EVIL' } });
  assert.equal(verifySignature(tampered, h, SECRET).ok, false);
});

test('a signature made with another secret is rejected', () => {
  const other = `whsec_${Buffer.from('a-different-key-of-32-bytes-ok!!').toString('base64')}`;
  assert.equal(verifySignature(BODY, sign(BODY, { secret: other }), SECRET).ok, false);
});

test('an unsigned request is rejected', () => {
  assert.equal(verifySignature(BODY, {}, SECRET).ok, false);
  assert.match(verifySignature(BODY, {}, SECRET).reason, /Missing signature/);
});

// Without this, a POST captured once could be replayed indefinitely.
test('an old timestamp is rejected even with a valid signature', () => {
  const old = Math.floor(Date.now() / 1000) - 3600;
  const r = verifySignature(BODY, sign(BODY, { timestamp: old }), SECRET);
  assert.equal(r.ok, false);
  assert.match(r.reason, /Timestamp/);
});

test('a future timestamp is rejected too', () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(verifySignature(BODY, sign(BODY, { timestamp: future }), SECRET).ok, false);
});

// Changing the id changes the signed string; replaying a body under a new
// id must not pass.
test('the message id is part of the signed material', () => {
  const h = sign(BODY, { id: 'msg_A' });
  h['svix-id'] = 'msg_B';
  assert.equal(verifySignature(BODY, h, SECRET).ok, false);
});

test('a wrong-length signature is a clean rejection, not a crash', () => {
  // timingSafeEqual throws on length mismatch; the guard must catch it.
  assert.equal(verifySignature(BODY, { ...sign(BODY), 'svix-signature': 'v1,short' }, SECRET).ok, false);
});

test('multiple signatures pass when any one matches (secret rotation)', () => {
  const good = sign(BODY)['svix-signature'];
  const headers = { ...sign(BODY), 'svix-signature': `v1,AAAAinvalidAAAA ${good}` };
  assert.equal(verifySignature(BODY, headers, SECRET).ok, true);
});

test('no configured secret fails closed', () => {
  assert.equal(verifySignature(BODY, sign(BODY), '').ok, false);
  assert.equal(verifySignature(BODY, sign(BODY), undefined).ok, false);
});

// ── alias recovery ────────────────────────────────────────────────────────
//
// On a FORWARDED copy `to` is the *.resend.app address. Using it would make
// every message look addressed to the same place and destroy the admin
// inbox's per-alias grouping.

test('the original recipient wins over the forwarding address', () => {
  assert.equal(pickAlias({
    to: ['abc123@inbound.resend.app'],
    received_for: ['orders@tshirtbrothers.com'],
  }), 'orders@tshirtbrothers.com');
});

test('our domain is preferred over any other recipient', () => {
  assert.equal(pickAlias({ to: ['someone@gmail.com', 'kevin@tshirtbrothers.com'] }),
    'kevin@tshirtbrothers.com');
});

test('a display-name recipient is reduced to the address', () => {
  assert.equal(pickAlias({ received_for: ['"TSB Orders" <orders@tshirtbrothers.com>'] }),
    'orders@tshirtbrothers.com');
});

test('with nothing usable the alias is null rather than a crash', () => {
  assert.equal(pickAlias({}), null);
  assert.equal(pickAlias({ to: [], cc: [] }), null);
});
