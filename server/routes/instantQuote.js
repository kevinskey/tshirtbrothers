import { shopDate, shopRushDays } from '../lib/quoteCalendar.js';
import { priceRhinestoneSelection } from '../services/rhinestoneSelection.js';
import { DEFAULT_RHINESTONE_SETTINGS } from '../services/rhinestonePricing.js';
import { Router } from 'express';
import Stripe from 'stripe';
import pool from '../db.js';
import { sendInstantQuoteToCustomer, sendInstantQuoteToAdmin } from '../services/email.js';
import { recordActivity } from './events.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { cardFeeCents } from './invoices.js';
import { retailPrice, toCents2 } from '../lib/pricing.js';
import { loadPricing } from '../services/shopPricing.js';
import { priceDecorated } from '../lib/shopPricing.js';
import { requireShopOpen } from '../lib/shopStatus.js';
import { tierForWholesale, garmentFamilyFor } from '../lib/garmentTier.js';

const router = Router();
// This metadata survives only within the server process, never JSON.
const productCost = Symbol('catalog wholesale');
const shopMethods = new Set(['DTF', 'Screen Print', 'Vinyl', 'Embroidery', 'Sublimation']);
export const isShopMethod = method => shopMethods.has(method);

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY not configured');
  return new Stripe(key);
}

/* ---------------------------------------------------------------------------
 * computeQuote — pure pricing function. Exported for unit tests so the
 * formula can be exercised without an Express + Postgres stack.
 *
 *   inputs = {
 *     quantity:           1+ integer (optional if `sizes` provided — derived from sum)
 *     sizes:              [{ size: 'S'|'M'|'L'|'XL'|'2XL'|..., quantity: int }, ...]
 *                         When provided, per-size upcharges (from settings.size_upcharges)
 *                         apply to each shirt's garment cost. When absent, the whole
 *                         `quantity` is treated as base size (no upcharge).
 *     garmentName:        e.g. 'T-shirt'
 *     qualityTier:        'Standard' | 'Premium' | 'Ultra'
 *     methodName:         'Screen Print' | 'DTF' | 'DTG' | 'Embroidery'
 *     numLocations:       1+ integer (Front/Back = 2, Front+Back+Sleeve = 3)
 *     colorsPerLocation:  1-6, only meaningful for Screen Print (charges_per_color)
 *     rush:               boolean
 *   }
 *   tables = { garments[], printMethods[], quantityTiers[], settings, shopPricing }
 * ------------------------------------------------------------------------- */
