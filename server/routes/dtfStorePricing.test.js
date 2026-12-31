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
import shopPricingRouter, { adminRouter as pricingAdmin } from './shopPricing.js';

const privateFields = /kolormatrix|supplier|material|costCents|margin|floorCents|labor|handling|pickupFee|purchasePct|oneFootRush|discounts|allocations|supplies|pickupCents|allowanceCents|discountCents|6\.534/i;
const noPrice = { standard: null, rush: null, hot_rush: null };

const settings = {
  min_ft: 1, max_ft: 20, width_12_active: true, width_34_active: true,
  standard_active: true, rush_active: true, hot_rush_active: true,
  cutoff_rush: '11:00:00', cutoff_hot_rush: '10:00:00', shipping_flat_cents: 699,
  // Retired price columns must have no effect.
  rate_standard_cents: 1, rate_12_standard_cents: 1,
};

test('DTF whole-foot pricing validates even when a client skips the length picker', () => {
  const pricing = structuredClone(DEFAULT_PRICING);
  pricing.kolormatrix.dtfAvailable = true;
  for (const length of [0, -1, true, [5], null, '3.5', 1.1, '', '6ft', 21]) {
    assert.equal(sheetLength(settings, length), null);
  }
  assert.equal(sheetLength(settings, '5'), 5);
  assert.equal(sheetLength(settings, 20), 20);
  assert.equal(sheetTotalCents(pricing, 22, 21, 'standard'), null);
  assert.equal(sheetTotalCents(pricing, 20, 5, 'standard'), null);
  assert.equal(sheetTotalCents(pricing, 22, 5, 'unknown'), null);
});

test('Pausing outsourced DTF blocks both wide rolls, while the in-house roll remains available', () => {
  const pricing = structuredClone(DEFAULT_PRICING);
  const km = pricing.kolormatrix;
  const sheet = width => publicRoll(pricing, settings, SHEET_WIDTHS[width]);
  km.g34.enabled = true;
  km.g34.costs[0] = 10;
  for (const width of [22, 34]) {
    const roll = sheet(width);
    assert.equal(roll.quote_only, true);
    for (const prices of Object.values(roll.totals)) assert.deepEqual(prices, noPrice);
  }
  const house = sheet(12);
  assert.equal(house.quote_only, false);
  assert.equal(house.totals[5].standard, 3495);
  km.dtfAvailable = true;
  assert.equal(sheet(34).totals[10].standard, 17990);
  km.g22.enabled = false;
  assert.equal(sheet(22).quote_only, true);
  assert.equal(sheet(34).quote_only, false);
  km.g22.enabled = true;
  km.available = false;
  assert.equal(sheet(22).quote_only, true);
  assert.equal(sheet(34).quote_only, true);
  assert.deepEqual(sheet(12), house);
});

