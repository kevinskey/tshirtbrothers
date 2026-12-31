import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embroideryLink, embroideryEstimate, embroideryNotes } from '../src/lib/embroideryEstimate.ts';

function read(job) {
  const url = new URL(embroideryLink(job), 'https://example.com');
  assert.equal(url.pathname, '/embroidery');
  assert.equal(url.searchParams.has('price'), false);
  return url.searchParams;
}

const job = { service: 'cap', quantity: 24, stitches: 12500, speed: 'rush', digitize: false };

test('stock caps, polos and customer garments retain the chosen artwork mode and request', () => {
  for (const [service, productName, placement] of [
    ['cap', 'Stock cap', 'hat_front'],
    ['polo', 'Stock polo', 'left_chest'],
    ['stitch', null, 'left_chest'],
  ]) {
    for (const speed of ['standard', 'rush', 'hot_rush']) {
      for (const digitize of [true, false]) {
        const params = read({ ...job, service, speed, digitize, price: 123 });
        assert.deepEqual(embroideryEstimate(params), {
          garmentMode: productName ? 'tsb' : 'own', artMode: digitize ? 'image' : 'stitch',
          item: { productName, placement, quantity: '24' }, speed, stitches: '12500',
        });
      }
    }
  }
});

test('direct visits and malformed links keep the usual blank form', () => {
  assert.equal(embroideryEstimate(new URLSearchParams()), null);
  for (const [key, value] of [
    ['service', 'dtf'], ['speed', 'custom'], ['digitize', 'false'], ['qty', '0'],
    ['qty', '250'], ['qty', '2.5'], ['stitches', '500001'], ['stitches', '8e3'],
  ]) {
    const params = read(job);
    params.set(key, value);
    assert.equal(embroideryEstimate(params), null);
  }
});

test('notes use current preferences and keep free text without stale quantity or artwork choices', () => {
  assert.equal(embroideryNotes('  Blue thread ', 'hot_rush', '9000'),
    'Requested turnaround: Same day. Estimated stitches per logo: 9000.\nBlue thread');
  assert.equal(embroideryNotes('', 'standard', ''), 'Requested turnaround: Standard.');
});
