// Franchise store order capture — runs when a checkout.session.completed
// event arrives with metadata.store_id set. Idempotent: safe to call
// multiple times for the same session id (Stripe retries webhooks).
//
// Flow:
//   1. Idempotency check on store_orders.tsb_order_ref = session.id
//   2. Load store_product + active_agreement (agreement is frozen at
//      publish time on the product)
//   3. Compute split per line using the frozen agreement's fee_config
//   4. INSERT store_orders (frozen split_snapshot_json) +
//      store_ledger credit inside a single transaction
//   5. Fire order.created outbound webhook via dispatchStoreEvent —
//      fire-and-forget, delivery failure never fails the capture
//
// Shipping + tax handling: for MVP, both are absorbed by TSB (single line
// = retail × qty, no shipping/tax collected via Stripe here). When
// shipping_options / tax collection get wired up, the shipping/tax
// amounts land wholly in tsb_earnings and split_snapshot_json records
// them separately from the sale amount.

import Stripe from 'stripe';
import pool from '../db.js';
import { dispatchStoreEvent } from './storeWebhookDispatcher.js';
import { recordRedemption } from './storeBackoffice.js';
import { sizeUpchargeCents } from '../lib/sizeUpcharges.js';

let _stripe = null;
function stripeClient() {
  if (!_stripe && process.env.STRIPE_SECRET_KEY) _stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  return _stripe;
}

// When the session carried checkout upsells (metadata.upsell_map maps
// Stripe price id → store_product_id), pull the real line items to learn
// which upsells the buyer added and at what quantity. Returns [] on any
// failure — the main product line still captures.
async function fetchUpsellLines(session) {
  const map = tryParseJson(session.metadata?.upsell_map || '');
  const stripe = stripeClient();
  if (!map || !stripe) return [];
  try {
    const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 20 });
    return items.data
      .filter((li) => li.price?.id && map[li.price.id] != null && (li.quantity ?? 0) > 0)
      .map((li) => ({
        store_product_id: parseInt(String(map[li.price.id]), 10),
        qty: li.quantity ?? 1,
      }))
      .filter((l) => Number.isInteger(l.store_product_id));
  } catch (err) {
    console.error('[captureStoreOrder] listLineItems failed (capturing main line only):', err.message);
    return [];
  }
}

// Extended-size upcharges (2XL +$2, 3XL +$4, 4XL+ +$6) go to TSB, not
// into the fundraiser split (Kevin, 2026-10-02): the upcharge exists to
// cover what a bigger blank costs TSB, so splitting it would hand the org
// money that paid for cotton. The org's share is computed on base retail
// and is identical whether a shirt goes out in S or 4XL.
//
// This was already the arithmetic, but only by accident — the upcharge
// was collected by Stripe and then dropped on the floor, so an order's
// subtotal + shipping no longer equalled what the buyer paid. It is now
// explicit, counted into TSB's earnings, and recorded per line.
/**
 * Collected or posted? A pickup_only store never ships, whatever the
 * buyer's address field says. A 'both' store is read from what actually
 * happened: the cart marks each line's variant, and a pickup costs nothing
 * to deliver — both have to agree before an order with a shipping address
 * on it is called a pickup.
 */
export function pickupOrShip(fulfillmentMode, lines, shippingCents) {
  if (fulfillmentMode === 'pickup_only') return 'pickup';
  if (shippingCents > 0) return 'ship';
  const picked = (lines || []).filter((l) => l?.variant?.fulfillment != null);
  if (picked.length && picked.length === (lines || []).length
      && picked.every((l) => l.variant.fulfillment === 'pickup')) return 'pickup';
  return 'ship';
}

function lineUpchargeCents(variant, qty) {
  const size = variant && typeof variant === 'object' ? variant.size : null;
  return sizeUpchargeCents(size) * qty;
}

/** Compute per-line split. Returns { tsb_earnings_cents, store_earnings_cents }. */
export function computeLineSplit({ retail_cents, qty, fee_config, store_product_id }) {
  const line_retail = retail_cents * qty;
  // Per-product deal terms (fee_config.per_product["<store_product_id>"])
  // override the store-wide numbers — e.g. Sensory Seasons (Doc,
  // 2026-09-28): adult tee $25 with TSB min $13/item, youth tee $18 with
  // TSB min $12/item so the initiative gets a clean $6 on youth sizes.
  const override = (store_product_id != null && fee_config?.per_product?.[String(store_product_id)]) || {};
  const percent = Number(override.percent_of_retail ?? fee_config?.percent_of_retail ?? 0);
  const min_per_item = Number(override.min_per_item_cents ?? fee_config?.min_per_item_cents ?? 0);

  const percent_take = Math.round(line_retail * percent / 100);
  const min_take     = min_per_item * qty;
  const tsb_earnings = Math.max(percent_take, min_take);
  const store_earnings = line_retail - tsb_earnings;
  return {
    tsb_earnings_cents: tsb_earnings,
    store_earnings_cents: store_earnings,
    fee_percent: percent,
    fee_min_per_item_cents: min_per_item,
  };
}