test('DTF advertised matrix follows per-tier supplier costs, availability, one-foot Rush and retail overrides', () => {
  const pricing = structuredClone(DEFAULT_PRICING);
  const km = pricing.kolormatrix;
  km.dtfAvailable = true;
  const sheet = width => publicRoll(pricing, settings, SHEET_WIDTHS[width]);
  const roll = sheet(22);
  assert.equal(roll.quote_only, false);
  assert.deepEqual(roll.totals[5], { standard: 6265, rush: 7890, hot_rush: 11141 });
  assert.equal(roll.totals[1].standard, 2500);
  assert.equal(roll.totals[1].rush, 2851);
  km.g22.oneFootRush = null;
  assert.equal(sheet(22).totals[1].rush, 2689);
  assert.equal(sheet(22).totals[5].rush, 7890);
  assert.equal(sheet(34).totals[10].standard, null);
  assert.equal(sheet(12).totals[5].standard, 3495);
  km.g22.available[2] = false;
  km.g22.costs[1] = null;
  assert.deepEqual(sheet(22).totals[5], { standard: 6265, rush: null, hot_rush: null });
  km.g22.costs[1] = 7.5;
  pricing.services.g22.rates[1] = 16;
  assert.equal(sheet(22).totals[5].rush, 8000);
  assert.equal(sheet(22).totals[5].hot_rush, null);
  km.g34.costs[0] = 10;
  assert.equal(sheet(34).quote_only, true);
  km.g34.enabled = true;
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
  app.use(express.json());
  app.use('/shop-pricing', shopPricingRouter);
  app.use(router);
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
  assert.deepEqual(publicConfig.widths[1].totals[5], noPrice);
  assert.equal(publicConfig.widths[1].quote_only, true);
  assert.doesNotMatch(JSON.stringify(publicConfig), privateFields);
  const km = pricing.kolormatrix;
  const menu = async () => {
    const res = await fetch(url + '/shop-pricing/menu');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), privateFields);
    const service = data.services.find(s => s.id === 'g22');
    return service.totals[service.quantities.indexOf(5)];
  };
  const override = { kolormatrix: { available: true, dtfAvailable: true, pickupFee: 0 }, discounts: [{ threshold: 1, percent: 90 }] };
  const estimate = async () => {
    const res = await fetch(url + '/shop-pricing/estimate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'g22', quantity: 5, ...override }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), privateFields);
    return data;
  };
  assert.equal(await menu(), null);
  assert.equal((await estimate()).quoteRequired, true);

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
  const paused = await checkout(override, 409);
  assert.equal(paused.quote_required, true);
  assert.doesNotMatch(JSON.stringify(paused), privateFields);
  km.dtfAvailable = true;
  assert.equal(await menu(), 6265);
  assert.equal((await estimate()).totalCents, 6265);
  km.g22.available[0] = false;
  assert.equal((await checkout({}, 409)).quote_required, true);
  km.g22.available[0] = true;
  km.g22.costs[0] = null;
  assert.equal((await checkout({}, 409)).quote_required, true);
  km.g22.costs[0] = 7;
  await checkout({}, 409); // the customer's previous estimate used $6/ft
  km.g22.costs[0] = 6;
  km.pickupFee = 6;
  assert.equal(await menu(), 6414);
  assert.equal((await estimate()).totalCents, 6414);
  await checkout(override, 409);
  km.pickupFee = 5;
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
  pricing.services.g22.minimum = 25;
  km.pickupFee = 6;
  await checkout({ ...override, expected_total_cents: 6414 }, 200);
  assert.deepEqual(saved[2].slice(4, 9), [5, 22, 'standard', 6414, 0]);
  assert.deepEqual(sessions[2].line_items.map(line => line.price_data.unit_amount), [6414]);

  // A $30 purchase earns the highest matching discount once. The $6 pickup
  // and $4 handling are undiscounted. The checkout uses the new cost floor.
  km.discounts = [{ threshold: 20, percent: 2 }, { threshold: 30, percent: 5 }];
  assert.equal(await menu(), 6171);
  assert.equal((await estimate()).totalCents, 6171);
  await checkout({ expected_total_cents: 6171 }, 200);
  assert.deepEqual(saved[3].slice(4, 9), [5, 22, 'standard', 6171, 0]);
  assert.deepEqual(sessions[3].line_items.map(line => line.price_data.unit_amount), [6171]);
  km.dtfAvailable = false;
  assert.equal((await checkout({ expected_total_cents: 6171 }, 409)).quote_required, true);
  await checkout({ file_key: 'gangsheet-orders/2026-01/aabbcc-3600x18000.png', expected_total_cents: 3495 }, 200);
  assert.deepEqual(saved[4].slice(4, 9), [5, 12, 'standard', 3495, 0]);
  assert.deepEqual(sessions[4].line_items.map(line => line.price_data.unit_amount), [3495]);
  assert.equal(sessions.length, 5);
  assert.doesNotMatch(JSON.stringify(sessions), privateFields);
});

