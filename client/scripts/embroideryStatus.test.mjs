import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embroideryStatus } from '../src/lib/embroideryStatus.ts';

const request = { id: 29, status: 'ready_to_quote', has_stitch_file: false };
const quoted = { ...request, status: 'quoted', quote_cents: 55300 };
const paid = { ...quoted, status: 'accepted', digitization_paid_at: '2026-12-31',
  deposit_paid_at: '2026-12-31', deposit_cents: 28900 };

test('unpaid artwork intake is distinct from a supplied stitch file', () => {
  const artwork = embroideryStatus(request, null);
  assert.equal(artwork.title, 'Artwork received');
  assert.match(artwork.detail, /No payment was taken/);
  assert.doesNotMatch(artwork.detail, /No digitizing fee/);
  assert.match(embroideryStatus({ ...request, has_stitch_file: true }, null).detail, /No digitizing fee/);
});

test('the saved quote and paid deposit are separate stages', () => {
  assert.match(embroideryStatus(quoted, null).detail, /\$553\.00/);
  for (const checkout of ['deposit', null]) {
    const result = embroideryStatus(paid, checkout);
    assert.equal(result.title, 'Deposit received');
    assert.match(result.detail, /\$553\.00.*\$289\.00.*\$264\.00/);
    assert.doesNotMatch(result.detail, /digitizing|email/i);
  }
});

test('a redirect or digitizing credit alone never confirms a quote deposit', () => {
  const awaiting = { ...quoted, deposit_cents: 28900 };
  assert.equal(embroideryStatus(awaiting, 'deposit').tone, 'waiting');
  assert.equal(embroideryStatus(awaiting, 'digitizing').tone, 'waiting');
  const digitized = { ...request, status: 'paid', digitization_paid_at: '2026-12-31' };
  assert.equal(embroideryStatus(digitized, 'digitizing').title, 'Digitizing payment received');
  assert.equal(embroideryStatus({ ...digitized, ...awaiting }, 'deposit').tone, 'waiting');
  assert.equal(embroideryStatus({ ...digitized, ...awaiting }, null).title, 'Quote ready');
  const credited = { ...paid, quote_cents: 52800, deposit_cents: 26400 };
  assert.match(embroideryStatus(credited, 'deposit').detail, /Remaining balance \$264\.00/);
});
