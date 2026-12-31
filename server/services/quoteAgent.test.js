// Run: node --test server/services/quoteAgent.test.js
//
// The agent reads email with a model, so the only safe assumption is that
// the model's output is wrong in some way. These tests pin the guardrails
// that stand between a bad reading and a number going out:
//
//   - normalizeParsed must drop names the engine doesn't know (an unknown
//     garment makes computeQuote throw, which would read to Doc as "we
//     can't price this" when the real cause is a hallucinated style name)
//   - assessFit must never DECLINE on an ambiguous read — only 'review'
//   - priceRequest must record every assumption it priced on, because a
//     guessed ink-colour count moves a screen-print total a long way

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isIgnoredSender, normalizeParsed, assessFit, priceRequest, buildDraftReply,
} from './quoteAgent.js';

const OPTIONS = {
  garments: ['T-shirt', 'Hoodie'],
  tiers: ['Standard', 'Premium', 'Ultra'],
  methods: ['Screen Print', 'DTF', 'DTG', 'Embroidery'],
};

// Mirrors the real table shape (node-postgres hands NUMERIC back as strings,
// which is exactly the trap computeQuote coerces around).
const TABLES = {
  garments: [
    { name: 'T-shirt', quality_tier: 'Standard', base_cost: '2.95', qty_breaks: null, active: true },
    { name: 'T-shirt', quality_tier: 'Premium', base_cost: '4.03', qty_breaks: null, active: true },
    { name: 'Hoodie', quality_tier: 'Standard', base_cost: '14.00', qty_breaks: null, active: true },
  ],
  printMethods: [
    { name: 'Screen Print', base_per_piece_cost: '1.50', setup_fee_per_color: '20', charges_per_color: true, qty_breaks: null, active: true },
    { name: 'DTF', base_per_piece_cost: '2.75', setup_fee_per_color: '0', charges_per_color: false, qty_breaks: null, active: true },
    { name: 'Embroidery', base_per_piece_cost: '5.00', setup_fee_per_color: '25', charges_per_color: false, qty_breaks: null, active: true },
  ],
  quantityTiers: [
    { min_qty: 1, max_qty: 10, discount_pct: '0', sort_order: 1 },
    { min_qty: 11, max_qty: 100, discount_pct: '0.10', sort_order: 2 },
    { min_qty: 101, max_qty: null, discount_pct: '0.20', sort_order: 3 },
  ],
  settings: {
    markup_multiplier: '2', rush_surcharge_pct: '0.05', standard_turnaround: 10,
    rush_turnaround: 5, same_day_rush_pct: '0.75', size_upcharges: { '2XL': 2, '3XL': 4 },
  },
};

// ── sender filtering ──────────────────────────────────────────────────────

test('our own aliases and robots are never customers', () => {
  assert.equal(isIgnoredSender('orders@tshirtbrothers.com'), true);
  assert.equal(isIgnoredSender('no-reply@someapp.com'), true);
  assert.equal(isIgnoredSender('noreply@someapp.com'), true);
  assert.equal(isIgnoredSender('receipts@stripe.com'), true);
  assert.equal(isIgnoredSender('bounces@mail.example.com'), true);
  assert.equal(isIgnoredSender(''), true);
  assert.equal(isIgnoredSender(null), true);
});

test('a real customer passes the filter', () => {
  assert.equal(isIgnoredSender('coach.wilson@gmail.com'), false);
  // Not a substring match: this is a customer, not us.
  assert.equal(isIgnoredSender('kevin@tshirtbrothers.com.customer.org'), false);
});

// ── normalisation ─────────────────────────────────────────────────────────

test('a garment the engine does not stock is dropped, not passed through', () => {
  const p = normalizeParsed({
    is_quote_request: true,
    items: [{ quantity: 50, description: 'tees', garment: 'Bella Canvas 3001', quality_tier: 'Deluxe', method: 'Vinyl' }],
  }, OPTIONS);
  assert.equal(p.items[0].garment, null);
  assert.equal(p.items[0].quality_tier, null);
  assert.equal(p.items[0].method, null);
});

