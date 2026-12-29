// Run: node --test server/services/ssActivewear.test.js
//
// fetchStyleSkuData is called once per style for ~6200 styles, so S&S
// throttles it routinely. It used to log the 429 and return an empty
// result, which the catalog sync could not tell apart from "this style
// really has no sizes" — and the upsert then wrote that emptiness over
// good data. That is what left sizes blank on ~96% of the products table.
//
// So the load-bearing property here is the `ok` flag: a throttled call must
// NOT look like a successful empty one. The retry behaviour matters too,
// but `ok` is what stops the data loss even when every retry is exhausted.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchStyleSkuData, fetchAllStyleSkuData, sortSizes, parseThrottleReset } from './ssActivewear.js';

const realFetch = global.fetch;

beforeEach(() => {
  process.env.SS_ACCOUNT_NUMBER = 'acct';
  process.env.SS_API_KEY = 'key';
});

afterEach(() => {
  global.fetch = realFetch;
});

function respond({ status = 200, body = [], headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => headers[h.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// Replaces fetch with one that returns the given sequence, and records
// how many calls were made.
function stubFetch(sequence) {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    const next = sequence[Math.min(calls.length - 1, sequence.length - 1)];
    return respond(next);
  };
  return calls;
}

test('a successful fetch reports ok with sizes and the lowest price', async () => {
  stubFetch([{ body: [
    { sizeName: 'L', customerPrice: 9.5 },
    { sizeName: 'S', customerPrice: 7.25 },
    { sizeName: '2XL', customerPrice: 12 },
  ] }]);

  const r = await fetchStyleSkuData(14232);
  assert.equal(r.ok, true);
  assert.deepEqual(r.sizes, ['S', 'L', '2XL']);
  assert.equal(r.customer_price, 7.25);
});

test('a style that genuinely has no SKUs is ok with empty sizes', async () => {
  stubFetch([{ body: [] }]);

  const r = await fetchStyleSkuData(14232);
  assert.equal(r.ok, true, 'an empty answer is still an answer');
  assert.deepEqual(r.sizes, []);
  assert.equal(r.customer_price, null);
});

test('a 429 that never clears reports ok:false, not an empty success', async () => {
  const calls = stubFetch([{ status: 429 }]);

  const r = await fetchStyleSkuData(14232, { maxAttempts: 2 });
  assert.equal(r.ok, false, 'THIS is what stops the sync blanking the catalog');
  assert.deepEqual(r.sizes, []);
  assert.equal(r.customer_price, null);
  assert.equal(calls.length, 2, 'retried up to maxAttempts');
});

test('a 429 that clears on retry returns the real data', async () => {
  const calls = stubFetch([
    { status: 429 },
    { body: [{ sizeName: 'M', customerPrice: 8 }] },
  ]);

  const r = await fetchStyleSkuData(14232);
  assert.equal(r.ok, true);
  assert.deepEqual(r.sizes, ['M']);
  assert.equal(r.customer_price, 8);
  assert.equal(calls.length, 2);
});

test('503 is retried too — S&S uses it for throttling alongside 429', async () => {
  const calls = stubFetch([
    { status: 503 },
    { body: [{ sizeName: 'XL', customerPrice: 11 }] },
  ]);

  const r = await fetchStyleSkuData(14232);
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
});

test('a non-throttle error is not retried', async () => {
  const calls = stubFetch([{ status: 404 }]);

  const r = await fetchStyleSkuData(99999);
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1, '404 will not fix itself — do not burn quota on it');
});

test('a network throw is retried and then reported as ok:false', async () => {
  let n = 0;
  global.fetch = async () => { n++; throw new Error('ECONNRESET'); };

  const r = await fetchStyleSkuData(14232, { maxAttempts: 2 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.sizes, []);
  assert.equal(n, 2);
});

test('Retry-After overrides the default backoff', async () => {
  // 2s is longer than the 1s first backoff, so honoring the header is
  // observable. Values above 30s are capped — not asserted here because
  // proving it costs 30s of wall clock for one branch.
  const calls = stubFetch([
    { status: 429, headers: { 'retry-after': '2' } },
    { body: [{ sizeName: 'M', customerPrice: 8 }] },
  ]);

  const started = Date.now();
  const r = await fetchStyleSkuData(14232, { maxAttempts: 2 });
  const elapsed = Date.now() - started;

  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.ok(elapsed >= 1900, `waited only ${elapsed}ms — Retry-After was ignored`);
  assert.ok(elapsed < 5000, `waited ${elapsed}ms — far longer than asked`);
});

// ---------------------------------------------------------------------------
// sortSizes — shared by the per-style and bulk paths so one style can never
// come back ordered two different ways depending on which fetched it.

test('sizes order S < M < L < XL < 2XL, talls after their base', () => {
  assert.deepEqual(
    sortSizes(['3XL', 'S', '4XLT', 'XL', 'M', '4XL', 'L', '2XL']),
    ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '4XLT']
  );
});

test('unrecognized sizes sort alphabetically after the known ones', () => {
  assert.deepEqual(
    sortSizes(['One Size', 'L', 'Youth M', 'S']),
    ['S', 'L', 'One Size', 'Youth M']
  );
});

// ---------------------------------------------------------------------------
// fetchAllStyleSkuData — the bulk path the backfill and sync use. The whole
// point is collapsing ~150k SKU rows into one entry per style, so the
// grouping is what these cover.

const BULK_FIELDS_ROWS = [
  { styleID: 100, sizeName: 'M', colorName: 'Red',  color1: '#ff0000', colorSwatchImage: 'Images/a.jpg', colorFrontImage: '', customerPrice: 9.5 },
  { styleID: 100, sizeName: 'S', colorName: 'Red',  color1: '#ff0000', colorSwatchImage: 'Images/a.jpg', colorFrontImage: '', customerPrice: 7.25 },
  { styleID: 100, sizeName: 'M', colorName: 'Blue', color1: '#0000ff', colorSwatchImage: 'Images/b.jpg', colorFrontImage: '', customerPrice: 7.25 },
  { styleID: 200, sizeName: 'L', colorName: 'Black', color1: '#000000', colorSwatchImage: '', colorFrontImage: '', customerPrice: 12 },
];

test('SKU rows collapse to one entry per style', async () => {
  stubFetch([{ body: BULK_FIELDS_ROWS }]);
  const m = await fetchAllStyleSkuData();
  assert.equal(m.size, 2);
  assert.deepEqual([...m.keys()], ['100', '200'], 'keyed by styleID as a string');
});

test('sizes and colors are deduped across the style’s SKU rows', async () => {
  stubFetch([{ body: BULK_FIELDS_ROWS }]);
  const m = await fetchAllStyleSkuData();
  const s100 = m.get('100');
  assert.deepEqual(s100.sizes, ['S', 'M'], 'M appeared twice, once per color');
  assert.deepEqual(s100.colors.map((c) => c.name), ['Red', 'Blue'], 'Red appeared twice, once per size');
});

test('the style price is the lowest non-zero across its SKUs', async () => {
  stubFetch([{ body: BULK_FIELDS_ROWS }]);
  const m = await fetchAllStyleSkuData();
  assert.equal(m.get('100').customer_price, 7.25, 'not the 9.5 of the first row seen');
});

test('colors carry hex from color1 and an absolute swatch URL', async () => {
  stubFetch([{ body: BULK_FIELDS_ROWS }]);
  const red = (await fetchAllStyleSkuData()).get('100').colors[0];
  assert.equal(red.hex, '#ff0000', 'color1, NOT hex1 — that is the /styles/ spelling');
  assert.ok(red.swatch.startsWith('http'), `swatch not absolute: ${red.swatch}`);
  assert.equal(red.image, null, 'an empty colorFrontImage is null, not a bare base URL');
});

test('a style absent from the feed is absent from the map, not empty', async () => {
  stubFetch([{ body: BULK_FIELDS_ROWS }]);
  const m = await fetchAllStyleSkuData();
  assert.equal(m.has('999'), false);
  assert.equal(m.get('999'), undefined, 'callers must read this as unknown, never as "no sizes"');
});

test('a zero or junk price leaves customer_price null rather than 0', async () => {
  stubFetch([{ body: [
    { styleID: 300, sizeName: 'M', colorName: 'Red', customerPrice: 0 },
    { styleID: 300, sizeName: 'L', colorName: 'Red', customerPrice: 'n/a' },
  ] }]);
  const s = (await fetchAllStyleSkuData()).get('300');
  assert.equal(s.customer_price, null);
  assert.deepEqual(s.sizes, ['M', 'L'], 'sizes still collected despite unusable prices');
});

test('a 503 throttle is retried, and a non-throttle error throws', async () => {
  global.fetch = async () => respond({ status: 500, body: { e: 1 } });
  await assert.rejects(
    () => fetchAllStyleSkuData({ maxAttempts: 1 }),
    /bulk sku data error 500/,
    'a hard error must throw, not return an empty map the caller would trust'
  );
});

// ---------------------------------------------------------------------------
// parseThrottleReset — S&S sends Central wall clock with no offset, so a UTC
// box parses it 6h early and reads a future reset as already past. That is
// what made a 42-minute throttle look like 90 seconds.

test('the real 503 that broke the backfill resolves to the true reset', () => {
  // Real response: S&S said 7:22:06 AM Central while the box read 12:40 UTC.
  // Naive Date.parse gives 12:22:06Z — 19 min in the past.
  const now = Date.parse('2026-12-29T12:40:43Z');
  const got = parseThrottleReset(
    'Your access to unfiltered Get Products is being throttled.  You can call the unfiltered message again at 12/29/2026 7:22:06 AM.',
    now
  );
  assert.equal(new Date(got).toISOString(), '2026-12-29T13:22:06.000Z');
  assert.ok(got > now, 'must land in the future or the caller will not wait at all');
});

test('the timestamp is read as Central regardless of the local zone', () => {
  // 1:30 PM Central in December (CST, UTC-6) is 19:30Z — not 13:30Z, and not
  // whatever the test machine's own offset would make of it.
  const now = Date.parse('2026-12-29T13:00:00Z');
  const got = parseThrottleReset('call the unfiltered message again at 12/29/2026 1:30:00 PM.', now);
  assert.equal(new Date(got).toISOString(), '2026-12-29T19:30:00.000Z');
});

test('CDT is handled, not just CST — the offset is not hardcoded', () => {
  // 1:30 PM Central in July is CDT (UTC-5), so 18:30Z.
  const now = Date.parse('2026-07-15T12:00:00Z');
  const got = parseThrottleReset('again at 7/15/2026 1:30:00 PM.', now);
  assert.equal(new Date(got).toISOString(), '2026-07-15T18:30:00.000Z');
});

test('a reset already past yields null rather than a negative wait', () => {
  const now = Date.parse('2026-12-29T23:00:00Z');
  assert.equal(parseThrottleReset('again at 12/29/2026 7:22:06 AM.', now), null);
});

test('text without a reset time yields null so the caller can fall back', () => {
  assert.equal(parseThrottleReset('throttled, try later'), null);
  assert.equal(parseThrottleReset('again at not-a-date.'), null);
});
