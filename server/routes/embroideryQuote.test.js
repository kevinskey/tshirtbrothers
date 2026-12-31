import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import pool from '../db.js';
import embroidery from './embroidery.js';

async function quoteClient(t, row, onSave = () => assert.fail('Unexpected save')) {
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'embroidery-quote-test';
  t.after(() => {
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
  });
  const token = jwt.sign({id: 1, role: 'admin'}, process.env.JWT_SECRET);
  t.mock.method(pool, 'query', async (sql, values) => {
    if (sql.includes('FROM users') || sql.includes('FROM shop_pricing_versions')) return {rows: []};
    if (sql.includes('FROM embroidery_requests')) {
      assert.match(sql, /xmin::text AS row_version/);
      return {rows: [{id: 7, quantity: 2, garment_mode: 'tsb', row_version: '123', ...row}]};
    }
    if (sql.startsWith('UPDATE embroidery_requests')) return onSave(sql, values);
    assert.fail(sql);
  });
  const app = express();
  app.use(express.json(), embroidery);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return body => fetch('http://127.0.0.1:' + server.address().port + '/embroidery/requests/7/quote', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    body: JSON.stringify({stitchCount: 5000, ...body}),
  });
}

test('sending requires a positive cost and price for every shop-supplied blank, preview stays available', async t => {
  const post = await quoteClient(t, {});
  const garment = {quantity: 1, centsPerPiece: 2000, costCentsPerPiece: 800};
  for (const cost of [undefined, null, 0, -1, 0.5]) {
    for (const input of [
      {garmentCentsPerPiece: 2000, garmentCostCentsPerPiece: cost},
      {garments: [garment, {...garment, costCentsPerPiece: cost}]},
    ]) {
      const res = await post(input);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /positive cost and selling price/);
    }
  }
  assert.equal((await post({garmentCostCentsPerPiece: 800})).status, 400);
  assert.equal((await post({dryRun: true, garmentCentsPerPiece: 2000})).status, 200);
  const preview = await post({dryRun: true, garments: [garment, garment]});
  assert.equal(preview.status, 200);
  const lines = (await preview.json()).lines.filter(l => l.key === 'garment');
  assert.deepEqual(lines.map(l => l.costCents), [800, 800]);
});

test('a concurrent payment or requote prevents a stale save and skips the quote email', async t => {
  let attempts = 0;
  const post = await quoteClient(t, {}, (sql, values) => {
    assert.match(sql, /WHERE id = \$8 AND deposit_paid_at IS NULL AND xmin::text = \$9/);
    assert.equal(values[8], '123');
    attempts++;
    // PostgreSQL returns no rows when a concurrent write changes xmin.
    return {rows: []};
  });
  for (const input of [
    {garmentCentsPerPiece: 2000, garmentCostCentsPerPiece: 800},
    {shopService: 'polo'},
    {shopService: 'cap'},
  ]) {
    const res = await post(input);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /payment changed/);
  }
  assert.equal(attempts, 3);
});

test('customer-supplied garments need no cost and a cleared deposit blocks sending', async t => {
  const post = await quoteClient(t, {garment_mode: 'own', deposit_paid_at: new Date()});
  assert.equal((await post({dryRun: true})).status, 200);
  assert.equal((await post({})).status, 409);
});

test('separately priced garment counts must match the quote, independently of design runs', async t => {
  let attempts = 0;
  const post = await quoteClient(t, {}, () => {
    attempts++;
    return {rows: []}; // Stop at the save guard without sending email.
  });
  const garment = {quantity: 1, centsPerPiece: 2000, costCentsPerPiece: 800};
  const garments = [garment, garment];
  for (const quantity of [1, 4]) {
    const res = await post({quantity, garments});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /add up to the quote quantity/);
  }
  assert.equal(attempts, 0);
  const designs = [{quantity: 2, stitchCount: 5000}, {quantity: 1, stitchCount: 4000}];
  assert.equal((await post({quantity: 2, garments, designs})).status, 409);
  assert.equal(attempts, 1);
});