test('absurd quantities and colour counts are rejected, not clamped into plausibility', () => {
  const p = normalizeParsed({
    is_quote_request: true,
    items: [{ quantity: 9_999_999, description: 'x', colors_per_location: 99, num_locations: 0 }],
  }, OPTIONS);
  assert.equal(p.items[0].quantity, null);
  assert.equal(p.items[0].colors_per_location, null);
  assert.equal(p.items[0].num_locations, null);
});

test('a made-up category falls back to unknown', () => {
  const p = normalizeParsed({ is_quote_request: true, category: 'sublimation_mugs', items: [] }, OPTIONS);
  assert.equal(p.category, 'unknown');
});

test('a free-text deadline is not accepted as a date', () => {
  assert.equal(normalizeParsed({ needed_by: 'next Friday' }, OPTIONS).needed_by, null);
  assert.equal(normalizeParsed({ needed_by: '2027-02-14' }, OPTIONS).needed_by, '2027-02-14');
});

test('is_quote_request must be explicitly true', () => {
  assert.equal(normalizeParsed({ is_quote_request: 'yes' }, OPTIONS).is_quote_request, false);
  assert.equal(normalizeParsed({}, OPTIONS).is_quote_request, false);
});

// ── fit ───────────────────────────────────────────────────────────────────

const req = (over = {}) => normalizeParsed({
  is_quote_request: true,
  category: 'screen_print',
  items: [{ quantity: 50, description: '50 tees, 1 colour front', garment: 'T-shirt', method: 'Screen Print' }],
  ...over,
}, OPTIONS);

test('a normal screen-print job fits', () => {
  assert.equal(assessFit(req()).verdict, 'fits');
});

test('embroidery past 1000 pieces is out of scope with a reason', () => {
  const fit = assessFit(req({
    category: 'embroidery',
    items: [{ quantity: 1200, description: 'polos', garment: 'T-shirt', method: 'Embroidery' }],
  }));
  assert.equal(fit.verdict, 'out_of_scope');
  assert.match(fit.reason, /1000-piece/);
});

test('1000 pieces of embroidery is still in scope — the rule is PAST 1000', () => {
  const fit = assessFit(req({
    category: 'embroidery',
    items: [{ quantity: 1000, description: 'polos', garment: 'T-shirt', method: 'Embroidery' }],
  }));
  assert.equal(fit.verdict, 'fits');
});

test('an ambiguous email is reviewed, never declined', () => {
  assert.equal(assessFit(req({ items: [] })).verdict, 'review');
  assert.equal(assessFit(req({ category: 'unknown' })).verdict, 'review');
  assert.equal(
    assessFit(req({ items: [{ quantity: null, description: 'some shirts' }] })).verdict,
    'review',
  );
});

// ── pricing ───────────────────────────────────────────────────────────────

test('a fully specified job prices and reports no assumptions', async () => {
  const q = await priceRequest(req({
    items: [{
      quantity: 50, description: '50 tees', garment: 'T-shirt', quality_tier: 'Standard',
      method: 'Screen Print', colors_per_location: 1, num_locations: 1,
    }],
  }), TABLES);
  assert.equal(q.all_priced, true);
  assert.equal(q.quantity, 50);
  // base = (2.95 + 1.50) × 50 = 222.50; −10% tier = 200.25; +20 setup = 220.25; ×2
  assert.equal(q.total, 440.5);
  assert.equal(q.per_shirt, 8.81);
  assert.deepEqual(q.assumptions, []);
});

