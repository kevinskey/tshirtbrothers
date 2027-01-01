import test from 'node:test';
import assert from 'node:assert/strict';
import { keychainPricing, keychainVersion, keychainWeightOz, keychainEligibility } from './keychainStore.js';

test('first tap keychain is free for a past customer, the rest are $15', () => {
  assert.deepEqual(keychainPricing({ version: 'tap', qty: 1, freeAvailable: true }),
    { qty: 1, unitCents: 1500, freeUnits: 1, paidUnits: 0, subtotalCents: 0 });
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
