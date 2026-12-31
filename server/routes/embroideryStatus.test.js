import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pool from '../db.js';
import router from './embroidery.js';

test('status distinguishes stitch files and reports only paid deposits for the correct token', async t => {
  const row = {
    id: 1, access_token: 'test', status: 'ready_to_quote', cost_cents: 12000,
    customer_email: 'customer@example.invalid', stripe_session_id: 'private',
  };
  t.mock.method(pool, 'query', async () => ({ rows: [row] }));
  const app = express();
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/embroidery/requests/1/status?t=';
  for (const token of ['', 'mism', '✂✂✂✂']) assert.equal((await fetch(url + token)).status, 404);

  const res = await fetch(url + row.access_token);
  assert.match(res.headers.get('cache-control'), /no-store/);
  const status = await res.json();
  assert.equal(status.has_stitch_file, false);
  for (const field of ['access_token', 'cost_cents', 'customer_email', 'stripe_session_id']) {
    assert.equal(field in status, false);
  }

  Object.assign(row, { status: 'quoted', stitch_file_url: 'private', quote_cents: 52800, deposit_cents: 26400 });
  const quoted = await (await fetch(url + row.access_token)).json();
  assert.equal(quoted.has_stitch_file, true);
  assert.equal('stitch_file_url' in quoted, false);
  assert.equal(quoted.deposit_cents, null);
  Object.assign(row, { status: 'accepted', deposit_paid_at: '2026-12-31' });
  const paid = await (await fetch(url + row.access_token)).json();
  assert.equal(paid.deposit_paid_at, row.deposit_paid_at);
  assert.equal(paid.deposit_cents, 26400);
});