export function computeQuote(inputs, tables) {
  const {
    garmentName,
    qualityTier,
    methodName,
    numLocations,
    colorsPerLocation = 1,
    rush = false,
    // When the customer picked a specific catalog product, `pickedProduct`
    // carries { ss_id, name, your_price } and overrides the tier lookup:
    // garment_cost in the formula is set to your_price / markup so the
    // garment portion of the customer-facing total equals "Your Price"
    // exactly (= wholesale × 2 or the admin override).
    pickedProduct = null,
  } = inputs;

  // Normalize quantity input. `sizes` is the canonical form; `quantity`
  // alone is a shortcut meaning "all one base-priced size".
  let sizes;
  if (Array.isArray(inputs.sizes) && inputs.sizes.length > 0) {
    sizes = inputs.sizes
      .map((s) => ({ size: String(s.size || '').trim(), quantity: Number(s.quantity) || 0 }))
      .filter((s) => s.quantity > 0);
    if (sizes.length === 0 || sizes.some((s) => !Number.isSafeInteger(s.quantity))) {
      throw new Error('quantity must be a positive integer');
    }
  } else if (Number.isInteger(inputs.quantity) && inputs.quantity > 0) {
    sizes = [{ size: '', quantity: inputs.quantity }];
  } else {
    throw new Error('quantity must be a positive integer');
  }
  const quantity = sizes.reduce((n, s) => n + s.quantity, 0);

  if (!Number.isSafeInteger(quantity)) throw new Error('quantity must be a positive integer');
  if (!Number.isSafeInteger(numLocations) || numLocations < 1) {
    throw new Error('numLocations must be a positive integer');
  }
  if (!Number.isInteger(colorsPerLocation) || colorsPerLocation < 1) {
    throw new Error('colorsPerLocation must be a positive integer');
  }

  // Lookup. If a specific product is picked, the tier lookup is skipped —
  // we synthesize a garment object whose base_cost = your_price / markup
  // (markup is reapplied below so the customer-facing garment portion of
  // the total equals "Your Price" exactly).
  const settingsForMarkup = tables.settings;
  if (!settingsForMarkup) throw new Error('Missing instant_quote_settings row');
  const markupForPicked = Number(settingsForMarkup.markup_multiplier);
  let garment;
  if (pickedProduct && pickedProduct.your_price != null) {
    const yp = Number(pickedProduct.your_price);
    if (!Number.isFinite(yp) || yp <= 0) {
      throw new Error('pickedProduct.your_price must be a positive number');
    }
    garment = { base_cost: yp / markupForPicked };
  } else {
    garment = tables.garments.find(
      (g) => g.name === garmentName && g.quality_tier === qualityTier && g.active !== false
    );
    if (!garment) throw new Error(`Unknown garment: ${garmentName} / ${qualityTier}`);
  }

  const method = tables.printMethods.find((m) => m.name === methodName && m.active !== false);
  // Vinyl and sublimation don't have entries in older installations.
  const menuOnly = tables.shopPricing && ['Vinyl', 'Sublimation'].includes(methodName);
  if (!method && !menuOnly) throw new Error(`Unknown print method: ${methodName}`);

  // Quantity-tier lookup pools across the whole order when the caller
  // passes discountQuantity (total pieces across all garment lines), so
  // 5 tees + 6 caps earn the 11+ discount together. Defaults to this
  // line's own quantity — single-item behavior is unchanged.
  const discountQuantity = Math.max(quantity, Number(inputs.discountQuantity) || 0);
  const tier = tables.quantityTiers.find(
    (t) => discountQuantity >= t.min_qty && (t.max_qty === null || t.max_qty === undefined || discountQuantity <= t.max_qty)
  );

  const settings = tables.settings;
  if (!settings) throw new Error('Missing instant_quote_settings row');

  // Coerce — Postgres returns NUMERIC as strings via node-postgres.
  // qty_breaks (JSONB [{min_qty, cost}]) let a garment or print method
  // price per-piece by POOLED order size — calibrated so the customer
  // total tracks ~$1 under Custom Ink at each volume. Highest matching
  // min_qty wins; scalar base cost is the fallback.
  const resolveBreak = (breaks, fallback) => {
    if (!Array.isArray(breaks) || breaks.length === 0) return fallback;
    let best = null;
    for (const b of breaks) {
      const mq = Number(b?.min_qty);
      const v = Number(b?.cost);
      if (!Number.isFinite(mq) || !Number.isFinite(v) || mq > discountQuantity) continue;
      if (!best || mq > best.mq) best = { mq, v };
    }
    return best ? best.v : fallback;
  };
  const garmentCost = resolveBreak(garment.qty_breaks, Number(garment.base_cost));
  // Per-size upcharge table. Two shapes are supported:
  //   legacy flat:   {"2XL": 2, "3XL": 4}                 — applies to every garment
  //   per-category:  {"default": {...}, "Hoodie": {...}}  — garment name wins,
  //                  'default' covers the rest. Fleece costs jump far more at
  //                  2XL+ than tees do, hence per-category.
  const rawUpcharges = (settings.size_upcharges && typeof settings.size_upcharges === 'object')
    ? settings.size_upcharges
    : {};
  const isNested = Object.values(rawUpcharges).some((v) => v && typeof v === 'object');
  const garmentUpcharges = isNested ? (rawUpcharges[garmentName] || {}) : rawUpcharges;
  const defaultUpcharges = isNested ? (rawUpcharges.default || {}) : {};
  // Per-size fallback: a category row only overrides the sizes it sets.
  const upchargeFor = (sz) => Number((garmentUpcharges[sz] ?? defaultUpcharges[sz]) || 0);

  // The new price book already includes its own quantity tiers, garment
  // allowance, minimums, setup and rush. Never apply the legacy multipliers
  // to these retail prices or pool unrelated decorations to earn discounts.
  const rushDays = Math.max(0, Number(inputs.rushDays) || (rush ? 1 : 0));
  if (tables.shopPricing && isShopMethod(methodName)) {
    // Shop rates are flat for today or tomorrow. Legacy DTG keeps its ladder.
    const standardDays = Number(settings.standard_turnaround);
    const shopRushDays = inputs.rushDays == null && rush ? Math.max(1, standardDays - 1)
      : rushDays >= standardDays - 1 ? rushDays : 0;
    // The stock sublimation tee is white/light 100% polyester. A customer-
    // selected catalog blank needs a fabric check before a price is binding.
    if (methodName === 'Sublimation' && (pickedProduct || garmentName !== 'T-shirt' ||
        !/^(white|natural|light blue|light pink|pale yellow|sand|ash|ice blue)$/i.test(String(inputs.color || '').trim()))) {
      throw Object.assign(new Error('Choose a light polyester T-shirt or request a fabric review.'), { code: 'MANUAL_QUOTE' });
    }
    const sizeUpchargeTotal = sizes.reduce((sum, s) => sum + upchargeFor(s.size) * s.quantity, 0);
    const price = priceDecorated({
      quantity, garmentName, qualityTier, methodName, numLocations, colorsPerLocation,
      rushDays: shopRushDays, standardDays,
      sizeUpchargeTotal, garmentCost: pickedProduct?.[productCost] ?? Number(garment.base_cost),
      blankRetail: pickedProduct?.your_price, stitches: inputs.stitches,
    }, tables.shopPricing);
    if (price) {
      const { total, setup, rushSurcharge, turnaroundDays } = price;
      return {
        total, quantity, per_shirt: toCents2(total / quantity), turnaround_days: turnaroundDays,
        breakdown: {
          num_locations: numLocations, colors_per_location: colorsPerLocation,
          base: toCents2(total - setup - rushSurcharge), setup, rush_surcharge: rushSurcharge,
          quantity_discount: 0, discount_pct: 0, rush_days: shopRushDays,
        },
      };
    }
  }
  if (!method) throw new Error(`Unknown print method: ${methodName}`);
  if (!tier) throw new Error(`No quantity tier matches quantity ${discountQuantity}`);
  const perPiecePrint = resolveBreak(method.qty_breaks, Number(method.base_per_piece_cost));
  const setupFee = Number(method.setup_fee_per_color);
  const chargesPerColor = method.charges_per_color === true;
  const discountPct = Number(tier.discount_pct);
  const rushPct = Number(settings.rush_surcharge_pct);
  const markup = Number(settings.markup_multiplier);

  // base = Σ over sizes of (garment_cost + upcharge_size + per_piece_print × num_locations) × qty_s
  // Same shape as the old formula when there's no upcharge, but accommodates
  // 2XL+ being more expensive per shirt.
  let base = 0;
  let sizeUpchargeTotal = 0;
  for (const s of sizes) {
    const up = upchargeFor(s.size);
    sizeUpchargeTotal += up * s.quantity;
    base += (garmentCost + up + perPiecePrint * numLocations) * s.quantity;
  }

  // setup = setup_fee_per_color × colors × num_locations    (screen print)
  // setup = setup_fee × num_locations                         (embroidery — per-design fee)
  // setup = 0                                                 (DTF, DTG)
  let setup = 0;
  if (setupFee > 0) {
    setup = chargesPerColor
      ? setupFee * colorsPerLocation * numLocations
      : setupFee * numLocations;
  }

  // quantity_discount = base × tier_discount_pct
  const quantityDiscount = base * discountPct;

  // Graduated rush: rushDays = how many days EARLIER than the standard
  // turnaround the customer needs it; each day adds rush_surcharge_pct
  // of base. Legacy callers sending only rush:true price as one day.
  // Same-day (rushDays >= standard turnaround, i.e. need-by is today)
  // charges the flat same_day_rush_pct premium instead of the ladder.
  const sameDayPct = Number(settings.same_day_rush_pct ?? 0.75);
  const isSameDay = rushDays >= Number(settings.standard_turnaround || 10);
  const rushSurcharge = isSameDay
    ? base * sameDayPct
    : rushDays > 0 ? base * rushPct * rushDays : 0;

  // total = (base - quantity_discount + setup + rush_surcharge) × markup
  const subtotal = base - quantityDiscount + setup + rushSurcharge;
  const total = subtotal * markup;
  const perShirt = total / quantity;

  const turnaroundDays = rush ? settings.rush_turnaround : settings.standard_turnaround;

  const r2 = (n) => Math.round(n * 100) / 100;

  return {
    per_shirt: r2(perShirt),
    total: r2(total),
    quantity,
    turnaround_days: turnaroundDays,
    breakdown: {
      garment_cost_per_piece: r2(garmentCost),
      print_cost_per_piece: r2(perPiecePrint),
      num_locations: numLocations,
      colors_per_location: colorsPerLocation,
      sizes: sizes.map((s) => ({ size: s.size, quantity: s.quantity, upcharge: r2(upchargeFor(s.size)) })),
      size_upcharge_total: r2(sizeUpchargeTotal),
      base: r2(base),
      setup: r2(setup),
      quantity_discount: r2(quantityDiscount),
      discount_pct: discountPct,
      discount_quantity: discountQuantity,
      rush_surcharge: r2(rushSurcharge),
      rush_days: rushDays,
      same_day: isSameDay,
      markup_multiplier: markup,
      subtotal: r2(subtotal),
    },
  };
}

