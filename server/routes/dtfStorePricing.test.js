// The actual router with local fakes for Postgres, Spaces and Stripe.
// No vendor requests, production credentials or live orders.
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Stripe from 'stripe';
import pool from '../db.js';
import { DEFAULT_PRICING } from '../lib/shopPricingDefaults.js';
import { publicRoll, sheetLength, sheetTotalCents } from '../lib/dtfStorePricing.js';
import { getSpacesClient } from '../services/spaces.js';
import { forgetShopStatus } from '../lib/shopStatus.js';
import router, { SHEET_WIDTHS } from './gangsheetStore.js';

const settings = {
  min_ft: 1, max_ft: 20, width_12_active: true, width_34_active: true,
  standard_active: true, rush_active: true, hot_rush_active: true,
  cutoff_rush: '11:00:00', cutoff_hot_rush: '10:00:00', shipping_flat_cents: 699,
  // Retired price columns must have no effect.
  rate_standard_cents: 1, rate_12_standard_cents: 1,
};

test('DTF whole-foot pricing validates even when a client skips the length picker', () => {
  for (const length of [0, -1, true, [5], null, '3.5', 1.1, '', '6ft', 21]) {
    assert.equal(sheetLength(settings, length), null);
  }
  assert.equal(sheetLength(settings, '5'), 5);
  assert.equal(sheetLength(settings, 20), 20);
  assert.equal(sheetTotalCents(DEFAULT_PRICING, 22, 21, 'standard'), null);
  assert.equal(sheetTotalCents(DEFAULT_PRICING, 20, 5, 'standard'), null);
  assert.equal(sheetTotalCents(DEFAULT_PRICING, 22, 5, 'unknown'), null);
});

test('DTF advertised matrix follows floors, supplier availability and admin edits', () => {
  const pricing = structuredClone(DEFAULT_PRICING);
  const sheet = width => publicRoll(pricing, settings, SHEET_WIDTHS[width]);
  assert.deepEqual(sheet(22).totals[5], { standard: 6265, rush: null, hot_rush: null });
  assert.equal(sheet(22).totals[1].standard, 2500);
  assert.equal(sheet(34).totals[10].standard, null);
  assert.equal(sheet(12).totals[5].standard, 3495);
  pricing.services.g22.supplierCosts[1] = 7.5;
  pricing.services.g22.rates[1] = 16;
  assert.equal(sheet(22).totals[5].rush, 8000);
  assert.equal(sheet(22).totals[5].hot_rush, null);
  pricing.services.g34.supplierCosts[0] = 10;
  assert.equal(sheet(34).totals[10].standard, 17990);
});

test('DTF checkout rechecks the detected width, live quote, shipping and eligibility before payment', async t => {
  const pricing = structuredClone(DEFAULT_PRICING);
  const config = { ...settings };
  let closed = false;
  const saved = [], sessions = [];
  t.mock.method(pool, 'query', async (sql, args) => {
    if (sql.includes('FROM gang_sheet_store_settings')) return { rows: [config] };
    if (sql.includes('FROM shop_pricing_versions')) return { rows: [{ version: 1, config: pricing }] };
    if (sql.includes('FROM shop_status')) return { rows: [{ closed }] };
    if (sql.includes('FROM gang_sheet_layouts')) return { rows: [] };
    if (sql.includes('FROM users')) return { rows: [{ id: 4, phone: '4045550111' }] };
    if (sql.includes('INSERT INTO gang_sheet_orders')) {
      saved.push(args);
      return { rows: [{ id: saved.length }] };
    }
    if (sql.includes('UPDATE gang_sheet_orders SET stripe_session_id')) return { rows: [] };
    throw new Error('Unexpected database access in DTF test');
  });
  forgetShopStatus();
  t.after(forgetShopStatus);
  for (const key of ['SPACES_KEY', 'SPACES_SECRET', 'STRIPE_SECRET_KEY']) {
    const prior = process.env[key];
    process.env[key] = 'test_placeholder';
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const head = t.mock.method(getSpacesClient(), 'send', async () => ({}));
  const sessionPrototype = Object.getPrototypeOf(new Stripe('test_placeholder').checkout.sessions);
  t.mock.method(sessionPrototype, 'create', async input => {
    sessions.push(input);
    return { id: 'test_session', url: 'https://example.invalid/pay' };
  });
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(url + '/config');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const publicConfig = await response.json();
  assert.equal(publicConfig.press_only_cents, 300);
  assert.deepEqual(publicConfig.widths.map(w => w.in), [12, 22, 34]);
  assert.deepEqual(publicConfig.widths[1].totals[5], { standard: 6265, rush: null, hot_rush: null });
  assert.doesNotMatch(JSON.stringify(publicConfig), /supplier|material|costCents|margin|floorCents|labor|handling|6\.534/i);

  const order = {
    name: 'Test Customer', email: 'customer@example.invalid', phone: '4045550111',
    tier: 'standard', length_ft: 5, file_key: 'gangsheet-orders/2026-01/aabbcc-6600x18000.png',
    width_in: 12, price_cents: 1, attested: true, expected_total_cents: 6265,
  };
  const checkout = async (patch, expectedStatus) => {
    const res = await fetch(url + '/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...order, ...patch }),
    });
    const payload = await res.json();
    assert.equal(res.status, expectedStatus, JSON.stringify(payload));
    return payload;
  };
  await checkout({ expected_total_cents: 5995 }, 409);
  await checkout({ length_ft: 4 }, 400);
  await checkout({ length_ft: 5.5 }, 400);
  const manual = await checkout({ file_key: 'gangsheet-orders/2026-01/aabbcc-10200x18000.png' }, 409);
  assert.equal(manual.quote_required, true);
  assert.doesNotMatch(JSON.stringify(manual), /supplier|cost|margin|floor/i);
  config.width_34_active = false;
  await checkout({ file_key: 'gangsheet-orders/2026-01/aabbcc-10200x18000.png' }, 400);
  closed = true;
  forgetShopStatus();
  assert.equal((await checkout({}, 400)).closed, true);
  closed = false;
  forgetShopStatus();
  assert.equal(head.mock.callCount(), 0);
  assert.equal(saved.length, 0);
  assert.equal(sessions.length, 0);
  const ship = { delivery: 'ship', ship_address: { line1: '1 Test St', city: 'Test', state: 'GA', zip: '30213' } };
  await checkout(ship, 409);
  await checkout({ ...ship, expected_total_cents: 6964 }, 200);
  assert.deepEqual(saved[0].slice(4, 9), [5, 22, 'standard', 6265, 699]);
  assert.deepEqual(sessions[0].line_items.map(line => line.price_data.unit_amount), [6265, 699]);
  pricing.services.g22.minimum = 99;
  await checkout({}, 409);
  await checkout({ expected_total_cents: 9900 }, 200);
  assert.deepEqual(saved[1].slice(4, 9), [5, 22, 'standard', 9900, 0]);
  assert.deepEqual(sessions[1].line_items.map(line => line.price_data.unit_amount), [9900]);
});

