// The 2027 Thank You Gift keychain as a store product.
//
// Public (/api/keychain-store):
//   GET  /qr?text=   — QR preview for the designer
//   GET  /me         — signed-in customer: is their free keychain available?
//   POST /checkout   — place an order. A free keychain picked up in Fairburn
//                      costs nothing and is confirmed here; anything else goes
//                      through Stripe Checkout (captured in payments.js's
//                      webhook via metadata.keychain_order_id).
// Admin (/api/admin/keychain-orders):
//   GET   /          — orders that were paid for (or claimed free), newest first
//   PATCH /:id       — status: paid | done | cancelled
//
// Printing is not automatic: the order shows on /admin/keychain-printer, where
// an admin loads the design and prints it with someone at the printer.

import { Router } from 'express';
import Stripe from 'stripe';
import jwt from 'jsonwebtoken';
import pool from '../db.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { requireShopOpen } from '../lib/shopStatus.js';
import { parcelOunces, shippingChoicesForOunces } from '../lib/shippingRates.js';
import { keychainQr, keychainName, keychainColors, KEYCHAIN_STYLES } from '../lib/keychainQr.js';
import {
  keychainPricing, keychainVersion, keychainWeightOz, keychainEligibility, keychainCouponMode, couponText, KEYCHAIN_PRICES,
} from '../lib/keychainStore.js';

const router = Router();
const STYLE_LABEL = { '2027': '2027 tag', 'sold-key': 'Key design', 'africa-ticket': 'African ticket' };

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('Stripe not configured');
  return new Stripe(key);
}

// Signed in or not — buying extra keychains needs no account, the free one does.
function whoIs(req) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try { return jwt.verify(header.split(' ')[1], process.env.JWT_SECRET); } catch { return null; }
}

