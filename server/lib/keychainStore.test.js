import test from 'node:test';
import assert from 'node:assert/strict';
import { keychainPricing, keychainVersion, keychainWeightOz, keychainEligibility, keychainCouponMode } from './keychainStore.js';

test('first tap keychain is free for a past customer, the rest are $15', () => {
  assert.deepEqual(keychainPricing({ version: 'tap', qty: 1, freeAvailable: true }),
    { qty: 1, unitCents: 1500, freeUnits: 1, couponUnits: 0, paidUnits: 0, subtotalCents: 0 });
  assert.equal(keychainPricing({ version: 'tap', qty: 3, freeAvailable: true }).subtotalCents, 3000);
  assert.equal(keychainPricing({ version: 'tap', qty: 2, freeAvailable: false }).subtotalCents, 3000);
});

test('the AirTag version is never the free one', () => {
  const p = keychainPricing({ version: 'airtag', qty: 1, freeAvailable: true });
  assert.equal(p.freeUnits, 0);
  assert.equal(p.subtotalCents, 5000);
});

test('quantity is clamped', () => {
  assert.equal(keychainPricing({ version: 'tap', qty: 0, freeAvailable: false }).qty, 1);
  assert.equal(keychainPricing({ version: 'tap', qty: 999, freeAvailable: false }).qty, 20);
});

test('AirTag only on the 2027 tag', () => {
  assert.equal(keychainVersion('airtag', '2027'), 'airtag');
  assert.equal(keychainVersion('airtag', 'sold-key'), null);
  assert.equal(keychainVersion('tap', 'africa-ticket'), 'tap');
  assert.equal(keychainVersion('gold', '2027'), null);
  assert.ok(keychainWeightOz('2027', 'airtag') > keychainWeightOz('2027', 'tap'));
});

test('eligibility: past customer who has not claimed; a broken table is skipped', async () => {
  const db = { query: async (sql) => {
    if (sql.includes('FROM invoices')) throw new Error('no such column');
    if (sql.includes('FROM quotes')) return { rows: [{}] };
    return { rows: [] };
  } };
  assert.deepEqual(await keychainEligibility(db, ' A@B.com '), { pastCustomer: true, claimed: false, freeAvailable: true });
  const claimed = { query: async (sql) => ({ rows: sql.includes('keychain_orders') || sql.includes('invoices') ? [{}] : [] }) };
  assert.deepEqual(await keychainEligibility(claimed, 'a@b.com'), { pastCustomer: true, claimed: true, freeAvailable: false });
  const none = { query: async () => ({ rows: [] }) };
  assert.equal((await keychainEligibility(none, 'a@b.com')).freeAvailable, false);
});

test('coupon: one tap keychain for a customer, the whole order for an admin', () => {
  assert.equal(keychainPricing({ version: 'tap', qty: 1, freeAvailable: false, coupon: 'one' }).subtotalCents, 0);
  assert.equal(keychainPricing({ version: 'tap', qty: 3, freeAvailable: false, coupon: 'one' }).subtotalCents, 3000);
  // stacks with the free gift: two free, one paid
  assert.deepEqual(keychainPricing({ version: 'tap', qty: 3, freeAvailable: true, coupon: 'one' }),
    { qty: 3, unitCents: 1500, freeUnits: 1, couponUnits: 1, paidUnits: 1, subtotalCents: 1500 });
  assert.equal(keychainPricing({ version: 'airtag', qty: 1, freeAvailable: false, coupon: 'one' }).subtotalCents, 5000);
  assert.equal(keychainPricing({ version: 'airtag', qty: 4, freeAvailable: false, coupon: 'all' }).subtotalCents, 0);
});

test('coupon mode: wrong code, used once, admin unlimited', async () => {
  const db = (used) => ({ query: async (sql) => (sql.includes('keychain_coupon') ? { rows: [{ code: 'Test-Code' }] } : { rows: used ? [{}] : [] }) });
  await assert.rejects(keychainCouponMode(db(false), { code: 'nope', email: 'a@b.com' }), /not valid/);
  await assert.rejects(keychainCouponMode({ query: async () => ({ rows: [] }) }, { code: '', email: 'a@b.com' }), /not valid/);
  assert.equal(await keychainCouponMode(db(false), { code: ' TEST-code ', email: 'a@b.com' }), 'one');
  await assert.rejects(keychainCouponMode(db(true), { code: 'test-code', email: 'a@b.com' }), /already used/);
  assert.equal(await keychainCouponMode(db(true), { code: 'test-code', email: 'a@b.com', isAdmin: true }), 'all');
});
