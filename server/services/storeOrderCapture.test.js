// Pickup-vs-ship on a group-store order.
//
// Nothing used to write store_orders.fulfillment_type, so every order fell
// to the DB default 'ship'. On a pickup_only store that is always wrong:
// postOffice.js queues those orders for postage and shipNotify.js sends a
// "your order shipped" email instead of "ready for pickup". Four live Lyke
// House orders (2026-12-05) were mis-flagged before this landed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickupOrShip } from './storeOrderCapture.js';

const line = (fulfillment) => ({ variant: fulfillment ? { size: 'L', fulfillment } : null });

test('a pickup_only store never ships, whatever else the session says', () => {
  assert.equal(pickupOrShip('pickup_only', [line('pickup')], 0), 'pickup');
  // a buyer typing a home address does not turn a pickup store into a shipper
  assert.equal(pickupOrShip('pickup_only', [line(null)], 0), 'pickup');
  assert.equal(pickupOrShip('pickup_only', [line('ship')], 500), 'pickup');
});

test('a both-mode store is read from what actually happened', () => {
  assert.equal(pickupOrShip('both', [line('pickup'), line('pickup')], 0), 'pickup');
  assert.equal(pickupOrShip('both', [line('pickup'), line('ship')], 0), 'ship');
});

test('anything the buyer paid postage on is a shipment', () => {
  assert.equal(pickupOrShip('both', [line('pickup')], 900), 'ship');
});

test('unmarked lines default to ship, never to pickup', () => {
  assert.equal(pickupOrShip('ship', [line(null)], 0), 'ship');
  assert.equal(pickupOrShip(null, [line(null)], 0), 'ship');
  assert.equal(pickupOrShip('both', [], 0), 'ship');
  // one unmarked line among pickups is not enough to call the order collected
  assert.equal(pickupOrShip('both', [line('pickup'), line(null)], 0), 'ship');
});