/**
 * Capture a completed Stripe Checkout Session as a franchise store order.
 * Called from routes/payments.js webhook handler when the session has
 * metadata.store_id.
 *
 * @param {object} session Stripe Checkout Session (as delivered by the webhook)
 */
export async function captureStoreOrder(session) {
  const storeId       = parseInt(session.metadata?.store_id, 10);
  const storeProductId = parseInt(session.metadata?.store_product_id, 10);
  const qty            = parseInt(session.metadata?.qty || '1', 10);
  const variantRaw     = session.metadata?.variant || null;
  const buyerEmail     = session.customer_details?.email || session.customer_email || 'unknown';
  // Ship-to. Newer Stripe API versions moved shipping_details under
  // collected_information; older ones keep it top-level. Fall back to the
  // billing address so a pickup order still has something to call a
  // contact address.
  const shipDetails = session.collected_information?.shipping_details
    || session.shipping_details
    || null;
  const addr = shipDetails?.address || session.customer_details?.address || null;
  const buyerName = shipDetails?.name || session.customer_details?.name || null;
  const buyerPhone = shipDetails?.phone || session.customer_details?.phone || null;
  const shippingAddress = addr ? {
    name: buyerName,
    phone: buyerPhone,
    line1: addr.line1 ?? null,
    line2: addr.line2 ?? null,
    city: addr.city ?? null,
    state: addr.state ?? null,
    postal_code: addr.postal_code ?? null,
    country: addr.country ?? null,
  } : null;

  if (!storeId || !storeProductId) {
    console.error('[captureStoreOrder] missing store_id / store_product_id in metadata', session.id);
    return;
  }

  // ── 1. Idempotency check ────────────────────────────────────────────────
  const existing = await pool.query(
    `SELECT id FROM store_orders WHERE tsb_order_ref = $1`,
    [session.id],
  );
  if (existing.rows[0]) {
    console.log(`[captureStoreOrder] session ${session.id} already captured as order ${existing.rows[0].id}`);
    return;
  }

  // ── 2. Load product + frozen agreement ──────────────────────────────────
  const productRes = await pool.query(
    `SELECT sp.id, sp.store_id, sp.retail_price_cents, sp.campaign_ref,
            sa.id AS agreement_id, sa.fee_config_json
       FROM store_products sp
       JOIN store_agreements sa ON sa.id = sp.active_agreement_id
      WHERE sp.id = $1 AND sp.store_id = $2`,
    [storeProductId, storeId],
  );
  const product = productRes.rows[0];
  if (!product) {
    console.error(`[captureStoreOrder] product ${storeProductId} for store ${storeId} not found`);
    return;
  }
  // How this store delivers, for the pickup-vs-ship call below.
  const modeRes = await pool.query(`SELECT fulfillment_mode FROM stores WHERE id = $1`, [storeId]);
  const storeFulfillmentMode = modeRes.rows[0]?.fulfillment_mode ?? null;

  // Cart checkout (create-store-cart-checkout) puts every line in
  // metadata.items as [{p: store_product_id, q: qty, v: variant}]. Each
  // line is priced from its OWN product row and split under the same
  // frozen agreement, so a youth tee and an adult tee in one order credit
  // the fundraiser the per-product amount each is owed. Falls back to the
  // single-product metadata when `items` is absent.
  const cartItems = session.metadata?.items ? tryParseJson(session.metadata.items) : null;
  const lines = [];
  // Fee terms recorded on the order snapshot — taken from the first line,
  // which is where the single-product path always read them.
  let headlineSplit = null;
  if (Array.isArray(cartItems) && cartItems.length > 0) {
    for (const ci of cartItems) {
      const pid = parseInt(ci?.p, 10);
      const lineQty = Math.max(1, parseInt(ci?.q ?? '1', 10) || 1);
      if (!pid) continue;
      // The first line is already loaded; others need their own retail.
      const lineRes = pid === storeProductId
        ? { rows: [{ id: storeProductId, retail_price_cents: product.retail_price_cents }] }
        : await pool.query(
            `SELECT id, retail_price_cents FROM store_products WHERE id = $1 AND store_id = $2`,
            [pid, storeId],
          );
      const lineProduct = lineRes.rows[0];
      if (!lineProduct) {
        console.error(`[captureStoreOrder] cart line product ${pid} not in store ${storeId}`);
        continue;
      }
      const lineSplit = computeLineSplit({
        retail_cents: lineProduct.retail_price_cents,
        qty: lineQty,
        fee_config: product.fee_config_json,
        store_product_id: lineProduct.id,
      });
      if (!headlineSplit) headlineSplit = lineSplit;
      const upcharge = lineUpchargeCents(ci?.v ?? null, lineQty);
      lines.push({
        store_product_id: lineProduct.id,
        qty: lineQty,
        variant: ci?.v ?? null,
        retail_cents: lineProduct.retail_price_cents,
        line_retail_cents: lineProduct.retail_price_cents * lineQty,
        size_upcharge_cents: upcharge,
        store_earnings_cents: lineSplit.store_earnings_cents,
        tsb_earnings_cents: lineSplit.tsb_earnings_cents + upcharge,
      });
    }
  }
  if (lines.length === 0) {
    const split = computeLineSplit({
      retail_cents: product.retail_price_cents,
      qty,
      fee_config: product.fee_config_json,
      store_product_id: storeProductId,
    });
    headlineSplit = split;
    const variant = variantRaw ? tryParseJson(variantRaw) : null;
    const upcharge = lineUpchargeCents(variant, qty);
    lines.push({
      store_product_id: storeProductId,
      qty,
      variant,
      retail_cents: product.retail_price_cents,
      line_retail_cents: product.retail_price_cents * qty,
      size_upcharge_cents: upcharge,
      store_earnings_cents: split.store_earnings_cents,
      tsb_earnings_cents: split.tsb_earnings_cents + upcharge,
    });
  }

  // Checkout upsells the buyer added on the Stripe page. Same frozen
  // agreement (same store) applies.
  for (const up of await fetchUpsellLines(session)) {
    const upRes = await pool.query(
      `SELECT id, retail_price_cents FROM store_products WHERE id = $1 AND store_id = $2`,
      [up.store_product_id, storeId],
    );
    const upProduct = upRes.rows[0];
    if (!upProduct) continue;
    const upSplit = computeLineSplit({
      retail_cents: upProduct.retail_price_cents,
      qty: up.qty,
      fee_config: product.fee_config_json,
      store_product_id: upProduct.id,
    });
    lines.push({
      store_product_id: upProduct.id,
      qty: up.qty,
      variant: null,
      retail_cents: upProduct.retail_price_cents,
      line_retail_cents: upProduct.retail_price_cents * up.qty,
      store_earnings_cents: upSplit.store_earnings_cents,
      tsb_earnings_cents: upSplit.tsb_earnings_cents,
    });
  }

  // Subtotal is what the buyer was actually charged for goods — base
  // retail plus any extended-size upcharge — so subtotal + shipping + tax
  // equals the Stripe total instead of leaving an unexplained gap.
  const upcharge_total  = lines.reduce((s, l) => s + (l.size_upcharge_cents || 0), 0);
  const subtotal_cents  = lines.reduce((s, l) => s + l.line_retail_cents + (l.size_upcharge_cents || 0), 0);
  const store_earnings_total = lines.reduce((s, l) => s + l.store_earnings_cents, 0);
  const tsb_earnings_total   = lines.reduce((s, l) => s + l.tsb_earnings_cents, 0);
  const shipping_cents  = session.shipping_cost?.amount_total || 0;
  const tax_cents       = session.total_details?.amount_tax || 0;
  // Is this order collected or posted? Nothing used to write this column,
  // so every group-store order fell to the DB default 'ship' — including
  // pickup_only stores, whose orders then queued up for postage in
  // postOffice.js and got a "your order shipped" email from shipNotify.js
  // instead of a "ready for pickup" one. Four live Lyke House orders
  // (2026-12-05) were mis-flagged this way.
  const fulfillment_type = pickupOrShip(storeFulfillmentMode, lines, shipping_cents);
  const gross_total     = session.amount_total ?? (subtotal_cents + shipping_cents + tax_cents);

  // A store promo code is the store's own marketing spend, so the discount
  // comes off the STORE's share, not TSB's. Before store_promotions existed
  // any Stripe account code could be redeemed here and the discount was
  // invisible: the store was still credited full retail and TSB silently
  // ate the whole thing.
  //
  // Stripe's amount_discount is the source of truth over our metadata —
  // it's what the buyer actually didn't pay.
  const discount_cents = session.total_details?.amount_discount || 0;
  const promoId = parseInt(String(session.metadata?.promo_id ?? ''), 10) || null;
  // When the discount exceeds the store's share there is nothing left to
  // take it from, so TSB absorbs the remainder rather than the store
  // carrying a negative ledger entry.
  const discount_from_store = Math.min(discount_cents, store_earnings_total);
  const discount_from_tsb   = discount_cents - discount_from_store;
  const store_earnings_net  = store_earnings_total - discount_from_store;

  const split_snapshot = {
    agreement_id: product.agreement_id,
    fee_percent: headlineSplit?.fee_percent ?? 0,
    fee_min_per_item_cents: headlineSplit?.fee_min_per_item_cents ?? 0,
    lines,
    // Extended-size upcharges are TSB's: they cover the bigger blank.
    size_upcharge_cents: upcharge_total,
    upcharge_to_tsb: upcharge_total,
    // Shipping + tax land in TSB's earnings — TSB collects and remits.
    shipping_cents,
    tax_cents,
    shipping_to_tsb: shipping_cents,
    tax_to_tsb: tax_cents,
    // Promo code, if any. store_earnings_cents on the order is already net
    // of discount_from_store; these keep the arithmetic auditable.
    ...(discount_cents ? {
      discount_cents,
      promo_id: promoId,
      promo_code: session.metadata?.promo_code ?? null,
      discount_from_store,
      discount_from_tsb,
    } : {}),
  };

  // Was the partner's share already moved by Stripe at charge time?
  //
  // A destination charge transfers their money the moment the card clears,
  // so crediting store_ledger as well would pay them twice: once by Stripe,
  // once by the next payout run handing over money TSB never held. The
  // metadata is written by checkoutConnectParams at session creation.
  const connectDestination = session.metadata?.connect_destination || null;
  const connectTransfer = connectDestination
    ? parseInt(String(session.metadata?.connect_transfer ?? '0'), 10) || 0
    : null;

  // ── 3. Insert order + ledger credit atomically ──────────────────────────
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderRes = await client.query(
      `INSERT INTO store_orders
         (store_id, tsb_order_ref, buyer_email,
          subtotal_cents, shipping_cents, tax_cents, gross_total_cents,
          split_snapshot_json, store_earnings_cents, tsb_earnings_cents, status,
          buyer_name, buyer_phone, shipping_address,
          stripe_destination, stripe_transfer_cents, fulfillment_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'paid', $11, $12, $13::jsonb, $14, $15, $16)
       RETURNING id, created_at`,
      [
        storeId, session.id, buyerEmail,
        subtotal_cents, shipping_cents, tax_cents, gross_total,
        split_snapshot, store_earnings_net,
        tsb_earnings_total + shipping_cents + tax_cents - discount_from_tsb,
        buyerName, buyerPhone,
        shippingAddress ? JSON.stringify(shippingAddress) : null,
        connectDestination, connectTransfer, fulfillment_type,
      ],
    );
    const orderId = orderRes.rows[0].id;

    // Zero when Stripe already paid them. The entry is still written, at
    // zero, so the ledger remains a complete record of every order rather
    // than silently skipping the Connect ones — a partner reconciling their
    // Stripe payouts against this list should find the same orders.
    await client.query(
      `INSERT INTO store_ledger (store_id, entry_type, amount_cents, order_id, memo)
       VALUES ($1, 'sale', $2, $3, $4)`,
      [
        storeId,
        connectDestination ? 0 : store_earnings_net,
        orderId,
        `Sale: ${lines.map((l) => `store_product ${l.store_product_id} × ${l.qty}`).join(', ')}`
          + (discount_from_store ? ` (less ${session.metadata?.promo_code || 'promo'} −$${(discount_from_store / 100).toFixed(2)})` : '')
          + (connectDestination ? ` — $${((connectTransfer || 0) / 100).toFixed(2)} paid direct to Stripe account ${connectDestination}` : ''),
      ],
    );

    // Redemption counter lives in the same transaction as the order, or
    // max_uses drifts every time a webhook is retried after a partial write.
    // The idempotency check at the top of this function is what stops a
    // Stripe retry from counting the same session twice.
    //
    // The SAVEPOINT matters: a failing statement poisons the whole
    // transaction in Postgres, so a plain try/catch here would still blow
    // up at COMMIT and lose a paid order over a bookkeeping row.
    if (promoId) {
      await client.query('SAVEPOINT promo_redemption');
      try {
        await recordRedemption({
          promotionId: promoId,
          storeOrderId: orderId,
          buyerEmail,
          amountOffCents: discount_cents,
        }, client);
        await client.query('RELEASE SAVEPOINT promo_redemption');
      } catch (err) {
        // A promo deleted between checkout and capture (FK gone) must not
        // cost us the order.
        await client.query('ROLLBACK TO SAVEPOINT promo_redemption');
        console.error('[captureStoreOrder] promo redemption log failed:', err.message);
      }
    }

    await client.query('COMMIT');

    // ── 4. Fire outbound webhook (fire-and-forget) ────────────────────────
    dispatchStoreEvent(storeId, 'order.created', {
      order_id: orderId,
      tsb_order_ref: session.id,
      buyer_email: buyerEmail,
      subtotal_cents,
      shipping_cents,
      tax_cents,
      gross_total_cents: gross_total,
      discount_cents,
      store_earnings_cents: store_earnings_net,
      lines: split_snapshot.lines,
      status: 'paid',
    }).catch((err) => {
      console.error('[captureStoreOrder] webhook dispatch error:', err);
    });

    // ── 5. Tell the shop a shirt needs printing (fire-and-forget) ─────────
    // Sits after COMMIT and after the idempotency guard above, so a Stripe
    // webhook retry returns early and can never mail the same sale twice.
    notifyAdminOfSale({
      storeId, orderId,
      buyerEmail, buyerName, shippingAddress,
      lines, gross_total, store_earnings_total,
    }).catch((err) => {
      console.error('[captureStoreOrder] admin sale notice failed:', err.message);
    });

    console.log(
      `[captureStoreOrder] captured order ${orderId} for store ${storeId}: ` +
      `store earns ${store_earnings_total}¢, TSB earns ${tsb_earnings_total + shipping_cents + tax_cents}¢`
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`[captureStoreOrder] insert failed for session ${session.id}:`, err);
    throw err;
  } finally {
    client.release();
  }
}