/* ---------------------------------------------------------------------------
 * Pricing-table loader with a tiny in-memory cache. Live calculator hits this
 * on every keystroke; tables change rarely (admin edits) so a 60-second TTL
 * keeps Postgres quiet without making admin updates feel stale.
 * ------------------------------------------------------------------------- */
let _cache = null;
let _cacheAt = 0;
const CACHE_MS = 60_000;

export async function loadPricingTables(force = false) {
  // Only legacy rows are cached. Always read the latest shop revision.
  const shopPricing = await loadPricing();
  if (!force && _cache && Date.now() - _cacheAt < CACHE_MS) return { ..._cache, shopPricing };

  const [garments, printMethods, quantityTiers, settingsRows] = await Promise.all([
    pool.query('SELECT * FROM instant_quote_garments WHERE active = true ORDER BY sort_order'),
    pool.query('SELECT * FROM instant_quote_print_methods WHERE active = true ORDER BY sort_order'),
    pool.query('SELECT * FROM instant_quote_quantity_tiers ORDER BY sort_order'),
    pool.query('SELECT * FROM instant_quote_settings WHERE id = 1'),
  ]);

  _cache = {
    garments: garments.rows,
    printMethods: printMethods.rows,
    quantityTiers: quantityTiers.rows,
    settings: settingsRows.rows[0],
  };
  _cacheAt = Date.now();
  return { ..._cache, shopPricing };
}

export function invalidatePricingCache() {
  _cache = null;
  _cacheAt = 0;
}

/* ---------------------------------------------------------------------------
 * Resolve a picked product's "Your Price" from the catalog. Trusts the DB,
 * not the client — the client only sends ss_id, the server reads
 * custom_price ?? (base_price × 2). Returns null if the product isn't
 * found or has no usable price.
 * ------------------------------------------------------------------------- */
async function resolvePickedProductPrice(ss_id) {
  if (!ss_id) return null;
  const { rows } = await pool.query(
    `SELECT ss_id, name, base_price, custom_price FROM catalog_products WHERE ss_id = $1 LIMIT 1`,
    [String(ss_id)]
  );
  if (!rows.length) return null;
  const p = rows[0];
  const yourPrice = retailPrice(p);
  if (!(yourPrice > 0)) return null;
  return { ss_id: p.ss_id, name: p.name, your_price: yourPrice,
    [productCost]: Number(p.base_price) > 0 ? Number(p.base_price) : undefined };
}

// Never accept client-supplied product prices, including through the
// older pickedProduct shape. Resolve the exact same SKU on preview and save.
export async function canonicalInputs(body, resolve = resolvePickedProductPrice, standardDays = 7) {
  const { pickedProduct, ...inputs } = body;
  // Recalculation in the quote editor can select a service level without
  // resubmitting the original calendar date (which may already have passed).
  if (['standard', 'rush', 'hot_rush'].includes(inputs.speed)) {
    inputs.rushDays = inputs.speed === 'standard' ? 0
      : inputs.speed === 'hot_rush' ? Number(standardDays) : Math.max(1, Number(standardDays) - 1);
    inputs.rush = inputs.rushDays > 0;
  }
  if (inputs.dateNeeded) {
    const date = String(inputs.dateNeeded);
    const today = shopDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || date < today) {
      throw new Error('Date needed must be today or later.');
    }
    const daysOut = (Date.parse(date) - Date.parse(today)) / 86_400_000;
    inputs.rushDays = isShopMethod(inputs.methodName)
      ? shopRushDays(today, date, Number(standardDays))
      : Math.max(0, Number(standardDays) - daysOut);
    inputs.rush = inputs.rushDays > 0;
  }
  const id = inputs.productSsId || pickedProduct?.ss_id || inputs.catalog_product?.ss_id;
  if (id) {
    inputs.productSsId = String(id);
    inputs.pickedProduct = await resolve(inputs.productSsId);
    if (!inputs.pickedProduct) {
      throw Object.assign(new Error('We need to check this garment’s price. Send it for review.'), { code: 'MANUAL_QUOTE' });
    }
  }
  if (inputs.locations && typeof inputs.locations === 'object') {
    inputs.numLocations = ['front', 'back', 'sleeve'].filter((k) => inputs.locations[k]).length;
  }
  return inputs;
}

// Legacy computation uses wholesale inputs. Expose only final customer
// amounts on public responses and in the saved, customer-visible snapshot.
export function publicQuote(result) {
  const { total, quantity, per_shirt, turnaround_days, breakdown: b } = result;
  const factor = b.markup_multiplier ?? 1;
  const setup = toCents2(b.setup * factor);
  const rush_surcharge = toCents2(b.rush_surcharge * factor);
  const quantity_discount = toCents2(b.quantity_discount * factor);
  return {
    total, quantity, per_shirt, turnaround_days,
    breakdown: {
      num_locations: b.num_locations, colors_per_location: b.colors_per_location,
      base: toCents2(total - setup - rush_surcharge + quantity_discount),
      setup, rush_surcharge, quantity_discount, discount_pct: b.discount_pct,
    },
  };
}