test('Admin calculator, sheet reference and checkout use one live retail price', async t => {
  for (const key of ['JWT_SECRET', 'DEEPSEEK_API_KEY']) {
    const prior = process.env[key];
    process.env[key] = 'test_placeholder';
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const { default: jwt } = await import('jsonwebtoken');
  const { default: OpenAI } = await import('openai');
  const { default: quotesRouter } = await import('./quotes.js');
  const { default: deepseekRouter } = await import('./deepseek.js');
  const pricing = structuredClone(DEFAULT_PRICING);
  const config = { ...settings };
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM users')) return { rows: [{ deleted_at: null }] };
    if (sql.includes('FROM products')) return { rows: [{ name: 'Tee', base_price: '5', price_breaks: [{ min_qty: 6, price: 4 }] }] };
    if (sql.includes('FROM gang_sheet_store_settings')) return { rows: [config] };
    if (sql.includes('FROM shop_pricing_versions')) return { rows: [{ version: 1, config: pricing }] };
    if (sql.includes('INTO pricing_logs')) return { rows: [] };
    throw new Error('Unexpected database access in admin DTF test');
  });
  const prompts = [];
  t.mock.method(Object.getPrototypeOf(new OpenAI({ apiKey: 'test_placeholder' }).chat.completions), 'create', async input => {
    prompts.push(input.messages[0].content);
    // The AI is never the authoritative source of the sheet price.
    return { choices: [{ message: { content: '{"suggested_price":18,"gang_sheet_details":{"subtotal":1}}' } }] };
  });
  const app = express();
  app.use(express.json(), quotesRouter, deepseekRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET);
  const post = async (path, data, status = 200, authenticated = true) => {
    const response = await fetch(url + path, {
      method: 'POST', body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: 'Bearer ' + token } : {}) },
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  };
  const order = { product_id: 1, quantity: 8, graphic_width_in: 10, graphic_height_in: 12, setup_fee: 2 };
  const calculate = (patch, status) => post('/admin/calculate-price', { ...order, ...patch }, status);
  await post('/admin/calculate-price', order, 401, false);
  const result = await calculate({});
  assert.equal(result.breakdown.gang_sheet.feet_needed, 5); // 4 × 12 inches plus margins and gaps
  assert.equal(result.breakdown.gang_sheet.subtotal, 62.65);
  assert.equal(result.breakdown.pressing, 24);
  assert.equal(result.total, 120.65);
  assert.equal((await calculate({ quantity: 1, graphic_height_in: 16 })).breakdown.gang_sheet.feet_needed, 2);
  await calculate({ quantity: 1.5 }, 400);
  await calculate({ graphic_width_in: 22 }, 409);
  await calculate({ quantity: 200 }, 409);
  await calculate({ pricing_tier: 'unknown' }, 400);
  await calculate({ pricing_tier: 'rush' }, 409);
  await calculate({ pricing_tier: 'hotRush' }, 409);
  pricing.services.g22.supplierCosts[1] = 7;
  pricing.services.g22.rates[1] = 16;
  pricing.rules.pressOnly = 4;
  assert.equal((await calculate({ pricing_tier: 'rush' })).total, 146);
  config.rush_active = false;
  await calculate({ pricing_tier: 'rush' }, 409);
  const params = { product_type: 't-shirt', print_method: 'dtf', quantity: 8 };
  const advice = await post('/suggest-price', params);
  assert.equal(advice.gang_sheet_details.subtotal, 62.65);
  assert.equal(advice.menu.name, pricing.services.dtf.name);
  assert.match(prompts[0], /62\.65/);
  assert.doesNotMatch(prompts[0], /6\.534|supplierCosts|floorCents|target|KolorMatrix/);
  const rush = await post('/suggest-price', { ...params, deadline_days: 0 });
  assert.equal(rush.menu.speed, 'hot_rush');
  assert.ok(rush.gang_sheet_details.error);
  await post('/suggest-price', { ...params, quantity: 250 }, 409);
  assert.equal(prompts.length, 2);
});
