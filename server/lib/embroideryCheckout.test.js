import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachCheckout, retireCheckout } from './embroideryCheckout.js';

const row = { id: 31, stripe_session_id: 'old', row_version: '57' };

test('a revised quote must retire open checkout links and wait for pending webhooks', async () => {
  const expired = [];
  const sessions = {
    retrieve: async () => ({status:'open'}),
    expire: async id => { expired.push(id); return {status:'expired'}; },
  };
  assert.equal(await retireCheckout(sessions, row), true);
  assert.deepEqual(expired, ['old']);
  sessions.retrieve = async () => ({status:'complete', metadata:{embroideryDeposit:'1'}});
  const credited = {...row, digitization_paid_at: new Date()};
  assert.equal(await retireCheckout(sessions, credited), false);
  sessions.retrieve = async () => ({status:'complete', metadata:{}});
  assert.equal(await retireCheckout(sessions, row), false);
  assert.equal(await retireCheckout(sessions, credited), true);
  sessions.retrieve = async () => ({status:'expired'});
  assert.equal(await retireCheckout(sessions, row), true);
  assert.deepEqual(expired, ['old']);
});

test('payment during expiration blocks requoting and unexpected Stripe errors propagate', async () => {
  const sessions = {
    retrieve: async () => ({status:'open'}),
    expire: async () => { throw Object.assign(new Error('payment in progress'), {code:'checkout_session_not_expirable'}); },
  };
  assert.equal(await retireCheckout(sessions, row), false);
  sessions.expire = async () => { throw new Error('service unavailable'); };
  await assert.rejects(retireCheckout(sessions, row), /service unavailable/);
});

test('only a checkout saved against the original unpaid revision can be shared', async () => {
  const expired = [];
  const sessions = {expire: async id => expired.push(id)};
  for (const saved of [true, false]) {
    const db = {query: async (sql, args) => {
      assert.match(sql, /xmin::text = \$4 AND deposit_paid_at IS NULL/);
      assert.deepEqual(args, ['new', 2450, 31, '57']);
      return {rows: saved ? [{id:31}] : []};
    }};
    assert.equal(await attachCheckout(db, sessions, row, {id:'new'}, 2450), saved);
  }
  assert.deepEqual(expired, ['new']);
});