/* ---------------------------------------------------------------------------
 * POST /api/quote/calculate
 * ------------------------------------------------------------------------- */
router.post('/calculate', async (req, res, next) => {
  try {
    const tables = await loadPricingTables();
    const inputs = await canonicalInputs(req.body || {}, undefined, tables.settings.standard_turnaround);
    const result = publicQuote(computeQuote(inputs, tables));
    if (inputs.pickedProduct) result.picked_product = inputs.pickedProduct;
    res.json(result);
  } catch (err) {
    if (err.code === 'MANUAL_QUOTE') {
      return res.status(422).json({ code: err.code, error: err.message });
    }
    if (err.message.startsWith('Unknown') || err.message.startsWith('No quantity') || err.message.includes('must be') || err.message.startsWith('Date needed')) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

// Studio mockups arrive as URLs the browser already uploaded through
// POST /api/quotes/upload-design. Only accept links into our own bucket so
// the public save endpoint can't graffiti arbitrary images onto a quote.
function ownBucketUrl(u) {
  return typeof u === 'string' && /^https:\/\/[a-z0-9.-]*digitaloceanspaces\.com\//i.test(u) ? u : null;
}

/* ---------------------------------------------------------------------------
 * POST /api/quote/save — persist a calculated quote, email customer + admin.
 *
 * Accepts an `items` array (each entry is one line item: inputs + uploaded
 * designs). Recomputes every item server-side so the saved price matches
 * what the customer was shown and the client can't tamper. Header row goes
 * into `quotes`; one row per item goes into `quote_items` so the admin
 * editor sees them all.
 * ------------------------------------------------------------------------- */
router.post('/save', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const {
      items, customer_name, customer_email, customer_phone, notes,
      mockup_image_url, mockup_image_url_back,
    } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items array is required' });
    }
    if (!customer_email || !/.+@.+\..+/.test(customer_email)) {
      return res.status(400).json({ error: 'customer_email is required' });
    }
    const cleanName = typeof customer_name === 'string' ? customer_name.trim() : '';
    if (!cleanName) {
      return res.status(400).json({ error: 'customer_name is required' });
    }
    // Phone is required alongside email — the shop needs a second way to
    // reach the customer. Digits only for the length check so formatting
    // like (555) 000-0000 passes; store what the customer actually typed.
    const cleanPhone = typeof customer_phone === 'string' ? customer_phone.trim() : '';
    const phoneDigits = cleanPhone.replace(/\D/g, '');
    if (phoneDigits.length < 10 || phoneDigits.length > 15) {
      return res.status(400).json({ error: 'customer_phone is required' });
    }

    const tables = await loadPricingTables();

    const pressOnly = tables.shopPricing.rules.pressOnly;
    // Pool quantities across all priced garment lines so the quantity-tier
    // discount reflects the whole order (5 tees + 6 caps ⇒ the 11+ tier).
    const pooledQty = items.reduce((sum, item) => {
      if (!item || ['custom', 'rhinestone'].includes(item.kind) || !item.inputs) return sum;
      if (Array.isArray(item.inputs.sizes)) {
        return sum + item.inputs.sizes.reduce((s, sz) => s + (Number(sz?.quantity) || 0), 0);
      }
      return sum + (Number(item.inputs.quantity) || 0);
    }, 0);

    // Compute each item server-side. Server is the source of truth for
    // catalog product price (custom_price ?? base_price × 2). Custom items
    // skip pricing — the admin sets the price manually after review.
    const itemRows = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') {
        return res.status(400).json({ error: `items[${i}] is required` });
      }
      if (item.kind === 'rhinestone') {
        let settings = DEFAULT_RHINESTONE_SETTINGS;
        try {
          const result = await pool.query('SELECT * FROM rhinestone_pricing_settings WHERE id = 1');
          settings = result.rows[0] || settings;
        } catch (err) {
          if (err.code !== '42P01') throw err;
        }
        let priced;
        try { priced = priceRhinestoneSelection(item.selection, settings); }
        catch (err) { return res.status(400).json({ error: err.message }); }
        itemRows.push({ index: i, kind: 'rhinestone', ...priced,
          pickedProductMeta: null, design_url: null, extra_design_urls: [] });
        continue;
      }
      if (item.kind === 'custom') {
        if (!item.custom || typeof item.custom !== 'object') {
          return res.status(400).json({ error: `items[${i}].custom is required for custom items` });
        }
        const description = typeof item.custom.description === 'string'
          ? item.custom.description.trim()
          : '';
        const quantity = Math.max(1, parseInt(item.custom.quantity, 10) || 0);
        if (!description) {
          return res.status(400).json({ error: `items[${i}]: description is required for custom items` });
        }
        if (!quantity) {
          return res.status(400).json({ error: `items[${i}]: quantity must be at least 1` });
        }
        // 'press-only' is the one custom service with a known labor rate:
        // the SERVER prices it (never trust a client-sent price). Any
        // transfer PRINTING on top is still priced manually after review.
        const isPressOnly = item.custom.service === 'press-only';
        itemRows.push({
          index: i,
          kind: 'custom',
          inputs: null,
          pickedProductMeta: null,
          calc: isPressOnly
            ? { quantity, per_shirt: pressOnly, total: toCents2(quantity * pressOnly), turnaround_days: 0 }
            : { quantity, per_shirt: 0, total: 0, turnaround_days: 0 },
          custom: {
            description,
            quantity,
            notes: item.custom.notes || null,
            service: isPressOnly ? 'press-only' : null,
          },
          design_url: item.design_url || null,
          extra_design_urls: Array.isArray(item.extra_design_urls) ? item.extra_design_urls : [],
        });
        continue;
      }
      if (!item.inputs || typeof item.inputs !== 'object') {
        return res.status(400).json({ error: `items[${i}].inputs is required` });
      }
      try {
        const inputs = await canonicalInputs({ ...item.inputs, discountQuantity: pooledQty }, undefined, tables.settings.standard_turnaround);
        const calc = publicQuote(computeQuote(inputs, tables));
        itemRows.push({
          index: i, kind: 'catalog', inputs, calc, pickedProductMeta: inputs.pickedProduct || null,
          design_url: item.design_url || null,
          extra_design_urls: Array.isArray(item.extra_design_urls) ? item.extra_design_urls : [],
        });
      } catch (err) {
        if (err.code !== 'MANUAL_QUOTE') {
          return res.status(400).json({ error: `items[${i}]: ${err.message}` });
        }
        // A valid request outside the price book can still reach the shop.
        // It carries no payable amount, and no placeholder price of zero.
        const inp = item.inputs;
        const quantity = inp.sizes?.length
          ? inp.sizes.reduce((s, row) => s + Number(row.quantity), 0) : Number(inp.quantity);
        if (!Number.isSafeInteger(quantity) || quantity < 1) {
          return res.status(400).json({ error: 'quantity must be a positive integer' });
        }
        const description = [inp.qualityTier, inp.garmentName, inp.methodName, inp.color].filter(Boolean).join(' ');
        const notes = [err.message, inp.productSsId && `SKU ${inp.productSsId}`,
          `${inp.numLocations} location(s)`, inp.methodName === 'Screen Print' && `${inp.colorsPerLocation} inks`,
          inp.stitches && `${inp.stitches} stitches`, inp.sizes?.map(s => `${s.size} × ${s.quantity}`).join(', '),
        ].filter(Boolean).join(' · ');
        itemRows.push({
          index: i, kind: 'custom', inputs: null, pickedProductMeta: null, custom: { quantity, description, notes },
          calc: { quantity, per_shirt: 0, total: 0, turnaround_days: 0 },
          design_url: item.design_url || null,
          extra_design_urls: Array.isArray(item.extra_design_urls) ? item.extra_design_urls : [],
        });
      }
    }

    const grandTotal = toCents2(itemRows.reduce((s, r) => s + r.calc.total, 0));
    const needsReview = itemRows.some((item) => item.kind === 'custom' && item.custom.service !== 'press-only');
    if (req.body.expected_total != null &&
        (needsReview || toCents2(req.body.expected_total) !== grandTotal)) {
      return res.status(409).json({ error: 'Pricing has changed. Refresh your quote before paying a deposit.' });
    }
    const grandQuantity = itemRows.reduce((s, r) => s + r.calc.quantity, 0);
    const perShirtAvg = grandQuantity > 0
      ? Math.round((grandTotal / grandQuantity) * 100) / 100
      : 0;

    // Header product_name on the legacy quotes row. Single-item keeps the
    // pre-refactor format so admin renderers that read it unchanged still
    // display something natural.
    let headerProductName;
    if (itemRows.length === 1) {
      const row = itemRows[0];
      if (row.kind === 'custom') {
        headerProductName = `Custom: ${row.custom.description.slice(0, 80)}`;
      } else {
        const inp = row.inputs;
        const picked = row.pickedProductMeta;
        headerProductName = picked
          ? `${picked.name} — ${inp.methodName}`
          : `${inp.qualityTier} ${inp.garmentName} — ${inp.methodName}`;
      }
    } else {
      headerProductName = `Multi-product quote (${itemRows.length} items)`;
    }

    // First item's design_url + extras populate the legacy header columns
    // so admin renderers that haven't been multi-item-ified still show
    // something useful. The full per-item designs live in quote_items.
    const firstItem = itemRows[0];

    // inputs_json stores the full multi-item payload so the email builder
    // and admin can rebuild a human-readable summary later.
    const inputsJson = {
      items: itemRows.map((r) => ({
        kind: r.kind,
        inputs: r.inputs,
        custom: r.custom || null,
        calc: r.calc,
        picked_product: r.pickedProductMeta || null,
        design_url: r.design_url,
        extra_design_urls: r.extra_design_urls,
      })),
      needs_review: needsReview,
      grand_total: grandTotal,
      grand_quantity: grandQuantity,
      // 'es' when saved from /es/cotizacion — downstream customer emails
      // (deposit receipt, status updates, follow-ups) read this via
      // quoteLang() and switch to Spanish.
      lang: req.body.lang === 'es' ? 'es' : 'en',
    };

    await client.query('BEGIN');

    const headerRes = await client.query(
      `INSERT INTO quotes
        (customer_name, customer_email, customer_phone, product_name, quantity,
         design_type, inputs_json, calculated_price,
         design_url, extra_design_urls,
         mockup_image_url, mockup_image_url_back,
         estimated_price, notes, status)
       VALUES ($1, $2, $3, $4, $5, 'instant-quote', $6::jsonb, $7, $8, $9::jsonb, $10, $11, $12, $13, 'pending')
       RETURNING id, customer_name, customer_email, created_at`,
      [
        cleanName,
        customer_email,
        cleanPhone,
        headerProductName,
        grandQuantity,
        JSON.stringify(inputsJson),
        grandTotal,
        firstItem.design_url || null,
        JSON.stringify(firstItem.extra_design_urls),
        ownBucketUrl(mockup_image_url),
        ownBucketUrl(mockup_image_url_back),
        grandTotal,
        notes || null,
      ],
    );
    const quote = headerRes.rows[0];
    recordActivity({
      event: 'quote_submitted',
      email: quote.customer_email,
      data: { quote_id: quote.id, total: grandTotal, quantity: grandQuantity },
    });

    for (const r of itemRows) {
      if (r.kind === 'custom') {
        // Custom items have no catalog product, no sizes, no print areas.
        // The description becomes the product name. Press-only items carry
        // their auto-priced $/each; other custom items leave unit/line
        // prices NULL so the admin editor prompts them to price manually.
        const isPress = r.custom.service === 'press-only';
        const customNotes = isPress
          ? `DTF pressing — auto-priced $${pressOnly.toFixed(2)}/each. Transfer printing (if any) priced after art review.${r.custom.notes ? ` Notes: ${r.custom.notes}` : ''}`
          : (r.custom.notes
            ? `Custom item. Notes: ${r.custom.notes}`
            : 'Custom item — priced after review.');
        await client.query(
          `INSERT INTO quote_items
            (quote_id, position, product_id, product_name, color, sizes, quantity,
             print_areas, design_url, unit_price, line_total, notes)
           VALUES ($1, $2, NULL, $3, NULL, '[]'::jsonb, $4, '[]'::jsonb, $5, $6, $7, $8)`,
          [
            quote.id,
            r.index,
            r.custom.description,
            r.custom.quantity,
            r.design_url || null,
            isPress ? r.calc.per_shirt : null,
            isPress ? r.calc.total : null,
            customNotes,
          ],
        );
        continue;
      }
      const inp = r.inputs;
      let productId = null;
      if (inp.productSsId) {
        const { rows } = await client.query(
          'SELECT id FROM products WHERE ss_id = $1 LIMIT 1',
          [String(inp.productSsId)],
        );
        productId = rows[0]?.id || null;
      }
      const itemProductName = r.pickedProductMeta
        ? r.pickedProductMeta.name
        : `${inp.qualityTier} ${inp.garmentName}`;
      const printAreas = [];
      if (inp.locations?.front) printAreas.push('front');
      if (inp.locations?.back) printAreas.push('back');
      if (inp.locations?.sleeve) printAreas.push('sleeve');

      await client.query(
        `INSERT INTO quote_items
          (quote_id, position, product_id, product_name, color, sizes, quantity,
           print_areas, design_url, unit_price, line_total, notes)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)`,
        [
          quote.id,
          r.index,
          productId,
          itemProductName,
          inp.color || null,
          JSON.stringify(Array.isArray(inp.sizes) ? inp.sizes : []),
          r.calc.quantity,
          JSON.stringify(printAreas),
          r.design_url || null,
          r.calc.per_shirt,
          r.calc.total,
          r.kind === 'rhinestone'
            ? `Rhinestone estimate: ${inp.designSize}; ${inp.stoneCount} stones per placement; ${inp.numLocations} placement(s); ${inp.rush ? 'rush' : 'standard'}. Final stone count confirmed after artwork review.`
            : inp.methodName === 'Embroidery'
              ? `Embroidery estimate · ${inp.stitches ?? tables.shopPricing.rules.includedStitches} stitches per logo · ${inp.numLocations} location(s). Verify art before production.`
              : inp.methodName === 'Sublimation' ? 'Light 100% polyester tee. Confirm fabric before production.' : null,
        ],
      );
    }

    await client.query('COMMIT');

    // Fire emails — non-blocking from the customer's perspective; if either
    // fails we log but still return success since the row is persisted.
    Promise.allSettled([
      sendInstantQuoteToCustomer({ quote, items: itemRows, grandTotal, grandQuantity, lang: inputsJson.lang }),
      sendInstantQuoteToAdmin({ quote, items: itemRows, grandTotal, grandQuantity }),
    ]).then((results) => {
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          console.error(`[instant-quote save] email ${i === 0 ? 'customer' : 'admin'} failed:`, r.reason?.message || r.reason);
        }
      });
    });

    res.json({ id: quote.id, total: grandTotal, per_shirt: perShirtAvg, items: itemRows.length });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