test('Supplier preview is admin-only, validates drafts and counts one pickup across mixed widths', async t => {
  const { default: jwt } = await import('jsonwebtoken');
  const prior = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test_placeholder';
  t.after(() => {
    if (prior === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prior;
  });
  const reads = t.mock.method(pool, 'query', async () => ({ rows: [{ deleted_at: null }] }));
  const app = express();
  app.use(express.json(), pricingAdmin);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = structuredClone(DEFAULT_PRICING);
  const lines = [
    { service: 'g22', speed: 'standard', feet: 20, count: 2 },
    { service: 'g34', speed: 'standard', feet: 1 },
  ];
  const preview = async (status, role = 'admin', order = lines) => {
    const headers = { 'Content-Type': 'application/json' };
    if (role) headers.Authorization = 'Bearer ' + jwt.sign({ id: 12, role }, process.env.JWT_SECRET);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/supplier-preview`, {
      method: 'POST', headers, body: JSON.stringify({ config, lines: order }),
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    return result;
  };
  await preview(401, null);
  await preview(403, 'customer');
  await preview(400); // uncosted 34-inch roll
  const km = config.kolormatrix;
  km.g34.costs[0] = 10;
  km.g34.enabled = true;
  await preview(400, 'admin', []);
  await preview(400, 'admin', [{ ...lines[0], count: 0 }]);
  km.pickupFee = -1;
  await preview(400);
  km.pickupFee = 5;
  assert.equal((await preview(200)).paused, true);
  km.dtfAvailable = true;
  assert.deepEqual(await preview(200), {
    paused: false, sheetCount: 3, subtotalCents: 25000, discountPct: 5,
    discountCents: 1250, allowanceCents: 2114, pickupCents: 500, totalCents: 26364,
  });
  for (const call of reads.mock.calls) assert.match(call.arguments[0], /^SELECT .* FROM users /);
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
  const inHouse = await calculate({});
  assert.equal(inHouse.breakdown.gang_sheet.roll_width_in, 12);
  assert.equal(inHouse.breakdown.gang_sheet.copies_across, 1);
  assert.equal(inHouse.breakdown.gang_sheet.feet_needed, 9);
  assert.equal(inHouse.breakdown.gang_sheet.subtotal, 62.91);
  assert.equal(inHouse.total, 120.91);
  await calculate({ graphic_width_in: 11.81 }, 409);
  await calculate({ quantity: 20 }, 409);
  config.width_12_active = false;
  await calculate({}, 409);
  config.width_12_active = true;
  const km = pricing.kolormatrix;
  km.dtfAvailable = true;
  const result = await calculate({});
  assert.equal(result.breakdown.gang_sheet.roll_width_in, 22);
  assert.equal(result.breakdown.gang_sheet.feet_needed, 5); // 4 × 12 inches plus margins and gaps
  assert.equal(result.breakdown.gang_sheet.subtotal, 62.65);
  assert.equal(result.breakdown.pressing, 24);
  assert.equal(result.total, 120.65);
  assert.equal((await calculate({ quantity: 1, graphic_height_in: 16 })).breakdown.gang_sheet.feet_needed, 2);
  await calculate({ quantity: 1.5 }, 400);
  await calculate({ graphic_width_in: 22 }, 409);
  await calculate({ quantity: 200 }, 409);
  await calculate({ pricing_tier: 'unknown' }, 400);
  km.g22.available[1] = false;
  km.g22.costs[2] = null;
  assert.equal((await calculate({ pricing_tier: 'rush' })).breakdown.gang_sheet.roll_width_in, 12);
  assert.equal((await calculate({ pricing_tier: 'hotRush' })).breakdown.gang_sheet.roll_width_in, 12);
  await calculate({ pricing_tier: 'hotRush', graphic_width_in: 12 }, 409);
  km.g22.available[1] = true;
  km.g22.costs[1] = 7;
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
  assert.equal(rush.gang_sheet_details.roll_width_in, 12);
  km.dtfAvailable = false;
  const paused = await post('/suggest-price', params);
  assert.equal(paused.gang_sheet_details.roll_width_in, 12);
  assert.equal(paused.gang_sheet_details.subtotal, 62.91);
  assert.match(prompts[2], /"roll_width_in":12/);
  assert.doesNotMatch(prompts[2], /22-inch/);
  assert.equal(paused.menu.total, advice.menu.total);
  assert.doesNotMatch(prompts.join('\n'), /kolormatrix|pickupFee|purchasePct|discounts|oneFootRush|floorCents/i);
  await post('/suggest-price', { ...params, quantity: 250 }, 409);
  assert.equal(prompts.length, 3);
});