test('every guess the engine priced on is recorded as an assumption', async () => {
  const q = await priceRequest(req({
    items: [{ quantity: 50, description: '50 shirts with our logo' }],
  }), TABLES);
  assert.equal(q.all_priced, true);
  // Garment, tier, locations and — the expensive one — ink colours.
  assert.ok(q.assumptions.some((a) => /Assumed garment/.test(a)));
  assert.ok(q.assumptions.some((a) => /Assumed Standard quality/.test(a)));
  assert.ok(q.assumptions.some((a) => /ink colour/.test(a)), 'ink-colour guess must be called out');
});

test('a line with no quantity is reported unpriced rather than defaulted to 1', async () => {
  const q = await priceRequest(req({
    items: [{ quantity: null, description: 'some hoodies', garment: 'Hoodie', method: 'DTF' }],
  }), TABLES);
  assert.equal(q.any_priced, false);
  assert.equal(q.lines[0].priced, false);
  assert.match(q.lines[0].reason, /no quantity/);
});

test('an engine refusal is captured on the line, not thrown', async () => {
  // Hoodie has no Premium row in the table.
  const q = await priceRequest(req({
    items: [{ quantity: 20, description: 'premium hoodies', garment: 'Hoodie', quality_tier: 'Premium', method: 'DTF' }],
  }), TABLES);
  assert.equal(q.lines[0].priced, false);
  assert.match(q.lines[0].reason, /Unknown garment/);
  assert.equal(q.all_priced, false);
});

test('multi-line orders pool the quantity discount, as a web quote would', async () => {
  const q = await priceRequest(req({
    items: [
      { quantity: 60, description: 'tees', garment: 'T-shirt', quality_tier: 'Standard', method: 'DTF', num_locations: 1, colors_per_location: 1 },
      { quantity: 60, description: 'hoodies', garment: 'Hoodie', quality_tier: 'Standard', method: 'DTF', num_locations: 1, colors_per_location: 1 },
    ],
  }), TABLES);
  assert.equal(q.all_priced, true);
  // 120 pooled pieces reach the 101+ tier even though no single line does.
  assert.equal(q.lines[0].breakdown.discount_pct, 0.2);
  assert.equal(q.lines[0].breakdown.discount_quantity, 120);
});

test('a size mix is priced with upcharges; no size mix is priced at base', async () => {
  const withSizes = await priceRequest(req({
    items: [{
      quantity: 10, description: 'tees', garment: 'T-shirt', quality_tier: 'Standard',
      method: 'DTF', num_locations: 1, colors_per_location: 1,
      sizes: [{ size: 'L', quantity: 8 }, { size: '2XL', quantity: 2 }],
    }],
  }), TABLES);
  assert.equal(withSizes.quantity, 10);
  assert.equal(withSizes.lines[0].breakdown.size_upcharge_total, 4); // 2 × $2
});

// ── the draft reply ───────────────────────────────────────────────────────

test('an out-of-scope job gets a call-me note with no price in it', () => {
  const parsed = req({ category: 'embroidery' });
  const reply = buildDraftReply(parsed, { lines: [], all_priced: false, quantity: 0, total: 0, per_shirt: null }, { verdict: 'out_of_scope' });
  assert.match(reply, /470\) 622-1392/);
  assert.doesNotMatch(reply, /\$/, 'no number should appear on a job we have not priced');
});

test('open questions become the body of the reply, and no total is quoted', () => {
  const parsed = req({ open_questions: ['What sizes do you need?'] });
  const reply = buildDraftReply(parsed, { lines: [], all_priced: false, quantity: 0, total: 0, per_shirt: null }, { verdict: 'review' });
  assert.match(reply, /What sizes do you need\?/);
  assert.doesNotMatch(reply, /\$/);
});

test('a clean quote states the per-shirt price and the total', () => {
  const reply = buildDraftReply(req(), {
    lines: [], all_priced: true, quantity: 50, total: 440.5, per_shirt: 8.81, turnaround_days: 10,
  }, { verdict: 'fits' });
  assert.match(reply, /\$8\.81 each/);
  assert.match(reply, /\$440\.50 all in/);
});