router.get('/qr', (req, res) => {
  try { res.json(keychainQr(req.query.text)); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

router.get('/me', authenticate, async (req, res, next) => {
  try {
    res.json({ email: req.user.email, ...(await keychainEligibility(pool, req.user.email)), prices: KEYCHAIN_PRICES });
  } catch (err) { next(err); }
});

// Check a coupon code before checkout. Signed-in only, so one use per customer can be enforced.
router.post('/coupon', authenticate, async (req, res, next) => {
  try {
    const mode = await keychainCouponMode(pool, { code: req.body?.code, email: req.user.email, isAdmin: req.user.role === 'admin' });
    res.json({ mode });
  } catch (err) {
    if (/code/.test(err.message)) return res.status(400).json({ error: err.message });
    next(err);
  }
});

// Body: { version, style, name, qrText, colors, qty, delivery: 'pickup'|'ship', email?, code? }
router.post('/checkout', requireShopOpen(), async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const user = whoIs(req);
    if (!KEYCHAIN_STYLES.includes(body.style)) return res.status(400).json({ error: 'Pick a design.' });
    const style = body.style;
    const version = keychainVersion(body.version, style);
    if (!version) return res.status(400).json({ error: 'The AirTag version is only made as the 2027 tag.' });
    let name, qr, colors;
    try {
      name = keychainName(body.name);
      qr = keychainQr(body.qrText);
      colors = keychainColors(body.colors);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const delivery = body.delivery === 'ship' ? 'ship' : body.delivery === 'pickup' ? 'pickup' : null;
    if (!delivery) return res.status(400).json({ error: 'Choose pickup or shipping.' });

    const email = String(user?.email || body.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Enter your email address.' });

    // The free one needs a signed-in account, so nobody can claim it with someone else's email.
    const elig = user ? await keychainEligibility(pool, email) : { freeAvailable: false };
    let coupon = null;
    if (couponText(body.code)) {
      if (!user) return res.status(401).json({ error: 'Sign in to use a code.' });
      try {
        coupon = await keychainCouponMode(pool, { code: body.code, email, isAdmin: user.role === 'admin' });
      } catch (err) {
        if (/code/.test(err.message)) return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    const price = keychainPricing({ version, qty: body.qty, freeAvailable: elig.freeAvailable, coupon });
    if (coupon && price.couponUnits === 0) {
      return res.status(400).json({ error: 'This code is for the tap keychain. Remove it to order the AirTag version.' });
    }
    if (body.expectFree && price.freeUnits === 0) {
      return res.status(409).json({ error: 'Your free keychain is not available on this order. Refresh the page to see the price.' });
    }

    // An earlier checkout this customer walked away from must not hold their free keychain.
    const stale = await pool.query(
      `UPDATE keychain_orders SET status = 'cancelled', updated_at = NOW()
        WHERE LOWER(customer_email) = $1 AND status = 'pending' RETURNING stripe_session_id`, [email],
    );
    const free = price.subtotalCents === 0 && delivery === 'pickup';
    let stripe = null;
    if (!free || stale.rows.some((r) => r.stripe_session_id)) stripe = getStripe();
    for (const r of stale.rows) {
      if (r.stripe_session_id) await stripe.checkout.sessions.expire(r.stripe_session_id).catch(() => {});
    }

    let order;
    try {
      const { rows } = await pool.query(
        `INSERT INTO keychain_orders
           (status, user_id, customer_email, customer_name, version, style, name, qr_text, colors,
            qty, free_units, unit_price_cents, delivery, total_cents, coupon_units, coupon_unlimited)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [free ? 'paid' : 'pending', user?.id ?? null, email, user?.name ?? null, version, style, name,
          qr.text, JSON.stringify(colors), price.qty, price.freeUnits, price.unitCents, delivery,
          price.subtotalCents, price.couponUnits, coupon === 'all'],
      );
      order = rows[0];
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: /coupon/.test(err.constraint || '') ? 'You have already used this code.' : 'Your free keychain has already been claimed.' });
      }
      throw err;
    }

    if (free) return res.json({ ordered: true, orderId: order.id });

    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    const label = `2027 Thank You Gift keychain — ${STYLE_LABEL[style]}${version === 'airtag' ? ' with AirTag' : ' with tap tag'}`;
    const line = (title, cents, quantity) => ({
      price_data: { currency: 'usd', product_data: { name: title, description: `"${order.name}"` }, unit_amount: cents },
      quantity,
    });
    const lineItems = [];
    if (price.freeUnits) lineItems.push(line(`${label} (your free gift)`, 0, price.freeUnits));
    if (price.couponUnits) lineItems.push(line(`${label} (code applied)`, 0, price.couponUnits));
    if (price.paidUnits) lineItems.push(line(label, price.unitCents, price.paidUnits));

    const shipping = delivery === 'ship'
      ? {
        shipping_address_collection: { allowed_countries: ['US'] },
        shipping_options: shippingChoicesForOunces(parcelOunces([{ weightOz: keychainWeightOz(style, version), qty: price.qty }]))
          .map((c) => ({
            shipping_rate_data: {
              type: 'fixed_amount',
              fixed_amount: { amount: c.cents, currency: 'usd' },
              display_name: c.label,
              delivery_estimate: {
                minimum: { unit: 'business_day', value: c.minDays },
                maximum: { unit: 'business_day', value: c.maxDays },
              },
            },
          })),
      }
      : {};

    let session;
    try {
      session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        mode: 'payment',
        line_items: lineItems,
        ...shipping,
        customer_email: email,
        success_url: `${domain}/thank-you-gift?ordered=${order.id}`,
        cancel_url: `${domain}/thank-you-gift`,
        metadata: { keychain_order_id: String(order.id) },
      });
    } catch (err) {
      await pool.query(`UPDATE keychain_orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [order.id]);
      throw err;
    }
    await pool.query(`UPDATE keychain_orders SET stripe_session_id = $2 WHERE id = $1`, [order.id, session.id]);
    res.json({ checkoutUrl: session.url, orderId: order.id });
  } catch (err) { next(err); }
});

/** Stripe webhook: the customer paid. Safe to run twice. */
export async function captureKeychainOrder(session) {
  const id = parseInt(session.metadata?.keychain_order_id, 10);
  if (!Number.isInteger(id)) return;
  await pool.query(
    `UPDATE keychain_orders SET
       status = 'paid',
       customer_name = COALESCE($3, customer_name),
       shipping_address = $4,
       shipping_cents = $5,
       total_cents = $6,
       updated_at = NOW()
     WHERE id = $1 AND stripe_session_id = $2 AND status IN ('pending','cancelled')`,
    [
      id, session.id,
      session.customer_details?.name || session.shipping_details?.name || null,
      session.shipping_details?.address ? JSON.stringify(session.shipping_details.address) : null,
      session.total_details?.amount_shipping ?? 0,
      session.amount_total ?? 0,
    ],
  );
}

export const adminRouter = Router();
adminRouter.use(authenticate, adminOnly);

adminRouter.get('/', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM keychain_orders WHERE status <> 'pending' ORDER BY (status = 'paid') DESC, created_at DESC LIMIT 200`,
    );
    res.json({ orders: rows });
  } catch (err) { next(err); }
});

// The private coupon code: see it, change it, or turn it off (empty code).
adminRouter.get('/coupon', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT code FROM keychain_coupon WHERE id = 1`);
    res.json({ code: rows[0]?.code ?? '' });
  } catch (err) { next(err); }
});

adminRouter.put('/coupon', async (req, res, next) => {
  try {
    const code = couponText(req.body?.code);
    if (code && !/^[a-z0-9-]{4,30}$/.test(code)) return res.status(400).json({ error: 'Use 4 to 30 letters, numbers or dashes.' });
    if (!code) await pool.query(`DELETE FROM keychain_coupon WHERE id = 1`);
    else {
      await pool.query(
        `INSERT INTO keychain_coupon (id, code) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, updated_at = NOW()`, [code],
      );
    }
    res.json({ code });
  } catch (err) { next(err); }
});

adminRouter.patch('/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = String(req.body?.status || '');
    if (!Number.isInteger(id) || !['paid', 'done', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'valid id + status required' });
    }
    const { rows } = await pool.query(
      `UPDATE keychain_orders SET status = $2, updated_at = NOW() WHERE id = $1 AND status <> 'pending' RETURNING *`, [id, status],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Order not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

export default router;