function tryParseJson(raw) {
  try { return JSON.parse(raw); } catch { return raw; }
}

/**
 * Email the shop that a storefront sale just happened.
 *
 * Until 2026-10-10 a group-store sale was silent — captured, ledgered, and
 * invisible until someone thought to open the dashboard. Kevin asked to be
 * told when a Sensory Seasons shirt sells; every group store gets the same
 * notice, since a sale nobody hears about is the same problem whichever
 * store it came from.
 *
 * STORE_ORDER_NOTIFY_SLUGS narrows it to a comma-separated list of store
 * slugs when the volume stops being welcome; unset means every store.
 *
 * The capture already committed by the time this runs — anything in here
 * that throws is logged and dropped, never retried into a second email.
 */
async function notifyAdminOfSale({
  storeId, orderId, buyerEmail, buyerName, shippingAddress,
  lines, gross_total, store_earnings_total,
}) {
  const storeRes = await pool.query(`SELECT id, name, slug FROM stores WHERE id = $1`, [storeId]);
  const store = storeRes.rows[0];
  if (!store) return;

  const only = (process.env.STORE_ORDER_NOTIFY_SLUGS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (only.length > 0 && !only.includes(store.slug)) return;

  // Titles for the line items — the snapshot carries ids, and an email
  // that says "product 186 × 1" is not a notification, it's a riddle.
  const ids = [...new Set(lines.map((l) => l.store_product_id).filter(Boolean))];
  const titleRes = ids.length
    ? await pool.query(`SELECT id, title FROM store_products WHERE id = ANY($1)`, [ids])
    : { rows: [] };
  const titles = new Map(titleRes.rows.map((r) => [r.id, r.title]));

  const { sendStoreOrderPlacedToAdmin } = await import('./email.js');
  await sendStoreOrderPlacedToAdmin({
    store,
    order: {
      id: orderId,
      buyer_email: buyerEmail,
      buyer_name: buyerName,
      gross_total_cents: gross_total,
      store_earnings_cents: store_earnings_total,
      shipping_address: shippingAddress,
    },
    lines: lines.map((l) => ({ ...l, title: titles.get(l.store_product_id) })),
  });
}