// ── rush, and the quote-we-already-sent trap ──────────────────────────────
//
// Both of these come from the first production sweep (2026-12-28), which
// drafted $51.80 for a customer forwarding back our own $72.52 quote.

import { rushDaysFor, referencesExistingQuote, deadlineIsSuspect } from './quoteAgent.js';

const NOW = new Date('2026-12-28T12:00:00Z');

test('no deadline means no rush', () => {
  assert.equal(rushDaysFor(null, TABLES, NOW), 0);
  assert.equal(rushDaysFor('not a date', TABLES, NOW), 0);
});

test('a deadline inside the standard turnaround charges rush per day early', () => {
  // standard_turnaround is 10; needed in 4 days => 6 days early.
  assert.equal(rushDaysFor('2027-01-01', TABLES, NOW), 6);
});

test('a comfortable deadline is not a rush job', () => {
  assert.equal(rushDaysFor('2027-03-01', TABLES, NOW), 0);
});

test('a past-due date never scales the surcharge without limit', () => {
  // Originally this clamped to the full ladder (10). That turned out to be
  // the WRONG call: a past date is nearly always a misread, and clamping
  // applied the same-day premium to it. It now prices as non-rush and says
  // so — see the wrong-year tests at the end of this file.
  assert.equal(rushDaysFor('2026-12-01', TABLES, NOW), 0);
  // Today itself is not past-due, so the ladder still clamps at standard.
  assert.equal(rushDaysFor('2026-12-28', TABLES, NOW), 10);
});

test('rush actually reaches the price, and is disclosed as an assumption', async () => {
  const items = [{
    quantity: 50, description: 'tees', garment: 'T-shirt', quality_tier: 'Standard',
    method: 'DTF', num_locations: 1, colors_per_location: 1,
  }];
  const calm = await priceRequest(req({ items, needed_by: null }), TABLES, NOW);
  const rushed = await priceRequest(req({ items, needed_by: '2027-01-01' }), TABLES, NOW);
  assert.ok(rushed.total > calm.total, 'a rush deadline must cost more than a calm one');
  assert.ok(rushed.assumptions.some((a) => /rush/i.test(a)), 'the rush must be disclosed');
});

test('shop deadlines flag a rush charge only if the new price book added one', async () => {
  const { DEFAULT_PRICING } = await import('../lib/shopPricingDefaults.js');
  const tables = { ...TABLES, shopPricing: DEFAULT_PRICING };
  const items = [{ quantity: 24, description: 'tees', garment: 'T-shirt', quality_tier: 'Standard',
    method: 'DTF', num_locations: 1, colors_per_location: 1 }];
  const quote = needed_by => priceRequest(req({ items, needed_by }), tables, NOW);
  const normal = await quote('2027-01-01');
  const tomorrow = await quote('2026-12-29');
  assert.equal(normal.total, 312);
  assert.equal(normal.assumptions.some(a => /rush/i.test(a)), false);
  assert.equal(tomorrow.total, 374.4);
  assert.equal(tomorrow.assumptions.some(a => /rush/i.test(a)), true);
});

test('our own quote email, forwarded back, is recognised', () => {
  assert.ok(referencesExistingQuote({
    subject: 'Fw: Your T-Shirt Brothers quote — $72.52 for 2 t-shirts', body: '',
  }));
  assert.ok(referencesExistingQuote({ subject: 'Re: question', body: 'about Invoice TSB-1042' }));
  assert.ok(referencesExistingQuote({ subject: '', body: 'see https://tshirtbrothers.com/invoice/view/88' }));
  assert.ok(referencesExistingQuote({ subject: 'Quote #330 question', body: '' }));
});

test('an ordinary new request is not mistaken for an existing quote', () => {
  assert.equal(referencesExistingQuote({
    subject: 'Need a quote for 50 shirts', body: 'Can you price 50 tees for our team?',
  }), null);
  assert.equal(referencesExistingQuote({ subject: '', body: '' }), null);
});

