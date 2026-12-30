// Run: node --test server/lib/catalogMerge.test.js
//
// Regression cover for a real incident on 2026-12-30: a catalog sync wiped
// base_price on 4943 products. transformStyle coerces a missing price to 0
// rather than null, so a `product.base_price == null` guard never matched,
// filled nothing, and passed that 0 to an upsert whose COALESCE treated it
// as a genuine value.
//
// The invariant every test here defends: the feed may FILL a blank, and may
// REPLACE a value only with something non-blank. It must NEVER turn a real
// value into a blank one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFeedToStyle } from './catalogMerge.js';

const feed = (over = {}) => ({
  sizes: ['S', 'M', 'L'],
  colors: [{ name: 'Red', hex: '#f00', swatch: null, image: null }],
  customer_price: 7.25,
  ...over,
});

test('a blank style is filled from the feed', () => {
  const p = { base_price: 0, colors: [], sizes: [] };
  const filled = applyFeedToStyle(p, feed());
  assert.deepEqual(filled, { sizes: true, colors: true, price: true });
  assert.deepEqual(p.sizes, ['S', 'M', 'L']);
  assert.equal(p.base_price, 7.25);
});

// ---- the incident ---------------------------------------------------------

test('a zero price counts as absent and IS filled', () => {
  // transformStyle yields 0, not null, when S&S omits the price. The old
  // `== null` guard skipped this and left the 0 in place to be written.
  const p = { base_price: 0, colors: [], sizes: [] };
  assert.equal(applyFeedToStyle(p, feed()).price, true);
  assert.equal(p.base_price, 7.25, 'a 0 price must be treated as blank, not as a value');
});

test('a real price is never replaced by a feed zero', () => {
  const p = { base_price: 12.5, colors: [], sizes: [] };
  assert.equal(applyFeedToStyle(p, feed({ customer_price: 0 })).price, false);
  assert.equal(p.base_price, 12.5, 'THIS is the 4943-row wipe');
});

test('a real price is never replaced by a missing feed price', () => {
  const p = { base_price: 12.5, colors: [], sizes: [] };
  assert.equal(applyFeedToStyle(p, feed({ customer_price: null })).price, false);
  assert.equal(p.base_price, 12.5);
});

test('a real price is kept even against a valid feed price', () => {
  // Fill-only, so a hand-set price in the admin survives a sync.
  const p = { base_price: 12.5, colors: [], sizes: [] };
  assert.equal(applyFeedToStyle(p, feed({ customer_price: 9 })).price, false);
  assert.equal(p.base_price, 12.5);
});

// ---- lists ----------------------------------------------------------------

test('existing colors are not overwritten', () => {
  const mine = [{ name: 'Navy', hex: '#001', image: null }];
  const p = { base_price: 0, colors: mine, sizes: [] };
  assert.equal(applyFeedToStyle(p, feed()).colors, false);
  assert.deepEqual(p.colors, mine, 'shapes differ between /styles/ and the SKU feed');
});

test('an empty feed list never blanks a populated column', () => {
  const p = { base_price: 5, colors: [{ name: 'Navy' }], sizes: ['M'] };
  const filled = applyFeedToStyle(p, feed({ sizes: [], colors: [] }));
  assert.deepEqual(filled, { sizes: false, colors: false, price: false });
  assert.deepEqual(p.sizes, ['M']);
  assert.deepEqual(p.colors, [{ name: 'Navy' }]);
});

test('sizes ARE refreshed from the feed when it has them', () => {
  // Unlike colors: one shape, and the feed is authoritative on what exists.
  const p = { base_price: 5, colors: [], sizes: ['M'] };
  assert.equal(applyFeedToStyle(p, feed()).sizes, true);
  assert.deepEqual(p.sizes, ['S', 'M', 'L']);
});

// ---- absent from the feed -------------------------------------------------

test('a style missing from the feed is left completely untouched', () => {
  const p = { base_price: 12.5, colors: [{ name: 'Navy' }], sizes: ['M'] };
  const filled = applyFeedToStyle(p, undefined);
  assert.deepEqual(filled, { sizes: false, colors: false, price: false });
  assert.deepEqual(p, { base_price: 12.5, colors: [{ name: 'Navy' }], sizes: ['M'] },
    'absent means unknown, never "has no sizes"');
});

test('a null price on an absent style does not become a zero', () => {
  const p = { base_price: null, colors: [], sizes: [] };
  applyFeedToStyle(p, undefined);
  assert.equal(p.base_price, null);
});