/* ---------------------------------------------------------------------------
 * POST /api/quote/lock-in — create a Stripe Checkout Session for 50% deposit.
 *
 * The existing /webhook handler in routes/payments.js already processes
 * checkout.session.completed events with metadata.quoteId — it sets
 * status='accepted', records deposit_amount, and fires the customer
 * acceptance email. We reuse that pipeline by setting the same metadata
 * shape, so this endpoint only needs to create the session.
 *
 * Caller passes a saved quote_id (the id returned by /api/quote/save). We
 * look up calculated_price, halve it for the deposit, and return a Stripe
 * URL. The customer redirects to Stripe; the webhook does the rest.
 * ------------------------------------------------------------------------- */
router.post('/lock-in', requireShopOpen({ extra: 'Your quote is saved and we\u2019ll follow up when we reopen.' }), async (req, res, next) => {
  try {
    const { quote_id } = req.body;
    if (!quote_id) return res.status(400).json({ error: 'quote_id is required' });

    const { rows } = await pool.query(
      `SELECT id, customer_email, customer_name, product_name, calculated_price, design_type, inputs_json
         FROM quotes WHERE id = $1`,
      [quote_id]
    );
    const quote = rows[0];
    if (!quote) return res.status(404).json({ error: 'Quote not found' });
    if (quote.design_type !== 'instant-quote') {
      return res.status(400).json({ error: 'This endpoint only locks in instant-quote calculator orders' });
    }
    if (quote.inputs_json?.needs_review) {
      return res.status(409).json({ error: 'The shop needs to confirm pricing before a deposit.' });
    }
    const total = Number(quote.calculated_price);
    if (!Number.isFinite(total) || total <= 0) {
      return res.status(400).json({ error: 'Quote has no calculated_price' });
    }

    const depositCents = Math.round(total * 100 * 0.5);
    const stripe = getStripe();
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    // Show them their own artwork on the payment page. Stripe renders
    // product_data.images beside the amount, and a customer looking at the
    // shirt they designed is markedly less likely to abandon than one looking
    // at a bare dollar figure from a business name they half-recognise. The
    // mockup wins over the raw upload when it exists — it is what they are
    // actually buying. Must be a publicly reachable URL; Stripe fetches it.
    const checkoutImage = quote.mockup_image_url || quote.design_url || null;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_email: quote.customer_email || undefined,
      submit_type: 'pay',
      line_items: [{
        price_data: {
          currency: 'usd',
          unit_amount: depositCents,
          product_data: {
            name: '50% Deposit — ' + (quote.product_name || 'Instant Quote'),
            description: `Quote #${quote.id} · Total $${total.toFixed(2)} · Balance ($${(total / 2).toFixed(2)}) due before pickup/ship`,
            ...(checkoutImage ? { images: [checkoutImage] } : {}),
          },
        },
        quantity: 1,
      }, {
        price_data: {
          currency: 'usd',
          unit_amount: cardFeeCents(depositCents / 100),
          product_data: {
            name: 'Card processing fee (3%)',
            description: 'Applies to online card payments only — waived for cash or check.',
          },
        },
        quantity: 1,
      }],
      custom_text: {
        submit: {
          message: 'This is the 50% deposit. We\u2019ll send a mockup for your approval before anything goes on the press, and the balance is due when your order is ready. — TShirt Brothers',
        },
      },
      payment_intent_data: {
        description: `TShirt Brothers — 50% deposit, Quote #${quote.id}`,
      },
      // metadata.quoteId triggers the existing webhook handler in
      // routes/payments.js: it marks the quote 'accepted', sets
      // deposit_amount, and emails the customer.
      metadata: {
        quoteId: String(quote.id),
        type: 'deposit',
        payment_type: 'instant-quote-deposit',
        card_fee_cents: String(cardFeeCents(depositCents / 100)),
      },
      success_url: `${domain}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${domain}/instant-quote?quote=${quote.id}&cancelled=1`,
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (err) { next(err); }
});

/* ---------------------------------------------------------------------------
 * GET /api/quote/product-tier?ss_id=<catalog ss_id>&garment=<family>
 *
 * Quality tier for a specific catalog blank, decided by its WHOLESALE
 * price against the tier anchors in instant_quote_garments (see
 * lib/garmentTier.js). The Easy Quote wizard calls this for Design
 * Studio arrivals so the garment the customer designed on sets the
 * tier, instead of asking "What quality level?" again.
 *
 * `garment` is the pricing family the caller will price with
 * ('T-shirt', 'Hoodie', ...) so the boundaries come from the same rows
 * the price does; omitted, it is inferred from the catalog name/category.
 *
 * Returns the tier only. Cost anchors and wholesale prices stay private.
 * quality_tier is null when the blank has no wholesale price on file,
 * and the caller falls back to asking the customer.
 * ------------------------------------------------------------------------- */
router.get('/product-tier', async (req, res, next) => {
  try {
    const ssId = String(req.query.ss_id || '').trim();
    if (!ssId) return res.status(400).json({ error: 'ss_id is required' });

    // Same lookup order as /api/products/by-ssid: catalog_products carries
    // both S&S and SanMar rows; legacy `products` is the fallback.
    const cat = await pool.query(
      'SELECT ss_id, name, brand, category, base_price FROM catalog_products WHERE ss_id = $1 LIMIT 1',
      [ssId],
    );
    let row = cat.rows[0] || null;
    if (!row) {
      const legacy = await pool.query(
        'SELECT ss_id, name, brand, category, base_price FROM products WHERE ss_id = $1 LIMIT 1',
        [ssId],
      );
      row = legacy.rows[0] || null;
    }
    if (!row) return res.status(404).json({ error: 'Unknown product' });

    const t = await loadPricingTables();
    const requested = String(req.query.garment || '').trim();
    const family = t.garments.some((g) => g.name === requested)
      ? requested
      : garmentFamilyFor(row.name, row.category);
    const anchors = t.garments
      .filter((g) => g.name === family)
      .map((g) => ({ quality_tier: g.quality_tier, base_cost: Number(g.base_cost), active: g.active }));
    const wholesale = row.base_price == null ? null : Number(row.base_price);
    const result = tierForWholesale(wholesale, anchors);

    res.json({
      ss_id: row.ss_id,
      name: row.name,
      brand: row.brand,
      garment: family,
      quality_tier: result?.quality_tier ?? null,
    });
  } catch (err) { next(err); }
});

/* GET the pricing tables (read-only) so the frontend can render the dropdowns. */
router.get('/options', async (_req, res, next) => {
  try {
    const t = await loadPricingTables();
    res.json({
      garments: t.garments.map((g) => ({
        id: g.id, name: g.name, quality_tier: g.quality_tier,
        image_url: g.image_url,
        // Lets the catalogue's guided picker resolve each garment × tier
        // to its recommended blank via /api/products/by-ssid/:ssId.
        default_ss_id: g.default_ss_id ?? null,
      })),
      print_methods: [
        ...t.printMethods,
        ...['Vinyl', 'Sublimation']
          .filter((name) => !t.printMethods.some((m) => m.name === name))
          .map((name) => ({ id: name, name, charges_per_color: false })),
      ].map((m) => ({
        id: m.id, name: m.name, charges_per_color: m.charges_per_color,
      })),
      quantity_tiers: t.quantityTiers.map((q) => ({
        id: q.id, min_qty: q.min_qty, max_qty: q.max_qty, discount_pct: Number(q.discount_pct),
      })),
      settings: {
        press_only: t.shopPricing.rules.pressOnly,
        included_stitches: t.shopPricing.rules.includedStitches,
        rush_surcharge_pct: t.shopPricing.rules.nextDay / 100,
        same_day_rush_pct: t.shopPricing.rules.sameDay / 100,
        standard_turnaround: t.settings.standard_turnaround,
        rush_turnaround: t.settings.rush_turnaround,
      },
    });
  } catch (err) { next(err); }
});

export default router;

/* ===========================================================================
 *  Admin sub-router — mounted at /api/admin/instant-quote-pricing
 *  Protected by the standard authenticate + adminOnly middleware. All four
 *  pricing tables are read & write through here so the shop owner can adjust
 *  prices without a developer call.
 * ========================================================================= */

export const adminRouter = Router();
adminRouter.use(authenticate, adminOnly);

adminRouter.get('/', async (_req, res, next) => {
  try {
    const tables = await loadPricingTables(true /* force fresh */);
    res.json({
      garments: tables.garments,
      print_methods: tables.printMethods,
      quantity_tiers: tables.quantityTiers,
      settings: tables.settings,
    });
  } catch (err) { next(err); }
});

/*
 * PATCH body shape:
 *   {
 *     garments?:        Array of { id?, name, quality_tier, base_cost, image_url, active, sort_order }
 *                       — rows with no id are inserted; rows with id are updated; ids missing
 *                       from the array are deleted (for that table) when `replace_garments: true`.
 *     print_methods?:   same shape (won't delete unless replace_print_methods)
 *     quantity_tiers?:  same shape (won't delete unless replace_quantity_tiers)
 *     settings?:        partial object, merges into singleton row.
 *   }
 *
 * Operations are wrapped in a single Postgres transaction so a partial-failure
 * leaves the tables consistent. After a successful commit the in-memory
 * pricing cache is invalidated so /api/quote/calculate sees changes within
 * one request.
 */
adminRouter.patch('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { garments, print_methods, quantity_tiers, settings, replace_garments, replace_print_methods, replace_quantity_tiers } = req.body;

    if (Array.isArray(garments)) {
      const keepIds = [];
      for (const g of garments) {
        if (typeof g.name !== 'string' || typeof g.quality_tier !== 'string' || g.base_cost == null) {
          throw new Error(`garment row missing required fields: ${JSON.stringify(g)}`);
        }
        if (g.id) {
          await client.query(
            `UPDATE instant_quote_garments
                SET name=$1, quality_tier=$2, base_cost=$3, image_url=$4, active=$5, sort_order=$6, default_ss_id=$7
              WHERE id=$8`,
            [g.name, g.quality_tier, g.base_cost, g.image_url || null, g.active !== false, g.sort_order || 0, g.default_ss_id || null, g.id]
          );
          keepIds.push(g.id);
        } else {
          const r = await client.query(
            `INSERT INTO instant_quote_garments (name, quality_tier, base_cost, image_url, active, sort_order, default_ss_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (name, quality_tier) DO UPDATE
               SET base_cost=EXCLUDED.base_cost, image_url=EXCLUDED.image_url,
                   active=EXCLUDED.active, sort_order=EXCLUDED.sort_order,
                   default_ss_id=EXCLUDED.default_ss_id
             RETURNING id`,
            [g.name, g.quality_tier, g.base_cost, g.image_url || null, g.active !== false, g.sort_order || 0, g.default_ss_id || null]
          );
          keepIds.push(r.rows[0].id);
        }
      }
      if (replace_garments) {
        const ph = keepIds.length ? keepIds.map((_, i) => '$' + (i + 1)).join(',') : 'NULL';
        await client.query(`DELETE FROM instant_quote_garments WHERE id NOT IN (${ph})`, keepIds);
      }
    }

    if (Array.isArray(print_methods)) {
      const keepIds = [];
      for (const m of print_methods) {
        if (typeof m.name !== 'string' || m.base_per_piece_cost == null) {
          throw new Error(`print_method row missing required fields: ${JSON.stringify(m)}`);
        }
        if (m.id) {
          await client.query(
            `UPDATE instant_quote_print_methods
                SET name=$1, setup_fee_per_color=$2, base_per_piece_cost=$3, charges_per_color=$4, active=$5, sort_order=$6
              WHERE id=$7`,
            [m.name, m.setup_fee_per_color || 0, m.base_per_piece_cost, !!m.charges_per_color, m.active !== false, m.sort_order || 0, m.id]
          );
          keepIds.push(m.id);
        } else {
          const r = await client.query(
            `INSERT INTO instant_quote_print_methods (name, setup_fee_per_color, base_per_piece_cost, charges_per_color, active, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (name) DO UPDATE
               SET setup_fee_per_color=EXCLUDED.setup_fee_per_color,
                   base_per_piece_cost=EXCLUDED.base_per_piece_cost,
                   charges_per_color=EXCLUDED.charges_per_color,
                   active=EXCLUDED.active, sort_order=EXCLUDED.sort_order
             RETURNING id`,
            [m.name, m.setup_fee_per_color || 0, m.base_per_piece_cost, !!m.charges_per_color, m.active !== false, m.sort_order || 0]
          );
          keepIds.push(r.rows[0].id);
        }
      }
      if (replace_print_methods) {
        const ph = keepIds.length ? keepIds.map((_, i) => '$' + (i + 1)).join(',') : 'NULL';
        await client.query(`DELETE FROM instant_quote_print_methods WHERE id NOT IN (${ph})`, keepIds);
      }
    }

    if (Array.isArray(quantity_tiers)) {
      const keepIds = [];
      for (const q of quantity_tiers) {
        if (q.min_qty == null || q.discount_pct == null) {
          throw new Error(`quantity_tier row missing required fields: ${JSON.stringify(q)}`);
        }
        if (q.id) {
          await client.query(
            `UPDATE instant_quote_quantity_tiers
                SET min_qty=$1, max_qty=$2, discount_pct=$3, sort_order=$4
              WHERE id=$5`,
            [q.min_qty, q.max_qty == null ? null : q.max_qty, q.discount_pct, q.sort_order || 0, q.id]
          );
          keepIds.push(q.id);
        } else {
          const r = await client.query(
            `INSERT INTO instant_quote_quantity_tiers (min_qty, max_qty, discount_pct, sort_order)
             VALUES ($1,$2,$3,$4) RETURNING id`,
            [q.min_qty, q.max_qty == null ? null : q.max_qty, q.discount_pct, q.sort_order || 0]
          );
          keepIds.push(r.rows[0].id);
        }
      }
      if (replace_quantity_tiers) {
        const ph = keepIds.length ? keepIds.map((_, i) => '$' + (i + 1)).join(',') : 'NULL';
        await client.query(`DELETE FROM instant_quote_quantity_tiers WHERE id NOT IN (${ph})`, keepIds);
      }
    }

    if (settings && typeof settings === 'object') {
      const allowed = ['markup_multiplier', 'rush_surcharge_pct', 'rush_threshold_days', 'standard_turnaround', 'rush_turnaround', 'size_upcharges'];
      const updates = [];
      const vals = [];
      for (const k of allowed) {
        if (settings[k] !== undefined) {
          if (k === 'size_upcharges') {
            // JSONB column — serialize and cast so the driver doesn't
            // stringify the object as "[object Object]".
            vals.push(JSON.stringify(settings[k] || {}));
            updates.push(`${k}=$${vals.length}::jsonb`);
          } else {
            vals.push(settings[k]);
            updates.push(`${k}=$${vals.length}`);
          }
        }
      }
      if (updates.length) {
        updates.push(`updated_at=NOW()`);
        await client.query(`UPDATE instant_quote_settings SET ${updates.join(',')} WHERE id=1`, vals);
      }
    }

    await client.query('COMMIT');
    invalidatePricingCache();
    const fresh = await loadPricingTables(true);
    res.json({
      ok: true,
      garments: fresh.garments,
      print_methods: fresh.printMethods,
      quantity_tiers: fresh.quantityTiers,
      settings: fresh.settings,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.message?.includes('missing required fields')) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  } finally {
    client.release();
  }
});
