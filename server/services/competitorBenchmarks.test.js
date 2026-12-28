// Run: node --test server/services/competitorBenchmarks.test.js
//
// extractPrice is the one piece of this that reads an outside party's HTML,
// so it's the piece that silently rots when they restyle a page. A wrong
// reading here doesn't just skew a dashboard — the number can end up in a
// customer-facing comparison, so these tests pin both what it must find and
// what it must REFUSE to guess at.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPrice } from './competitorBenchmarks.js';

// Shape of the real RushOrderTees catalog markdown (2026-12-28): the page
// carries a star rating, a size range, then the qty-qualified price.
const ROT_CATALOG = `
★★★★★
3,255 reviews
S - 5XL
No Minimum
$10.41eachfor 50 items
`;

test('reads the quantity-qualified price with no spaces around it', () => {
  assert.equal(extractPrice(ROT_CATALOG, { quantity: 50 }), 10.41);
});

test('reads "for 50 units" phrasing too', () => {
  assert.equal(extractPrice('$11.78 for 50 units', { quantity: 50 }), 11.78);
});

test('reads "$13.33 each for 50 pieces"', () => {
  assert.equal(extractPrice('$13.33 each for 50 pieces', { quantity: 50 }), 13.33);
});

// The important negative: the price is advertised at 50, we're quoting 250.
// Returning the 50-piece number here would understate a competitor by a wide
// margin on exactly the orders where the gap matters most.
test('refuses a price advertised at a different quantity', () => {
  assert.equal(extractPrice(ROT_CATALOG, { quantity: 250 }), null);
});

// A bulk page is full of dollar figures — setup fees, other products, an
// unrelated "from $X". Guessing the lowest would frequently be a $2 add-on.
test('does not guess a bare price on a bulk page', () => {
  const page = 'Setup fee $20.00 · Rush $45.00 · Classic Tee from $9.99';
  assert.equal(extractPrice(page, { quantity: 50 }), null);
});

// Per-unit sources (print-on-demand) have no quantity break, so the bare
// price IS the price; the lowest plausible garment figure is the right read.
test('takes the lowest plausible price for a per-unit source', () => {
  const page = '$0.99 per label\n$9.44\n$11.92\n$21.52';
  assert.equal(extractPrice(page, { quantity: 1 }), 9.44);
});

test('per-unit extraction ignores cents-level add-ons and absurd outliers', () => {
  assert.equal(extractPrice('$2.49 per label\n$0.99\n$1200.00\n$13.29', { quantity: 1 }), 13.29);
});

test('empty or missing markdown yields null, never 0', () => {
  assert.equal(extractPrice('', { quantity: 50 }), null);
  assert.equal(extractPrice(null, { quantity: 50 }), null);
});

// Quantity goes into a RegExp; a source entry with a non-literal quantity
// must not be able to turn into a wildcard that matches any price.
test('quantity is matched literally', () => {
  assert.equal(extractPrice('$10.41 each for 5 items', { quantity: 50 }), null);
  assert.equal(extractPrice('$10.41 each for 500 items', { quantity: 50 }), null);
});