test('a follow-up on an existing quote is sent to review, never re-priced', () => {
  const fit = assessFit(req(), { existingQuoteRef: 'Your T-Shirt Brothers quote' });
  assert.equal(fit.verdict, 'review');
  assert.match(fit.reason, /already sent/);
  // The reason has to say WHY there's no number, or it reads as a failure.
  assert.match(fit.reason, /undercut/);
});

// ── the wrong-year trap (found on the 2026-12-29 production sweep) ────────
//
// The model resolved "by Thursday, Dec 31" to 2025-12-31 and "for Friday" to
// 2025-11-20. Both are in the past, which clamped the rush ladder to its
// maximum and tripped the SAME-DAY 75% premium — pricing one DTF shirt at
// $45.33 instead of about $26. A misread date must never be the most
// expensive reading.

test('a past-due deadline is treated as a misread, not a max-rush job', () => {
  assert.equal(deadlineIsSuspect('2025-12-31', NOW), true);
  assert.equal(rushDaysFor('2025-12-31', TABLES, NOW), 0);
  assert.equal(rushDaysFor('2025-11-20', TABLES, NOW), 0);
});

test('today and the near future are not suspect', () => {
  assert.equal(deadlineIsSuspect('2026-12-28', NOW), false);
  assert.equal(deadlineIsSuspect('2027-01-01', NOW), false);
  assert.equal(deadlineIsSuspect(null, NOW), false);
});

test('a genuine near deadline still charges rush', () => {
  assert.ok(rushDaysFor('2027-01-01', TABLES, NOW) > 0);
});

test('a past-due date is flagged in the assumptions, not priced silently', async () => {
  const q = await priceRequest(req({
    needed_by: '2025-12-31',
    items: [{
      quantity: 1, description: 'one dtf shirt', garment: 'T-shirt',
      quality_tier: 'Standard', method: 'DTF', num_locations: 1, colors_per_location: 1,
    }],
  }), TABLES, NOW);
  assert.ok(q.assumptions.some((a) => /in the past/.test(a)), 'must say the date looks wrong');
  // (2.95 + 2.75) x 2 = 11.40 — no rush, and nowhere near the same-day price.
  assert.equal(q.total, 11.4);
});

test('email and web pricing agree through the Eastern DST weekend, including mixed methods', async () => {
  const { DEFAULT_PRICING } = await import('../lib/shopPricingDefaults.js');
  const tables = {
    ...TABLES, shopPricing: DEFAULT_PRICING,
    printMethods: [...TABLES.printMethods, { ...TABLES.printMethods[1], name: 'DTG' }],
  };
  const now = new Date('2026-03-07T02:00:00Z'); // Friday evening in Georgia
  const items = ['DTF', 'DTG'].map(method => ({
    quantity: 24, description: 'tees', garment: 'T-shirt', quality_tier: 'Standard',
    method, num_locations: 1, colors_per_location: 1,
  }));
  const quote = needed_by => priceRequest(req({ items, needed_by }), tables, now);
  const friday = await quote('2026-03-06');
  assert.equal(friday.lines[0].total, 405.60);
  assert.equal(friday.assumptions.some(a => /in the past/.test(a)), false);
  const monday = await quote('2026-03-09');
  assert.equal(monday.lines[0].total, 374.40);
  assert.equal(monday.lines[0].turnaround_days, 1);
  assert.equal(monday.lines[1].breakdown.rush_days, 7);
  const tuesday = await quote('2026-03-10');
  assert.equal(tuesday.lines[0].total, 312);
  assert.equal(tuesday.lines[1].breakdown.rush_days, 6);
  assert.equal((await quote('2026-03-05')).lines[0].total, 312);
  assert.equal(rushDaysFor('2026-02-30', tables, new Date('2026-03-02T15:00:00Z'), 'DTF'), 0);
});
