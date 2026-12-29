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
import { fetchStyleSkuData } from './ssActivewear.js';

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
