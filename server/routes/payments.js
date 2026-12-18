import { Router } from 'express';
import Stripe from 'stripe';
import crypto from 'crypto';
import pool from '../db.js';
import { tokenMatches } from '../lib/acceptToken.js';
import {
  sendQuoteAcceptedNotification,
  sendDepositReceiptToCustomer,
  sendPaidInvoiceReceipt,
  sendGangSheetPaidToCustomer,
  sendGangSheetPaidToAdmin,
  sendGangSheetOrphanPaymentAlert,
  sendBalancePaidConfirmation,
  sendBalancePaidToAdmin,
  quoteLang,
} from '../services/email.js';
import { smsQuoteAcceptedToAdmin, smsInvoiceReceiptToCustomer, smsDepositReceivedToCustomer, smsDepositPaidToAdmin } from '../services/sms.js';
import { sendPushToAdmins } from '../services/push.js';
import { captureStoreOrder } from '../services/storeOrderCapture.js';
import { applyStoreRefund } from '../services/storeOrderRefund.js';
import { checkoutConnectParams, syncAccount } from '../services/stripeConnect.js';
import { computeLineSplit } from '../services/storeOrderCapture.js';
import {
  validatePromotion,
  buildShippingOptions,
  BackofficeError,
} from '../services/storeBackoffice.js';
import { generateInvoiceNumber, cardFeeCents } from './invoices.js';
import { invoicePdfUrl } from '../lib/invoiceLinks.js';

// ── Money un-archives a quote ────────────────────────────────────────────
// The non-responsive sweeper archives a quote that goes quiet for 7 days,
// and the archive is how a quote leaves every live view: the quotes list,
// the open-jobs board and the dashboard tiles all filter archived_at IS
// NULL. That was fine while archiving and paying were mutually exclusive —
// but the customer can pay the link in the quote email at any time, and
// nothing on the payment side ever cleared the flag.
//
// So an archived quote that got paid became an invisible order: real money
// in, work owed, no row anywhere, no way to mark it ready for pickup.
// Seth Lee's #308 was archived 06:45 and paid 16:53 the same day (Doc,
// 2026-12-02); Dr. Ponder's #269 did the same thing a fortnight earlier.
//
// Every statement below that records a payment against a quote carries
// this fragment. Payment is the strongest possible signal that a quote is
// live work, so it outranks any archive, whoever filed it.
const UNARCHIVE_ON_PAYMENT = 'archived_at = NULL, archive_reason = NULL';

// ── Store promo codes ────────────────────────────────────────────────────
// Store checkouts used to set `allow_promotion_codes: true`, which is an
// account-wide switch: every promotion code on the TSB Stripe account was
// redeemable at every store's checkout, and at JDS/APC/CGC. Codes are now
// validated server-side against the ONE store being checked out, then
// minted as a single-use Stripe coupon for that session.
//
// Returns { discounts, metadata, freeShipping } to spread into the session,
// or nulls when no (valid) code was supplied. An invalid code is a 400 —
// silently dropping it charges full price to a shopper who believes they
// got a discount.
async function storePromoForCheckout(stripe, storeId, rawCode, { subtotalCents, buyerEmail }) {
  const empty = { discounts: null, metadata: {}, freeShipping: false };
  if (!rawCode || !String(rawCode).trim()) return empty;

  const promo = await validatePromotion(storeId, rawCode, { subtotalCents, buyerEmail });

  const metadata = {
    promo_id: String(promo.promotion_id),
    promo_code: promo.code,
    promo_amount_off: String(promo.amount_off_cents),
  };

  // free_shipping discounts the shipping option, not the goods, so it
  // carries no coupon.
  if (promo.free_shipping || promo.amount_off_cents <= 0) {
    return { discounts: null, metadata, freeShipping: promo.free_shipping };
  }

  // duration 'once' + a per-session coupon means a leaked coupon id can't
  // be replayed against another store's checkout the way a shared
  // promotion code could.
  const coupon = await stripe.coupons.create({
    amount_off: promo.amount_off_cents,
    currency: 'usd',
    duration: 'once',
    name: `${promo.code}${promo.headline ? ` — ${promo.headline}` : ''}`.slice(0, 40),
    metadata: { store_id: String(storeId), store_promotion_id: String(promo.promotion_id) },
  });

  return { discounts: [{ coupon: coupon.id }], metadata, freeShipping: false };
}

// Shared card-surcharge line for custom-job checkouts (quotes/invoices).
// Retail storefronts (stores, DTF, gifts, CGC/APC/LHT) deliberately do NOT
// surcharge — their fees are built into retail pricing, per industry norm.
function cardFeeLineItem(feeCents) {
  return {
    price_data: {
      currency: 'usd',
      product_data: {
        name: 'Card processing fee (3%)',
        description: 'Applies to online card payments only — waived for cash or check.',
      },
      unit_amount: feeCents,
    },
    quantity: 1,
  };
}
import { recordActivity } from './events.js';
import { parcelOunces, tierForOunces } from '../lib/shippingRates.js';
import { sizeUpchargeCents } from '../lib/sizeUpcharges.js';
import { requireShopOpen } from '../lib/shopStatus.js';

// What a pickup-only buyer reads as their collection point on the Stripe
// page. A group store collects at ITS OWN address, not at the TSB shop —
// Lyke House picks up on Beckwith St in Atlanta, and the hardcoded
// "Fairburn, GA" sent every one of their buyers to the wrong side of town
// (and pickup_only means it is the ONLY option shown, so there was nothing
// else to choose instead). Falls back to Fairburn for TSB's own stores,
// which is where those really do collect.
export function pickupLabel(pickupLocation) {
  const loc = pickupLocation && typeof pickupLocation === 'object' ? pickupLocation : {};
  const name = String(loc.name || '').trim();
  const street = String(loc.address_line1 || '').trim();
  const city = [String(loc.city || '').trim(), String(loc.state || '').trim()]
    .filter(Boolean).join(', ');
  const where = [name, street, city].filter(Boolean).join(', ');
  if (!where) return 'Free local pickup (Fairburn, GA)';
  // Stripe caps display_name at 100 chars and rejects anything longer.
  return `Free local pickup (${where})`.slice(0, 100);
}

// Webstore checkouts pause while the shop is closed. Live Hard Truth is a
// separate brand that rides the same endpoints, so it stays open.
const webstoreShopOpen = requireShopOpen({
  skip: (req) => String(req.body?.store_slug || '').toLowerCase() === 'live-hard-truth',
});

// Paying a NEW quote (deposit or pay in full) pauses while the shop is
// closed: Kevin 2026-12-10. Balances on work already underway stay open.
const quotePayShopOpen = requireShopOpen({
  extra: 'Your quote is saved, and you can pay it as soon as we reopen.',
});

const router = Router();

// Decide what an invoice reads after a charge clears, from money we can
// actually account for: the payments already recorded plus this charge.
//
// Extracted and exported so the rule is testable. The bug it guards against
// (routes/payments.test.js): this used to synthesize a deposit entry for
// (total - chargeAmount) whenever a charge came in short, assuming a deposit
// must have been collected earlier. Quotes #215 and #221 (2026-10-13) each
// paid a single 50% charge through the balance route, had the other half
// invented, and were booked paid in full — ~$1,094 of revenue that never
// existed, plus a paid-in-full receipt to each customer.
//
// A genuinely collected deposit is always already on the invoice: Stripe
// deposits via createDepositInvoiceForQuote, offline cash/check via
// POST /invoices/:id/record-payment. So priorPayments IS the record. If it
// is empty, nothing was collected.
//
// chargeRef is the Stripe checkout session id. The webhook and the
// /payment-success fallback both book the same session, and the
// `balance_paid_at IS NULL` guard they rely on to stay mutually exclusive
// is not stamped until AFTER this function returns — so they race and the
// same charge lands twice. Quote #293 (2026-11-04) booked its $267.47
// balance at 12:39:51 and again at 12:39:53, reading $806.47 paid against
// a $543.06 invoice off a single Stripe charge. Refusing a ref we already
// hold makes the append idempotent no matter how many callers race.
export function reconcileInvoicePayments({
  total, priorPayments = [], chargeAmount, chargeDate, chargeRef = null, cardFee = 0,
}) {
  const invoiceTotal = +(Number(total) || 0).toFixed(2);
  const charge = +(Number(chargeAmount) || 0).toFixed(2);
  const prior = (Array.isArray(priorPayments) ? priorPayments : []).filter(
    (p) => p && Number.isFinite(Number(p.amount)),
  );
  // Payments booked before this guard existed carry no ref, so they never
  // match and are left exactly as recorded.
  const alreadyBooked = chargeRef
    ? prior.some((p) => p.ref && String(p.ref) === String(chargeRef))
    : false;
  const payments = alreadyBooked
    ? prior
    : [
      ...prior,
      {
        amount: charge,
        method: 'stripe',
        date: chargeDate || new Date().toISOString(),
        ...(chargeRef ? { ref: String(chargeRef) } : {}),
        // The card surcharge that rode along with this charge. Recorded
        // but never summed into amountPaid — it is not money against the
        // invoice total, it is money the card networks took.
        ...(Number(cardFee) > 0 ? { card_fee: +Number(cardFee).toFixed(2) } : {}),
      },
    ];
  const amountPaid = +payments.reduce((sum, p) => sum + Number(p.amount), 0).toFixed(2);
  const amountDue = Math.max(0, +(invoiceTotal - amountPaid).toFixed(2));
  return {
    payments,
    amountPaid,
    amountDue,
    settled: amountDue <= 0,
    status: amountDue <= 0 ? 'paid' : 'partial',
    depositPercent: invoiceTotal > 0
      ? Math.max(0, Math.min(100, Math.round((amountPaid / invoiceTotal) * 100)))
      : 0,
  };
}

// ── Create/advance the invoice for a quote when a balance or full payment
// clears, and email a receipt IF the order is actually settled. Idempotent:
// an existing linked invoice just gets this charge appended — and a charge
// whose Stripe session id is already on the invoice is not appended at all.
// Returns the invoice row (or null if creation failed).
async function createPaidInvoiceForQuote(quote, amountPaidCents, chargeRef = null, feeCentsCollected = 0) {
  try {
    const total = Number(quote.estimated_price || 0);
    const amountPaid = (amountPaidCents || 0) / 100;
    const items = [
      {
        description: quote.product_name || 'Custom printing order',
        quantity: quote.quantity || 1,
        unit_price: quote.quantity ? total / quote.quantity : total,
        total,
      },
    ];

    const chargedNow = amountPaid || total;
    const nowIso = new Date().toISOString();

    // If we already created an invoice for this quote, append to it.
    const existing = await pool.query(
      'SELECT * FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
      [quote.id],
    );
    let invoice;
    if (existing.rows.length > 0) {
      const inv = existing.rows[0];
      const priorPayments = Array.isArray(inv.payments)
        ? inv.payments
        : (typeof inv.payments === 'string' ? JSON.parse(inv.payments || '[]') : []);
      const book = reconcileInvoicePayments({
        total: Number(inv.total) || total,
        priorPayments,
        chargeAmount: chargedNow,
        chargeDate: nowIso,
        chargeRef,
        cardFee: (feeCentsCollected || 0) / 100,
      });
      // $4 is cast on BOTH uses. Without the casts Postgres deduces varchar
      // from `status = $4` (the column type) and text from `$4 = 'paid'` (an
      // untyped literal), then refuses the whole statement with 42P08
      // "inconsistent types deduced for parameter $4". That aborted every
      // balance payment: Stripe took the money and the invoice was never
      // booked, leaving the quote unsettled.
      const { rows } = await pool.query(
        `UPDATE invoices SET amount_paid = $1, amount_due = $2, payments = $3,
           status = $4::text,
           paid_at = CASE WHEN $4::text = 'paid' THEN COALESCE(paid_at, NOW()) ELSE NULL END,
           updated_at = NOW()
         WHERE id = $5 RETURNING *`,
        [book.amountPaid, book.amountDue, JSON.stringify(book.payments), book.status, inv.id],
      );
      invoice = rows[0];
    } else {
      // No invoice yet means no deposit was ever recorded, so this charge is
      // all we can book. subtotal = total with tax 0 because quote
      // estimated_price is already tax-inclusive (price_breakdown.tax is
      // folded into it) — adding tax here would double-charge it.
      const invoiceNumber = await generateInvoiceNumber();
      const book = reconcileInvoicePayments({
        total,
        priorPayments: [],
        chargeAmount: chargedNow,
        chargeDate: nowIso,
        chargeRef,
        cardFee: (feeCentsCollected || 0) / 100,
      });
      const { rows } = await pool.query(
        `INSERT INTO invoices
           (invoice_number, customer_name, customer_email, customer_phone,
            items, subtotal, tax, shipping, discount, total, amount_paid, amount_due,
            payments, quote_id, status, deposit_percent, paid_at)
         VALUES ($1,$2,$3,$4,$5,$6,0,0,0,$7,$8,$9,$10,$11,$12,$13,
                 CASE WHEN $12 = 'paid' THEN NOW() ELSE NULL END)
         RETURNING *`,
        [
          invoiceNumber,
          quote.customer_name || '',
          quote.customer_email || '',
          quote.customer_phone || null,
          JSON.stringify(items),
          total,
          total,
          book.amountPaid,
          book.amountDue,
          JSON.stringify(book.payments),
          quote.id,
          book.status,
          book.depositPercent,
        ],
      );
      invoice = rows[0];
    }

    // Best-effort notifications (don't block or fail the webhook).
    // Only on a genuinely settled invoice — a paid-in-full receipt for a
    // partial payment tells the customer they owe nothing when they do.
    const settled = Number(invoice.amount_due) <= 0;
    if (!settled) {
      console.warn(
        `[createPaidInvoiceForQuote] Quote #${quote.id} → ${invoice.invoice_number} still owes ` +
        `$${Number(invoice.amount_due).toFixed(2)} of $${Number(invoice.total).toFixed(2)} — ` +
        `balance charge came in short, suppressing paid-in-full receipt`,
      );
    }
    if (settled) {
      try {
        if (typeof sendPaidInvoiceReceipt === 'function' && invoice.customer_email) {
          await sendPaidInvoiceReceipt(invoice);
        }
      } catch (emailErr) {
        console.error('[invoice receipt email] failed:', emailErr.message);
      }
      try {
        if (typeof smsInvoiceReceiptToCustomer === 'function' && invoice.customer_phone) {
          await smsInvoiceReceiptToCustomer(invoice);
        }
      } catch (smsErr) {
        console.error('[invoice receipt sms] failed:', smsErr.message);
      }
    }

    return invoice;
  } catch (err) {
    console.error('[createPaidInvoiceForQuote] failed:', err);
    return null;
  }
}

// Doc's rule (2026-09-28): a quote BECOMES an invoice the moment its
// deposit clears — quotes are for potential customers, invoices for
// paying ones. Creates a 'partial' invoice linked by quote_id with the
// deposit recorded as its first payment. Idempotent: an existing linked
// invoice just gets the deposit recorded (if nothing is recorded yet).
// The balance/full-payment paths later flip this same invoice to 'paid'
// via createPaidInvoiceForQuote.
async function createDepositInvoiceForQuote(quote, depositCents, chargeRef = null, feeCentsCollected = 0) {
  try {
    const deposit = (depositCents || 0) / 100;
    const total = Number(quote.estimated_price || 0) || deposit;
    const nowIso = new Date().toISOString();
    // ref carries the Stripe session id so the later balance charge can
    // tell itself apart from this one — see reconcileInvoicePayments.
    const depositEntry = {
      amount: +deposit.toFixed(2),
      method: 'stripe',
      note: 'deposit',
      date: nowIso,
      ...(chargeRef ? { ref: String(chargeRef) } : {}),
      // Surcharge collected on top of the deposit. Not part of `amount` —
      // it is never credited against the invoice total — but the printed
      // invoice needs it to tie out against the card statement.
      ...(feeCentsCollected > 0 ? { card_fee: +(feeCentsCollected / 100).toFixed(2) } : {}),
    };

    const existing = await pool.query(
      'SELECT * FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
      [quote.id],
    );
    if (existing.rows.length > 0) {
      const inv = existing.rows[0];
      if (Number(inv.amount_paid) > 0) return inv; // already tracking payments
      const { rows } = await pool.query(
        `UPDATE invoices SET amount_paid = $1, amount_due = GREATEST(0, total - $1), payments = $2,
           status = CASE WHEN total - $1 <= 0 THEN 'paid' ELSE 'partial' END, updated_at = NOW()
         WHERE id = $3 RETURNING *`,
        [deposit, JSON.stringify([depositEntry]), inv.id],
      );
      return rows[0];
    }

    const items = [{
      description: quote.product_name || 'Custom printing order',
      quantity: quote.quantity || 1,
      unit_price: quote.quantity ? total / quote.quantity : total,
      total,
    }];
    const invoiceNumber = await generateInvoiceNumber();
    const status = total - deposit <= 0 ? 'paid' : 'partial';
    const { rows } = await pool.query(
      `INSERT INTO invoices
         (invoice_number, customer_name, customer_email, customer_phone,
          items, subtotal, tax, shipping, discount, total, amount_paid, amount_due,
          payments, quote_id, status, deposit_percent)
       VALUES ($1,$2,$3,$4,$5,$6,0,0,0,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        invoiceNumber,
        quote.customer_name || '',
        quote.customer_email || '',
        quote.customer_phone || null,
        JSON.stringify(items),
        total, total,
        deposit,
        Math.max(0, +(total - deposit).toFixed(2)),
        JSON.stringify([depositEntry]),
        quote.id,
        status,
        total > 0 ? Math.max(0, Math.min(100, Math.round((deposit / total) * 100))) : 0,
      ],
    );
    console.log(`[createDepositInvoiceForQuote] Quote #${quote.id} → ${invoiceNumber} (${status})`);
    return rows[0];
  } catch (err) {
    console.error('[createDepositInvoiceForQuote] failed:', err);
    return null;
  }
}

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('Stripe not configured');
  return new Stripe(key);
}

// Apply a payment to an existing invoice row. Used by the Stripe webhook
// when metadata.invoice_id is set on a checkout session. Mirrors the
// admin /:id/record-payment handler in routes/invoices.js — both append
// to the same `payments` JSONB column so the invoice's payment history
// is one canonical list regardless of where the money came from.
//
// Idempotent: if the payment_intent_id is already in `payments`, no-op.
async function applyPaymentToInvoice({ invoiceId, amount, paymentIntentId, method = 'stripe', note = null, cardFee = 0 }) {
  const { rows } = await pool.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  if (rows.length === 0) return null;
  const inv = rows[0];

  const existingPayments = Array.isArray(inv.payments)
    ? inv.payments
    : (typeof inv.payments === 'string' ? JSON.parse(inv.payments || '[]') : []);

  if (paymentIntentId && existingPayments.some((p) => p.payment_intent_id === paymentIntentId)) {
    // Invoice bookkeeping may have succeeded while the best-effort order
    // update failed. A replay must repair that state without booking again.
    const { promoteOrderForInvoicePayment } = await import('../lib/orderFromInvoice.js');
    await promoteOrderForInvoicePayment(inv.quote_id);
    return inv; // already recorded
  }

  const total = Number(inv.total);
  const newPaid = +(Number(inv.amount_paid || 0) + Number(amount)).toFixed(2);
  const newDue = +(total - newPaid).toFixed(2);
  const newStatus = newDue <= 0 ? 'paid' : (newPaid > 0 ? 'partial' : inv.status);

  const newPayments = [
    ...existingPayments,
    {
      amount: Number(amount),
      method,
      payment_intent_id: paymentIntentId || null,
      date: new Date().toISOString(),
      // The surcharge collected alongside this payment, structured rather
      // than buried in the note — the printed invoice reads this to show
      // what the card statement will say. Not added to `amount`, which
      // stays the portion credited against the invoice total.
      ...(Number(cardFee) > 0 ? { card_fee: +Number(cardFee).toFixed(2) } : {}),
      ...(note ? { note } : {}),
    },
  ];

  const updated = await pool.query(
    `UPDATE invoices SET
       amount_paid = $2,
       amount_due  = $3,
       status      = $4,
       payments    = $5,
       updated_at  = NOW()
     WHERE id = $1
     RETURNING *`,
    [invoiceId, newPaid, Math.max(0, newDue), newStatus, JSON.stringify(newPayments)],
  );

  const row = updated.rows[0];

  // An invoice's order row opens unpaid — money is what makes it an order.
  // Same promotion the admin record-payment handler runs.
  const { promoteOrderForInvoicePayment } = await import('../lib/orderFromInvoice.js');
  await promoteOrderForInvoicePayment(row.quote_id);

  recordActivity({
    event: 'order_paid',
    email: row.customer_email,
    data: { kind: 'invoice', invoice_id: row.id, amount: Number(amount), status: newStatus },
  });

  // Send the receipt only when the invoice flips to fully paid, so partial
  // (deposit) payments don't trigger a "thanks, paid in full" email.
  if (newStatus === 'paid') {
    try {
      if (typeof sendPaidInvoiceReceipt === 'function' && row.customer_email) {
        await sendPaidInvoiceReceipt(row);
      }
    } catch (err) {
      console.error('[invoice receipt email] failed:', err.message);
    }
    try {
      if (typeof smsInvoiceReceiptToCustomer === 'function' && row.customer_phone) {
        await smsInvoiceReceiptToCustomer(row);
      }
    } catch (err) {
      console.error('[invoice receipt sms] failed:', err.message);
    }
  }

  return row;
}

export { applyPaymentToInvoice };


// A quote accepts money exactly once per stage. The emailed accept link kept
// working after the deposit was paid (and after a decline), so a parent
// re-tapping the email could pay the deposit twice. Checked here — the
// client calls these routes directly, never the guarded /quotes/accept.
// Returns a { status, body } to send, or null when checkout may proceed.
export function quoteCheckoutBlock(quote, { kind } = { kind: 'deposit' }) {
  const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
  if (!quote) return { status: 404, body: { error: 'Quote not found' } };
  if (quote.archived_at || quote.status === 'rejected' || quote.status === 'declined') {
    return { status: 410, body: {
      code: 'declined',
      error: quote.status === 'rejected' || quote.status === 'declined'
        ? 'This quote was declined, so it can no longer be paid. Call us if you changed your mind — we\u2019ll be glad to re-quote it.'
        : 'This quote has expired (quotes are valid for 14 days). Please request a new quote — we\u2019d love to work with you.',
    } };
  }
  if (quote.balance_paid_at) {
    return { status: 409, body: { code: 'paid', error: 'This order is already paid in full. Nothing more is due.' } };
  }
  const underway = Boolean(quote.accepted_at)
    || ['accepted', 'paid', 'awaiting_approval', 'in_production', 'ready', 'completed'].includes(String(quote.status));
  if (underway && kind !== 'balance') {
    return { status: 409, body: {
      code: 'accepted',
      error: 'Your deposit is already in and this order is underway. Any remaining balance is collected when it\u2019s ready.',
      redirectUrl: `${domain}/quote/accepted/${quote.id}`,
    } };
  }
  return null;
}

// POST /create-checkout - Create Stripe Checkout session for deposit payment
router.post('/create-checkout', quotePayShopOpen, async (req, res, next) => {
  try {
    const { quoteId, token } = req.body;

    if (!quoteId) {
      return res.status(400).json({ error: 'quoteId is required' });
    }

    // Look up the quote
    const quoteResult = await pool.query(
      'SELECT * FROM quotes WHERE id = $1',
      [quoteId]
    );

    if (quoteResult.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = quoteResult.rows[0];

    // Mandatory, not "validate if supplied". Omitting the token used to skip
    // this entirely, so any quoteId returned a Stripe session whose hosted
    // page carries another customer's email and line items. Every quote has
    // an accept_token since migrations/quote_accept_token_default.sql.
    if (!tokenMatches(quote.accept_token, token)) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    const blocked = quoteCheckoutBlock(quote, { kind: 'deposit' });
    if (blocked) return res.status(blocked.status).json(blocked.body);

    // Calculate deposit amount
    const total = parseFloat(quote.estimated_price || 0);
    if (total <= 0) {
      return res.status(400).json({ error: 'Quote has no price set yet' });
    }

    const depositPercent = 50; // Could read from settings table
    const depositAmount = Math.round((total * depositPercent / 100) * 100); // in cents

    const stripe = getStripe();
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';

    // Same treatment as the instant-quote deposit: put the artwork on the
    // payment page. See routes/instantQuote.js for why.
    const checkoutImage = quote.mockup_image_url || quote.design_url || null;
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      submit_type: 'pay',
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `${depositPercent}% Deposit — ${quote.product_name || 'Custom Printing Order'}`,
              description: `Quote #${quote.id} · Total $${total.toFixed(2)} · Balance ($${(total - depositAmount / 100).toFixed(2)}) due before pickup/ship`,
              ...(checkoutImage ? { images: [checkoutImage] } : {}),
            },
            unit_amount: depositAmount,
          },
          quantity: 1,
        },
        cardFeeLineItem(cardFeeCents(depositAmount / 100)),
      ],
      custom_text: {
        submit: {
          message: 'This is the 50% deposit. We\u2019ll send a mockup for your approval before anything goes on the press, and the balance is due when your order is ready. — TShirt Brothers',
        },
      },
      payment_intent_data: {
        description: `TShirt Brothers — ${depositPercent}% deposit, Quote #${quote.id}`,
      },
      mode: 'payment',
      success_url: `${domain}/payment/success?quote=${quoteId}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${domain}/payment/cancel?quote=${quoteId}`,
      customer_email: quote.customer_email || undefined,
      metadata: {
        quoteId: String(quote.id),
        customerName: quote.customer_name || '',
        depositPercent: String(depositPercent),
        type: 'deposit',
        card_fee_cents: String(cardFeeCents(depositAmount / 100)),
      },
    });

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
});

// POST /create-full-checkout - Create Stripe Checkout session for the
// full quote amount in one transaction. Customer opts into this from the
// payment-choice screen instead of paying the 50% deposit and a separate
// balance later. Behaves like the deposit flow downstream: the webhook
// marks the quote accepted AND sets deposit_amount = total + balance_paid_at,
// so /admin and the customer's receipt show "Paid in full" immediately.
router.post('/create-full-checkout', quotePayShopOpen, async (req, res, next) => {
  try {
    const { quoteId, token } = req.body;

    if (!quoteId) {
      return res.status(400).json({ error: 'quoteId is required' });
    }

    const quoteResult = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    if (quoteResult.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = quoteResult.rows[0];

    // Mandatory, not "validate if supplied". Omitting the token used to skip
    // this entirely, so any quoteId returned a Stripe session whose hosted
    // page carries another customer's email and line items. Every quote has
    // an accept_token since migrations/quote_accept_token_default.sql.
    if (!tokenMatches(quote.accept_token, token)) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    const blocked = quoteCheckoutBlock(quote, { kind: 'full' });
    if (blocked) return res.status(blocked.status).json(blocked.body);

    const total = parseFloat(quote.estimated_price || 0);
    if (total <= 0) {
      return res.status(400).json({ error: 'Quote has no price set' });
    }

    const fullAmountCents = Math.round(total * 100);
    const stripe = getStripe();
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `Full Payment - ${quote.product_name || 'Custom Printing Order'}`,
              description: `Quote #${quote.id}. Customer: ${quote.customer_name || 'N/A'}`,
            },
            unit_amount: fullAmountCents,
          },
          quantity: 1,
        },
        cardFeeLineItem(cardFeeCents(fullAmountCents / 100)),
      ],
      mode: 'payment',
      success_url: `${domain}/payment/success?quote=${quoteId}&session_id={CHECKOUT_SESSION_ID}&type=full`,
      cancel_url: `${domain}/payment/cancel?quote=${quoteId}`,
      customer_email: quote.customer_email || undefined,
      metadata: {
        quoteId: String(quote.id),
        customerName: quote.customer_name || '',
        type: 'full',
        card_fee_cents: String(cardFeeCents(fullAmountCents / 100)),
      },
    });

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
});

// POST /create-balance-checkout - Create Stripe Checkout session for remaining balance
router.post('/create-balance-checkout', async (req, res, next) => {
  try {
    const { quoteId, token, fulfillment } = req.body;

    if (!quoteId) {
      return res.status(400).json({ error: 'quoteId is required' });
    }

    const quoteResult = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    if (quoteResult.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = quoteResult.rows[0];

    // Mandatory, not "validate if supplied". Omitting the token used to skip
    // this entirely, so any quoteId returned a Stripe session whose hosted
    // page carries another customer's email and line items. Every quote has
    // an accept_token since migrations/quote_accept_token_default.sql.
    if (!tokenMatches(quote.accept_token, token)) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    // The balance link goes out on 'ready' (and can be sent any time after
    // the deposit), so every post-deposit state must be payable — gating on
    // exactly 'accepted' 400'd the very email we send at 'ready'.
    // 'completed' too: delivery/pickup flips the status before the balance
    // is always collected, and send-balance-request already allows it —
    // omitting it here 400'd the link that email contains.
    const BALANCE_OK = ['accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed'];
    if (!BALANCE_OK.includes(quote.status)) {
      return res.status(400).json({ error: 'Quote must be accepted (deposit paid) before paying balance' });
    }

    // The payment page asks pickup vs ship right before checkout; record
    // the choice now so the paid-in-full email can say what happens next
    // even if the customer never returns from Stripe.
    if (fulfillment && ['pickup', 'ship'].includes(fulfillment.method)) {
      const addr = fulfillment.method === 'ship' && fulfillment.address && typeof fulfillment.address === 'object'
        ? JSON.stringify({
            name: String(fulfillment.address.name || quote.customer_name || '').slice(0, 200),
            address: String(fulfillment.address.address || '').slice(0, 300),
            address2: String(fulfillment.address.address2 || '').slice(0, 200),
            city: String(fulfillment.address.city || '').slice(0, 120),
            state: String(fulfillment.address.state || '').slice(0, 60),
            zip: String(fulfillment.address.zip || '').slice(0, 20),
          })
        : null;
      await pool.query(
        `UPDATE quotes SET fulfillment_method = $1, shipping_address = COALESCE($2::jsonb, shipping_address) WHERE id = $3`,
        [fulfillment.method, addr, quoteId],
      );
    }

    const total = parseFloat(quote.estimated_price || 0);

    // Charge total minus what we can PROVE was collected: the payments
    // recorded on this quote's invoice (Stripe deposits land there via
    // createDepositInvoiceForQuote, offline cash/check via
    // POST /invoices/:id/record-payment). quote.deposit_amount is not
    // evidence of collection — admins set it as the *requested* deposit
    // when building a quote, so trusting it let quote #215 pay $924.09
    // against a $1,848.17 order and be booked as settled (2026-10-13).
    const invRes = await pool.query(
      'SELECT id, payments FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
      [quoteId],
    );
    let collected = 0;
    if (invRes.rows.length > 0) {
      const raw = invRes.rows[0].payments;
      const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw || '[]') : []);
      collected = +list.reduce((sum, p) => sum + (Number(p.amount) || 0), 0).toFixed(2);
    }
    const requested = parseFloat(quote.deposit_amount || 0);
    if (requested > collected) {
      console.warn(
        `[balance-checkout] Quote #${quoteId}: deposit_amount $${requested.toFixed(2)} exceeds ` +
        `recorded payments $${collected.toFixed(2)} — billing against recorded payments. ` +
        `If a deposit was taken offline, record it on the invoice first.`,
      );
    }
    const balanceDue = +(total - collected).toFixed(2);

    if (balanceDue <= 0) {
      return res.status(400).json({ error: 'No balance due — already paid in full' });
    }

    const balanceAmountCents = Math.round(balanceDue * 100);

    const stripe = getStripe();
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `Balance - ${quote.product_name || 'Custom Printing Order'}`,
              description: `Remaining balance for Quote #${quote.id}. Customer: ${quote.customer_name || 'N/A'}`,
            },
            unit_amount: balanceAmountCents,
          },
          quantity: 1,
        },
        cardFeeLineItem(cardFeeCents(balanceAmountCents / 100)),
      ],
      mode: 'payment',
      success_url: `${domain}/payment/success?quote=${quoteId}&session_id={CHECKOUT_SESSION_ID}&type=balance`,
      cancel_url: `${domain}/payment/cancel?quote=${quoteId}`,
      customer_email: quote.customer_email || undefined,
      metadata: {
        quoteId: String(quote.id),
        customerName: quote.customer_name || '',
        type: 'balance',
        card_fee_cents: String(cardFeeCents(balanceAmountCents / 100)),
      },
    });

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
});

// POST /create-store-checkout - Franchise store buyer checkout.
//
// Public — a buyer (not the store owner) POSTs to this. We validate the
// product is currently sellable, then create a Stripe Checkout Session
// with metadata.store_id + store_product_id so the webhook can route
// the completion to captureStoreOrder().
//
// Body: {
//   store_slug: string,
//   product_slug: string,
//   qty: number,               // default 1
//   variant?: object,          // e.g. { size: "L", color: "Black" }
//   buyer_email?: string,
//   success_url?: string,      // frontend post-purchase redirect
//   cancel_url?: string,
// }
router.post('/create-store-checkout', webstoreShopOpen, async (req, res, next) => {
  try {
    const {
      store_slug, product_slug, qty: qtyRaw, variant,
      buyer_email, success_url, cancel_url, promo_code,
    } = req.body ?? {};

    if (!store_slug || !product_slug) {
      return res.status(400).json({ error: 'store_slug + product_slug required' });
    }
    const qty = Math.min(Math.max(parseInt(String(qtyRaw ?? '1'), 10), 1), 100);

    // Load product + store, enforce currently-sellable + validate window.
    // store_slug in the request payload may be either the store's slug
    // or its subdomain — accept either so a request coming from
    // <sub>.tshirtbrothers.com works without special-casing.
    const q = await pool.query(
      `SELECT sp.id AS product_id, sp.store_id, sp.title, sp.slug, sp.cover_image,
              sp.retail_price_cents, sp.is_active, sp.campaign_ref,
              sp.opens_at, sp.closes_at,
              s.brand_json,
              s.stripe_account_id, s.stripe_charges_enabled, s.stripe_payouts_enabled,
              s.name AS store_name, s.slug AS store_slug, s.fulfillment_mode,
              s.pickup_location_json,
              p.weight_oz
         FROM store_products sp
         JOIN stores s ON s.id = sp.store_id
         LEFT JOIN products p ON p.ss_id = sp.tsb_blank_ss_id
        WHERE s.status = 'active'
          AND (s.slug = $1 OR lower(s.subdomain) = lower($1))
          AND sp.slug = $2`,
      [store_slug, product_slug],
    );
    const product = q.rows[0];
    if (!product) return res.status(404).json({ error: 'Product not found' });
    // Demo showroom stores are browsable but never sellable.
    if (product.brand_json?.demo) {
      return res.status(410).json({ error: 'This is a sample store — contact us to launch one for your organization.' });
    }
    if (!product.is_active) return res.status(410).json({ error: 'Product not currently for sale' });
    const now = new Date();
    if (product.opens_at && now < new Date(product.opens_at)) {
      return res.status(410).json({ error: 'Product not yet on sale' });
    }
    if (product.closes_at && now >= new Date(product.closes_at)) {
      return res.status(410).json({ error: 'Product sale has closed' });
    }

    const stripe = getStripe();
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';

    const variantSummary = variant && typeof variant === 'object'
      ? Object.entries(variant).map(([k, v]) => `${k}: ${v}`).join(', ')
      : null;

    // ── Upsells ─────────────────────────────────────────────────────────
    // Up to two cheaper companions from the same store (same collection
    // first) offered as Stripe optional_items under the order summary.
    // optional_items needs real Price objects, so each upsell product
    // caches a Stripe Price (re-minted when its retail changes).
    let upsells = [];
    try {
      const { rows: candidates } = await pool.query(
        `SELECT sp.id, sp.title, sp.cover_image, sp.retail_price_cents,
                sp.stripe_price_id, sp.stripe_price_cents
           FROM store_products sp
          WHERE sp.store_id = $1 AND sp.is_active AND sp.id <> $2
            AND sp.retail_price_cents < $3
          ORDER BY (sp.campaign_ref IS NOT DISTINCT FROM $4) DESC,
                   sp.retail_price_cents ASC
          LIMIT 2`,
        [product.store_id, product.product_id, product.retail_price_cents,
         product.campaign_ref ?? null],
      );
      for (const u of candidates) {
        let priceId = u.stripe_price_id;
        if (!priceId || u.stripe_price_cents !== u.retail_price_cents) {
          const price = await stripe.prices.create({
            unit_amount: u.retail_price_cents,
            currency: 'usd',
            // product_data on prices.create only accepts name/metadata —
            // the image must be set on the Product object afterwards so
            // the upsell card renders a photo instead of a bare title.
            product_data: { name: u.title },
          });
          if (u.cover_image) {
            try {
              await stripe.products.update(String(price.product), { images: [u.cover_image] });
            } catch (imgErr) {
              console.error('[create-store-checkout] upsell image attach failed:', imgErr.message);
            }
          }
          priceId = price.id;
          await pool.query(
            `UPDATE store_products SET stripe_price_id = $1, stripe_price_cents = $2 WHERE id = $3`,
            [priceId, u.retail_price_cents, u.id],
          );
        }
        upsells.push({ store_product_id: u.id, price_id: priceId });
      }
    } catch (err) {
      console.error('[create-store-checkout] upsell prep failed (continuing without):', err.message);
      upsells = [];
    }

    // Weight-based shipping: parcel weight from the blank's S&S weight
    // (backfilled into products.weight_oz) × qty + packaging, mapped to
    // a rate tier. Pickup-capable stores also offer a free pickup option.
    //
    // Faster speeds bundle a production rush surcharge priced exactly
    // like the TSB quote engine (instant_quote_settings): each day
    // earlier than standard_turnaround adds rush_surcharge_pct of the
    // shirt line; same-day production charges same_day_rush_pct.
    // Delivery estimates include production days, not just transit —
    // the customer's clock starts at checkout, so ours must too. Rush
    // revenue rides in the shipping amount, which captureStoreOrder
    // routes to TSB earnings — the fundraiser split on the garment
    // retail is untouched.
    let rushCfg = { pct: 0.05, sameDayPct: 0.75, stdDays: 10, rushDays: 2 };
    try {
      const { rows: cfgRows } = await pool.query(
        `SELECT rush_surcharge_pct, same_day_rush_pct, standard_turnaround, rush_turnaround
           FROM instant_quote_settings WHERE id = 1`,
      );
      if (cfgRows[0]) {
        rushCfg = {
          pct: Number(cfgRows[0].rush_surcharge_pct) || 0.05,
          sameDayPct: Number(cfgRows[0].same_day_rush_pct) || 0.75,
          stdDays: Number(cfgRows[0].standard_turnaround) || 10,
          rushDays: Number(cfgRows[0].rush_turnaround) || 2,
        };
      }
    } catch (err) {
      console.error('[create-store-checkout] rush settings load failed (using defaults):', err.message);
    }
    const upchargeCents = sizeUpchargeCents(variant && typeof variant === 'object' ? variant.size : null);
    const lineRetailCents = (product.retail_price_cents + upchargeCents) * qty;
    const rushPriorityCents = Math.round(lineRetailCents * rushCfg.pct * Math.max(0, rushCfg.stdDays - rushCfg.rushDays));
    const sameDayRushCents = Math.round(lineRetailCents * rushCfg.sameDayPct);

    // Promo code (store-scoped) — validated before shipping is priced so a
    // free_shipping code can zero the cheapest option.
    let promo;
    try {
      promo = await storePromoForCheckout(stripe, product.store_id, promo_code, {
        subtotalCents: lineRetailCents,
        buyerEmail: buyer_email ?? null,
      });
    } catch (err) {
      if (err instanceof BackofficeError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    // A store that has configured its own shipping rules uses them; one
    // that never opened that screen keeps the weight-tier behaviour below.
    const ruleOptions = await buildShippingOptions(product.store_id, {
      subtotalCents: lineRetailCents,
      itemCount: qty,
      freeShipping: promo.freeShipping,
    });

    const totalOz = parcelOunces([{ weightOz: product.weight_oz, qty }]);
    const tier = tierForOunces(totalOz);
    const shippingOptions = [];
    if (ruleOptions) {
      shippingOptions.push(...ruleOptions);
    } else if (product.fulfillment_mode !== 'pickup_only') {
      const speeds = [
        {
          // A free_shipping code covers the standard service only — it
          // should not also buy the shopper free overnight air.
          cents: promo.freeShipping ? 0 : tier.ground,
          label: promo.freeShipping
            ? 'Standard — USPS Ground (free with your code)'
            : 'Standard — USPS Ground',
          minDays: rushCfg.stdDays + 3, maxDays: rushCfg.stdDays + 7,
        },
        {
          cents: tier.priority + rushPriorityCents,
          label: `Rush — prints in ${rushCfg.rushDays} business days, ships USPS Priority`,
          minDays: rushCfg.rushDays + 2, maxDays: rushCfg.rushDays + 3,
        },
        {
          cents: tier.overnight + sameDayRushCents,
          label: 'Next Day — same-day print, UPS Next Day Air',
          minDays: 1, maxDays: 2,
        },
      ];
      for (const choice of speeds) {
        shippingOptions.push({
          shipping_rate_data: {
            type: 'fixed_amount',
            fixed_amount: { amount: choice.cents, currency: 'usd' },
            display_name: choice.label,
            delivery_estimate: {
              minimum: { unit: 'business_day', value: choice.minDays },
              maximum: { unit: 'business_day', value: choice.maxDays },
            },
          },
        });
      }
    }
    // Configured rules already say whether pickup is offered (rule_type
    // 'pickup'), so this default only applies to the weight-tier path.
    if (!ruleOptions
        && (product.fulfillment_mode === 'pickup_only' || product.fulfillment_mode === 'both')) {
      shippingOptions.push({
        shipping_rate_data: {
          type: 'fixed_amount',
          fixed_amount: { amount: 0, currency: 'usd' },
          display_name: pickupLabel(product.pickup_location_json),
        },
      });
    }

    // Destination charge when the store is connected and payable: Stripe
    // moves their share at charge time instead of TSB holding it for the
    // monthly ACH run. Returns null for every store that isn't, which is
    // all of them until one completes onboarding — so this is inert.
    //
    // The share is computed with the SAME function the capture webhook uses,
    // so what Stripe transfers and what the order records can't disagree.
    const connectShare = computeLineSplit({
      retail_cents: product.retail_price_cents + upchargeCents,
      qty,
      fee_config: product.fee_config_json,
      store_product_id: product.product_id,
    }).store_earnings_cents;
    const connect = checkoutConnectParams(product, {
      grossCents: lineRetailCents,
      storeShareCents: Math.max(0, connectShare - (promo.discounts ? Number(promo.metadata.promo_amount_off || 0) : 0)),
    });

    const sessionParams = {
      payment_method_types: ['card'],
      ...(connect ? { payment_intent_data: connect.payment_intent_data } : {}),
      // NOT allow_promotion_codes — that switch is account-wide and let any
      // store's code work at any other store's checkout. Store codes come
      // in as `promo_code` and are validated against this store_id.
      ...(promo.discounts ? { discounts: promo.discounts } : {}),
      shipping_address_collection: { allowed_countries: ['US'] },
      shipping_options: shippingOptions,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `${product.title}${variantSummary ? ` (${variantSummary})` : ''}`,
              description: `From ${product.store_name}`,
              ...(product.cover_image ? { images: [product.cover_image] } : {}),
            },
            unit_amount: product.retail_price_cents + upchargeCents,
          },
          quantity: qty,
        },
      ],
      mode: 'payment',
      customer_email: buyer_email || undefined,
      success_url: success_url
        ? `${success_url}${success_url.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`
        : `${domain}/store/${store_slug}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancel_url || `${domain}/store/${store_slug}/product/${product_slug}`,
      // Stripe metadata values must be strings ≤ 500 chars.
      metadata: {
        store_id: String(product.store_id),
        store_slug,
        store_product_id: String(product.product_id),
        product_slug,
        qty: String(qty),
        ...promo.metadata,
        ...(connect ? connect.metadata : {}),
        ...(variant ? { variant: JSON.stringify(variant).slice(0, 500) } : {}),
        ...(upsells.length
          ? { upsell_map: JSON.stringify(Object.fromEntries(upsells.map((u) => [u.price_id, u.store_product_id]))).slice(0, 500) }
          : {}),
      },
    };

    // optional_items (Stripe's native checkout upsell) needs a newer API
    // version than the SDK default. Try with it; if the account/API
    // rejects the parameter or version, retry as a plain session.
    let session;
    if (upsells.length) {
      try {
        session = await stripe.checkout.sessions.create(
          {
            ...sessionParams,
            optional_items: upsells.map((u) => ({
              price: u.price_id,
              quantity: 1,
              adjustable_quantity: { enabled: true, maximum: 10 },
            })),
          },
          { apiVersion: '2025-03-31.basil' },
        );
      } catch (err) {
        console.error('[create-store-checkout] optional_items unsupported, retrying without:', err.message);
      }
    }
    if (!session) session = await stripe.checkout.sessions.create(sessionParams);

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
});

// POST /create-store-cart-checkout — multi-item buyer checkout.
//
// The single-product sibling above sells exactly one line, so a parent
// buying a youth tee AND an adult tee checked out twice and paid shipping
// twice (Sensory Seasons, 2026-10-02). This takes the whole cart, prices
// every line server-side, charges ONE weight-based shipping rate for the
// combined parcel, and writes the lines into metadata for the webhook.
//
// Body: {
//   store_slug: string,
//   items: [{ product_slug, qty, variant? }],   // 1..10 lines
//   buyer_email?, success_url?, cancel_url?
// }
router.post('/create-store-cart-checkout', webstoreShopOpen, async (req, res, next) => {
  try {
    const { store_slug, items, buyer_email, success_url, cancel_url, promo_code } = req.body ?? {};
    if (!store_slug || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'store_slug + items required' });
    }
    // 10 lines keeps metadata.items inside Stripe's 500-char value cap.
    if (items.length > 10) {
      return res.status(400).json({ error: 'Too many different items — please check out in two orders.' });
    }

    const { rows: storeRows } = await pool.query(
      `SELECT id, name, slug, brand_json, fulfillment_mode, pickup_location_json,
              stripe_account_id, stripe_charges_enabled, stripe_payouts_enabled
         FROM stores
        WHERE status = 'active' AND (slug = $1 OR lower(subdomain) = lower($1))`,
      [store_slug],
    );
    const store = storeRows[0];
    if (!store) return res.status(404).json({ error: 'Store not found' });
    if (store.brand_json?.demo) {
      return res.status(410).json({ error: 'This is a sample store — contact us to launch one for your organization.' });
    }

    const now = new Date();
    const priced = [];
    for (const raw of items) {
      const productSlug = String(raw?.product_slug ?? '');
      if (!productSlug) return res.status(400).json({ error: 'Each item needs a product_slug' });
      const qty = Math.min(Math.max(parseInt(String(raw?.qty ?? '1'), 10) || 1, 1), 100);
      const variant = raw?.variant && typeof raw.variant === 'object' ? raw.variant : null;

      const { rows } = await pool.query(
        `SELECT sp.id AS product_id, sp.title, sp.slug, sp.cover_image,
                sp.retail_price_cents, sp.is_active, sp.opens_at, sp.closes_at,
                p.weight_oz
           FROM store_products sp
           LEFT JOIN products p ON p.ss_id = sp.tsb_blank_ss_id
          WHERE sp.store_id = $1 AND sp.slug = $2`,
        [store.id, productSlug],
      );
      const product = rows[0];
      if (!product) return res.status(404).json({ error: `Product not found: ${productSlug}` });
      if (!product.is_active) return res.status(410).json({ error: `${product.title} is not currently for sale` });
      if (product.opens_at && now < new Date(product.opens_at)) {
        return res.status(410).json({ error: `${product.title} is not yet on sale` });
      }
      if (product.closes_at && now >= new Date(product.closes_at)) {
        return res.status(410).json({ error: `${product.title} has closed` });
      }
      priced.push({ product, qty, variant, upcharge: sizeUpchargeCents(variant?.size ?? null) });
    }

    // One parcel, one shipping charge — the whole point of a cart.
    const subtotalCents = priced.reduce(
      (s, l) => s + (l.product.retail_price_cents + l.upcharge) * l.qty, 0,
    );
    let rushCfg = { pct: 0.05, sameDayPct: 0.75, stdDays: 10, rushDays: 2 };
    try {
      const { rows: cfgRows } = await pool.query(
        `SELECT rush_surcharge_pct, same_day_rush_pct, standard_turnaround, rush_turnaround
           FROM instant_quote_settings WHERE id = 1`,
      );
      if (cfgRows[0]) {
        rushCfg = {
          pct: Number(cfgRows[0].rush_surcharge_pct) || 0.05,
          sameDayPct: Number(cfgRows[0].same_day_rush_pct) || 0.75,
          stdDays: Number(cfgRows[0].standard_turnaround) || 10,
          rushDays: Number(cfgRows[0].rush_turnaround) || 2,
        };
      }
    } catch (err) {
      console.error('[create-store-cart-checkout] rush settings load failed (using defaults):', err.message);
    }
    const rushPriorityCents = Math.round(subtotalCents * rushCfg.pct * Math.max(0, rushCfg.stdDays - rushCfg.rushDays));
    const sameDayRushCents = Math.round(subtotalCents * rushCfg.sameDayPct);

    const stripe = getStripe();

    // Store-scoped promo code — see storePromoForCheckout. Validated
    // before shipping so a free_shipping code can zero the cheapest option.
    let promo;
    try {
      promo = await storePromoForCheckout(stripe, store.id, promo_code, {
        subtotalCents,
        buyerEmail: buyer_email ?? null,
      });
    } catch (err) {
      if (err instanceof BackofficeError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    const itemCount = priced.reduce((n, l) => n + l.qty, 0);
    const ruleOptions = await buildShippingOptions(store.id, {
      subtotalCents, itemCount, freeShipping: promo.freeShipping,
    });

    const totalOz = parcelOunces(priced.map((l) => ({ weightOz: l.product.weight_oz, qty: l.qty })));
    const tier = tierForOunces(totalOz);
    const shippingOptions = [];
    if (ruleOptions) {
      shippingOptions.push(...ruleOptions);
    } else if (store.fulfillment_mode !== 'pickup_only') {
      const speeds = [
        {
          cents: promo.freeShipping ? 0 : tier.ground,
          label: promo.freeShipping
            ? 'Standard — USPS Ground (free with your code)'
            : 'Standard — USPS Ground',
          minDays: rushCfg.stdDays + 3, maxDays: rushCfg.stdDays + 7,
        },
        {
          cents: tier.priority + rushPriorityCents,
          label: `Rush — prints in ${rushCfg.rushDays} business days, ships USPS Priority`,
          minDays: rushCfg.rushDays + 2, maxDays: rushCfg.rushDays + 3,
        },
        { cents: tier.overnight + sameDayRushCents, label: 'Next Day — same-day print, UPS Next Day Air', minDays: 1, maxDays: 2 },
      ];
      for (const choice of speeds) {
        shippingOptions.push({
          shipping_rate_data: {
            type: 'fixed_amount',
            fixed_amount: { amount: choice.cents, currency: 'usd' },
            display_name: choice.label,
            delivery_estimate: {
              minimum: { unit: 'business_day', value: choice.minDays },
              maximum: { unit: 'business_day', value: choice.maxDays },
            },
          },
        });
      }
    }
    if (!ruleOptions
        && (store.fulfillment_mode === 'pickup_only' || store.fulfillment_mode === 'both')) {
      shippingOptions.push({
        shipping_rate_data: {
          type: 'fixed_amount',
          fixed_amount: { amount: 0, currency: 'usd' },
          display_name: pickupLabel(store.pickup_location_json),
        },
      });
    }

    // Compact so 10 lines fit the 500-char metadata value: p=product id,
    // q=qty, v=variant. captureStoreOrder reads this shape.
    const metaItems = JSON.stringify(priced.map((l) => ({
      p: l.product.product_id,
      q: l.qty,
      ...(l.variant ? { v: l.variant } : {}),
    })));
    if (metaItems.length > 490) {
      return res.status(400).json({ error: 'Too many different items — please check out in two orders.' });
    }

    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    // Same destination-charge treatment as the single-product path. The
    // partner's share is the sum of each line's split under the agreement
    // frozen on its product.
    let cartShare = 0;
    for (const l of priced) {
      const { rows: agr } = await pool.query(
        `SELECT sa.fee_config_json f FROM store_products sp
           JOIN store_agreements sa ON sa.id = sp.active_agreement_id
          WHERE sp.id = $1`, [l.product.product_id]);
      if (!agr[0]) continue;
      cartShare += computeLineSplit({
        retail_cents: l.product.retail_price_cents + l.upcharge,
        qty: l.qty,
        fee_config: agr[0].f,
        store_product_id: l.product.product_id,
      }).store_earnings_cents;
    }
    const connect = checkoutConnectParams(store, {
      grossCents: subtotalCents,
      storeShareCents: cartShare,
    });

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      ...(connect ? { payment_intent_data: connect.payment_intent_data } : {}),
      // Store-scoped codes only — see storePromoForCheckout.
      ...(promo.discounts ? { discounts: promo.discounts } : {}),
      shipping_address_collection: { allowed_countries: ['US'] },
      shipping_options: shippingOptions,
      line_items: priced.map((l) => {
        const variantSummary = l.variant
          ? Object.entries(l.variant).filter(([k]) => k !== 'fulfillment').map(([k, v]) => `${k}: ${v}`).join(', ')
          : '';
        return {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `${l.product.title}${variantSummary ? ` (${variantSummary})` : ''}`,
              description: `From ${store.name}`,
              ...(l.product.cover_image ? { images: [l.product.cover_image] } : {}),
            },
            unit_amount: l.product.retail_price_cents + l.upcharge,
          },
          quantity: l.qty,
        };
      }),
      mode: 'payment',
      customer_email: buyer_email || undefined,
      success_url: success_url
        ? `${success_url}${success_url.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`
        : `${domain}/stores/${store.slug}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancel_url || `${domain}/stores/${store.slug}/cart`,
      metadata: {
        store_id: String(store.id),
        store_slug: store.slug,
        // The webhook routes on store_id; `items` is what makes it a cart.
        items: metaItems,
        // First line doubles as the legacy single-product fields so any
        // older consumer of this metadata still sees a valid order.
        store_product_id: String(priced[0].product.product_id),
        qty: String(priced[0].qty),
        ...promo.metadata,
        ...(connect ? connect.metadata : {}),
      },
    });

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    next(err);
  }
});

// Process a checkout.session.completed event: update the quote/invoice and
// fire off receipts. Runs after we've already 200'd Stripe so a slow Resend or
// Twilio call can't blow the webhook's HTTP timeout.
async function handleCheckoutSessionCompleted(session) {
  const quoteId = session.metadata?.quoteId;
  const invoiceId = session.metadata?.invoice_id;
  const storeId = session.metadata?.store_id;
  const jdsSku = session.metadata?.jds_sku;
  const cgcOrderId = session.metadata?.cgc_order_id;
  const apcOrderId = session.metadata?.apc_order_id;
  const paymentType = session.metadata?.type || session.metadata?.payment_type || 'deposit';
  // Card-surcharge sessions carry the fee in metadata; every amount we
  // record against a quote or invoice is the session total MINUS this fee
  // (the fee is TSB revenue offsetting Stripe's cut, not customer credit).
  const feeCents = parseInt(session.metadata?.card_fee_cents || '0', 10) || 0;
  const netTotalCents = (session.amount_total || 0) - feeCents;

  // Custom Gift Club purchase (routes/cgc.js). The pending cgc_orders row
  // and its items were written at session creation; flip it to paid and
  // attach customer/shipping details. The status guard keeps webhook
  // retries idempotent.
  if (cgcOrderId) {
    try {
      await pool.query(
        `UPDATE cgc_orders SET
           status = 'paid',
           customer_email = COALESCE($2, customer_email),
           customer_name = $3,
           shipping_address = $4,
           shipping_cents = $5,
           total_cents = $6,
           updated_at = NOW()
         WHERE id = $1 AND stripe_session_id = $7 AND status = 'pending'`,
        [
          parseInt(cgcOrderId, 10),
          session.customer_details?.email || null,
          session.customer_details?.name || session.shipping_details?.name || null,
          session.shipping_details?.address
            ? JSON.stringify(session.shipping_details.address) : null,
          session.total_details?.amount_shipping ?? 0,
          session.amount_total ?? 0,
          session.id,
        ],
      );
    } catch (err) {
      console.error('[Stripe Webhook] CGC order capture failed:', err);
    }
    return;
  }

  // All Print Club purchase (routes/apc.js). Same pattern as CGC above:
  // flip the pending row, then auto-submit to 4over (fire-and-forget — a
  // supplier hiccup must never fail the webhook; failures are recorded on
  // the order for the admin).
  if (apcOrderId) {
    const orderId = parseInt(apcOrderId, 10);
    try {
      await pool.query(
        `UPDATE apc_orders SET
           status = 'paid',
           customer_email = COALESCE($2, customer_email),
           customer_name = $3,
           shipping_address = $4,
           shipping_cents = $5,
           total_cents = $6,
           updated_at = NOW()
         WHERE id = $1 AND stripe_session_id = $7 AND status = 'pending'`,
        [
          orderId,
          session.customer_details?.email || null,
          session.customer_details?.name || session.shipping_details?.name || null,
          session.shipping_details?.address
            ? JSON.stringify(session.shipping_details.address) : null,
          session.total_details?.amount_shipping ?? 0,
          session.amount_total ?? 0,
          session.id,
        ],
      );
      const { submitPaidOrderToFourOver } = await import('../services/apcCatalog.js');
      submitPaidOrderToFourOver(orderId)
        .catch((err) => console.error('[Stripe Webhook] APC 4over submit failed:', err));
    } catch (err) {
      console.error('[Stripe Webhook] APC order capture failed:', err);
    }
    return;
  }

  // JDS gifts-store purchase (routes/jdsStore.js). Record the order for
  // manual fulfillment on jdsindustries.com; idempotent on session id so
  // Stripe webhook retries can't double-log.
  if (jdsSku) {
    try {
      await pool.query(
        `INSERT INTO jds_orders
           (stripe_session_id, sku, product_name, qty, unit_price_cents,
            shipping_cents, total_cents, customer_email, customer_name,
            shipping_address, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'paid')
         ON CONFLICT (stripe_session_id) DO NOTHING`,
        [
          session.id, jdsSku,
          session.metadata?.jds_product_name || null,
          parseInt(session.metadata?.qty || '1', 10) || 1,
          parseInt(session.metadata?.unit_price_cents || '0', 10) || 0,
          session.total_details?.amount_shipping ?? 0,
          session.amount_total ?? 0,
          session.customer_details?.email || null,
          session.customer_details?.name || session.shipping_details?.name || null,
          session.shipping_details?.address
            ? JSON.stringify(session.shipping_details.address) : null,
        ],
      );
    } catch (err) {
      console.error('[Stripe Webhook] JDS order capture failed:', err);
    }
    return;
  }

  // Franchise-store checkout: distinct metadata shape from quote/invoice
  // flows. Route to the store capture pipeline (which handles idempotency,
  // ledger credit, and the outbound order.created webhook) and return —
  // franchise sessions never hit the quote/invoice branches below.
  if (storeId) {
    try {
      await captureStoreOrder(session);
    } catch (err) {
      console.error('[Stripe Webhook] store capture failed:', err);
    }
    return;
  }

  // Invoice payment: separate metadata shape from the quote flow. The
  // checkout session is created in routes/invoices.js with metadata
  // { invoice_id, payment_type }. Without this branch the webhook would
  // silently drop the event and the invoice would stay at amount_paid=0
  // even after a successful charge.
  if (invoiceId) {
    try {
      // The session may include a card-processing-fee line; credit the
      // invoice only for the invoice portion so the fee never shows as an
      // overpayment against the invoice total.
      const amount = netTotalCents / 100;
      const updated = await applyPaymentToInvoice({
        invoiceId: parseInt(invoiceId, 10),
        amount,
        paymentIntentId: session.payment_intent || null,
        cardFee: feeCents / 100,
        note: feeCents > 0 ? `+ $${(feeCents / 100).toFixed(2)} card processing fee collected` : null,
      });
      if (updated) {
        console.log('[Stripe] Invoice #' + invoiceId + ' payment recorded: $' + amount + ' (' + paymentType + ')');
      }
    } catch (err) {
      console.error('[Stripe Webhook] invoice update failed:', err);
    }
  }

  if (quoteId) {
    try {
      if (paymentType === 'balance') {
        // balance_paid_at IS NULL makes webhook and success-page fallback
        // mutually exclusive (the fallback already guards) — whichever runs
        // first does the bookkeeping AND the paid-in-full notifications.
        //
        // Credit only what cleared. This used to set
        // deposit_amount = estimated_price and stamp balance_paid_at
        // unconditionally, so a short charge through the balance route
        // marked the whole order settled (quotes #215/#221, 2026-10-13).
        // createPaidInvoiceForQuote is the arbiter: if the invoice still
        // shows a balance, the quote stays unsettled and the customer gets
        // no paid-in-full confirmation.
        const result = await pool.query(
          `UPDATE quotes SET
            deposit_amount = LEAST(estimated_price, COALESCE(deposit_amount, 0) + $2),
            ${UNARCHIVE_ON_PAYMENT}
          WHERE id = $1 AND balance_paid_at IS NULL
          RETURNING *`,
          [quoteId, netTotalCents / 100]
        );
        if (result.rows.length > 0) {
          const quote = result.rows[0];
          console.log('[Stripe] Quote #' + quoteId + ' balance payment: $' + (netTotalCents / 100));
          const invoice = await createPaidInvoiceForQuote(quote, netTotalCents, session.id, feeCents);
          const settled = invoice ? Number(invoice.amount_due) <= 0 : false;
          if (!settled) {
            const owed = invoice ? Number(invoice.amount_due).toFixed(2) : '?';
            console.warn(
              `[Stripe] Quote #${quoteId} balance route charged $${(netTotalCents / 100).toFixed(2)} ` +
              `but $${owed} is still due — leaving the quote unsettled`,
            );
            sendPushToAdmins({
              title: 'Partial payment ⚠️',
              body: `Quote #${quoteId} — $${(session.amount_total / 100).toFixed(2)} from ${quote.customer_name || 'customer'}. Still owes $${owed}.`,
              data: { type: 'payment', id: quote.id },
            }).catch(() => {});
          } else {
            await pool.query(
              'UPDATE quotes SET balance_paid_at = COALESCE(balance_paid_at, NOW()) WHERE id = $1',
              [quoteId],
            );
            sendBalancePaidConfirmation(quote, quoteLang(quote)).catch(() => {});
            sendBalancePaidToAdmin(quote, session.amount_total / 100).catch(() => {});
            sendPushToAdmins({
              title: 'Balance paid 💰',
              body: `Quote #${quoteId} — $${(session.amount_total / 100).toFixed(2)} from ${quote.customer_name || 'customer'}. Paid in full.`,
              data: { type: 'payment', id: quote.id },
            }).catch(() => {});
          }
        }
      } else if (paymentType === 'full') {
        // Full payment from the choice screen — accept the quote AND
        // mark the balance paid in one shot, then create the paid
        // invoice + send all notifications (admin + customer receipt).
        const newToken = crypto.randomBytes(32).toString('hex');
        const result = await pool.query(
          `UPDATE quotes SET
            status = 'accepted',
            accepted_at = COALESCE(accepted_at, NOW()),
            deposit_amount = estimated_price,
            balance_paid_at = NOW(),
            accept_token = COALESCE(accept_token, $2),
            ${UNARCHIVE_ON_PAYMENT}
          WHERE id = $1
          RETURNING *`,
          [quoteId, newToken],
        );
        if (result.rows.length > 0) {
          const quote = result.rows[0];
          console.log('[Stripe] Quote #' + quoteId + ' paid in full: $' + (netTotalCents / 100));
          await createPaidInvoiceForQuote(quote, netTotalCents, session.id, feeCents);
          sendQuoteAcceptedNotification(quote).catch(() => {});
          smsQuoteAcceptedToAdmin(quote).catch(() => {});
          sendPushToAdmins({
            title: 'Quote paid in full 💰',
            body: `Quote #${quoteId} — $${(session.amount_total / 100).toFixed(2)} from ${quote.customer_name || 'customer'}. Work can begin.`,
            data: { type: 'payment', id: quote.id },
          }).catch(() => {});
        }
      } else {
        // Backfill accept_token for orders that went through the instant-quote
        // /lock-in path (which never generates one) so the deposit receipt's
        // balance-payment link is uniquely tied to this customer's order.
        const newToken = crypto.randomBytes(32).toString('hex');
        const result = await pool.query(
          `UPDATE quotes SET
            status = 'accepted',
            accepted_at = NOW(),
            deposit_amount = $1,
            accept_token = COALESCE(accept_token, $3),
            ${UNARCHIVE_ON_PAYMENT}
          WHERE id = $2
          RETURNING *`,
          [netTotalCents / 100, quoteId, newToken]
        );
        if (result.rows.length > 0) {
          const quote = result.rows[0];
          console.log('[Stripe] Quote #' + quoteId + ' deposit paid: $' + (netTotalCents / 100));
          await createDepositInvoiceForQuote(quote, netTotalCents, session.id, feeCents);
          sendQuoteAcceptedNotification(quote).catch(() => {});
          sendDepositReceiptToCustomer(quote).catch(() => {});
          smsQuoteAcceptedToAdmin(quote).catch(() => {});
          sendPushToAdmins({
            title: 'Deposit paid 💰',
            body: `Quote #${quoteId} — $${(session.amount_total / 100).toFixed(2)} deposit from ${quote.customer_name || 'customer'}. Mockup is next.`,
            data: { type: 'payment', id: quote.id },
          }).catch(() => {});
          // Deposit paid IS the starting gun: work begins, and the first
          // piece of that work is the mockup. Both sides get told what
          // happens next, not just that money moved. Applied on both
          // confirmation paths — the webhook and the success-page fallback —
          // whose UPDATEs are mutually exclusive, so this cannot double-send.
          smsDepositReceivedToCustomer(quote).catch(() => {});
          smsDepositPaidToAdmin(quote).catch(() => {});
        }
      }
    } catch (err) {
      console.error('[Stripe Webhook] DB update failed:', err);
    }
  }

  // Embroidery digitization fee ($25) — the gate on the embroidery quote
  // path. Payment flips the request to 'paid', spawns a row in the admin
  // digitizing tracker (embroidery_jobs) so the shop works in the tool it
  // already has, and emails both sides. Same replay-safety posture as the
  // gang-sheet branch: only act when Stripe says paid, and the UPDATE's
  // status guard makes webhook replays no-ops.
  const embroideryRequestId = session.metadata?.embroideryRequestId;

  // 50% quote deposit (estimate-first flow, 2026-10-06): acceptance is the
  // deposit. It also covers the digitizing fee, so digitization_paid_at is
  // stamped here too and the digitizing job is spawned — the deposit is
  // what green-lights the work. Replay-safe via the deposit_paid_at guard.
  if (embroideryRequestId && session.metadata?.embroideryDeposit === '1') {
    if (session.payment_status && session.payment_status !== 'paid') return;
    try {
      const { rows } = await pool.query(
        `UPDATE embroidery_requests
           SET status = 'accepted', deposit_paid_at = NOW(),
               digitization_paid_at = COALESCE(digitization_paid_at, NOW()),
               updated_at = NOW()
         WHERE id = $1 AND deposit_paid_at IS NULL
         RETURNING *`,
        [embroideryRequestId],
      );
      if (!rows[0]) return; // replay, already handled
      const request = rows[0];
      if (!request.embroidery_job_id) {
        try {
          const job = await pool.query(
            `INSERT INTO embroidery_jobs (name, notes, source_image_url)
             VALUES ($1, $2, $3) RETURNING id`,
            [
              `Request #${request.id} — ${request.customer_name}`,
              `Deposit paid — digitize now. Size: ${request.desired_size}. Placement: ${request.placement}${request.placement_note ? ' (' + request.placement_note + ')' : ''}. Garment: ${request.garment_mode === 'own' ? 'customer-supplied' : request.garment_choice}.${request.notes ? ' Notes: ' + request.notes : ''}`,
              request.artwork_url,
            ],
          );
          await pool.query(
            'UPDATE embroidery_requests SET embroidery_job_id = $1, updated_at = NOW() WHERE id = $2',
            [job.rows[0].id, request.id],
          );
        } catch (e) {
          console.error('[Stripe Webhook] embroidery job spawn failed for request ' + request.id + ':', e.message);
        }
      }
      recordActivity({
        event: 'embroidery_deposit_paid',
        email: request.customer_email,
        data: { request_id: request.id, cents: request.deposit_cents },
      });
      import('../services/email.js')
        .then(({ sendEmbroideryPaidToAdmin }) => sendEmbroideryPaidToAdmin({ request }))
        .catch((e) => console.error('[Stripe Webhook] embroidery deposit email failed:', e.message));
    } catch (err) {
      console.error('[Stripe Webhook] embroidery deposit handling crashed for session ' + session.id + ':', err);
    }
    return;
  }

  if (embroideryRequestId) {
    if (session.payment_status && session.payment_status !== 'paid') return;
    try {
      const { rows } = await pool.query(
        `UPDATE embroidery_requests
           SET status = 'paid', digitization_paid_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'awaiting_payment'
         RETURNING *`,
        [embroideryRequestId],
      );
      if (!rows[0]) {
        const { rows: existing } = await pool.query(
          'SELECT id, status FROM embroidery_requests WHERE id = $1', [embroideryRequestId]);
        if (existing[0] && existing[0].status !== 'awaiting_payment') return; // replay, already handled
        console.error(`[Stripe Webhook] embroidery_request ${embroideryRequestId} missing — session ${session.id}; MONEY RECEIVED, investigate`);
        return;
      }
      const request = rows[0];

      // Spawn the digitizing job. Failure here must not eat the payment
      // record — the request is already marked paid above.
      try {
        const job = await pool.query(
          `INSERT INTO embroidery_jobs (name, notes, source_image_url)
           VALUES ($1, $2, $3) RETURNING id`,
          [
            `Request #${request.id} — ${request.customer_name}`,
            `Customer embroidery request. Size: ${request.desired_size}. Placement: ${request.placement}${request.placement_note ? ' (' + request.placement_note + ')' : ''}. Garment: ${request.garment_mode === 'own' ? 'customer-supplied' : request.garment_choice}.${request.notes ? ' Notes: ' + request.notes : ''}`,
            request.artwork_url,
          ],
        );
        await pool.query(
          'UPDATE embroidery_requests SET embroidery_job_id = $1, updated_at = NOW() WHERE id = $2',
          [job.rows[0].id, request.id],
        );
      } catch (e) {
        console.error('[Stripe Webhook] embroidery job spawn failed for request ' + request.id + ':', e.message);
      }

      recordActivity({
        event: 'embroidery_digitization_paid',
        email: request.customer_email,
        data: { request_id: request.id, cents: 2500 },
      });

      import('../services/email.js')
        .then(({ sendEmbroideryPaidToCustomer, sendEmbroideryPaidToAdmin }) => Promise.allSettled([
          sendEmbroideryPaidToCustomer({ request }),
          sendEmbroideryPaidToAdmin({ request }),
        ]))
        .then((results) => (results || []).forEach((r) => {
          if (r.status === 'rejected') console.error('[Stripe Webhook] embroidery email failed:', r.reason?.message);
        }))
        .catch((e) => console.error('[Stripe Webhook] embroidery email import failed:', e.message));
    } catch (err) {
      console.error('[Stripe Webhook] embroidery handling crashed for session ' + session.id + ':', err);
    }
    return;
  }

  const gangSheetOrderId = session.metadata?.gang_sheet_order_id;
  // Admin-sent quote/requote adjustments (send-quote endpoint) reuse the
  // gang_sheet_order_id metadata but must NOT run the normal paid
  // transition — the order is usually already paid. Add the amount to the
  // order total and leave a paper trail in admin_note. The session id in
  // the note doubles as the replay guard.
  if (gangSheetOrderId && session.metadata?.kind === 'adjustment') {
    if (session.payment_status && session.payment_status !== 'paid') return;
    try {
      const { rows } = await pool.query(
        'SELECT id, admin_note FROM gang_sheet_orders WHERE id = $1',
        [gangSheetOrderId],
      );
      if (!rows[0]) {
        console.error(`[Stripe Webhook] adjustment for missing gang_sheet_order ${gangSheetOrderId} — session ${session.id}; MONEY RECEIVED, investigate`);
        return;
      }
      if ((rows[0].admin_note || '').includes(session.id)) return; // replay
      const cents = session.amount_total || 0;
      const noteLine = `Adjustment $${(cents / 100).toFixed(2)} paid ${new Date().toISOString().slice(0, 10)} (${session.id})`;
      await pool.query(
        `UPDATE gang_sheet_orders
           SET price_cents = price_cents + $2,
               admin_note = COALESCE(admin_note || E'\n', '') || $3
         WHERE id = $1`,
        [gangSheetOrderId, cents, noteLine],
      );
      console.log(`[Stripe Webhook] gang_sheet_order ${gangSheetOrderId} adjustment of ${cents} cents recorded`);
    } catch (err) {
      console.error('[Stripe Webhook] gang sheet adjustment handling crashed for session ' + session.id + ':', err);
    }
    return;
  }
  if (gangSheetOrderId) {
    // Stripe fires checkout.session.completed even for sessions that end up
    // unpaid (e.g. async payment methods that later fail) — only ever mark
    // an order paid when Stripe itself says the session is paid.
    if (session.payment_status && session.payment_status !== 'paid') return;
    try {
      const { rows } = await pool.query(
        `UPDATE gang_sheet_orders
           SET status = 'paid', paid_at = now(),
               customer_email = COALESCE(customer_email, $2),
               customer_name = COALESCE(customer_name, $3)
         WHERE id = $1 AND status = 'pending_payment' RETURNING *`,
        [gangSheetOrderId, session.customer_details?.email || null, session.customer_details?.name || null],
      );
      if (rows[0]) {
        recordActivity({
          event: 'order_paid',
          email: rows[0].customer_email,
          data: { kind: 'gang_sheet', order_id: rows[0].id, cents: rows[0].price_cents + rows[0].shipping_cents },
        });
      }
      if (!rows[0]) {
        // Zero rows means either (a) this is a webhook replay of an event
        // we already processed — the order exists, is past pending_payment,
        // and is tied to this exact session — or (b) the order is genuinely
        // missing/mismatched while Stripe says money moved. Only (b) is the
        // "investigate now" emergency; (a) is expected and should log quietly.
        const { rows: existingRows } = await pool.query(
          'SELECT * FROM gang_sheet_orders WHERE id = $1',
          [gangSheetOrderId],
        );
        const existing = existingRows[0];
        if (existing && existing.status !== 'pending_payment' && existing.stripe_session_id === session.id) {
          console.log(`[Stripe Webhook] gang_sheet_order ${gangSheetOrderId} replay for already-processed order (session ${session.id})`);
          return;
        }
        console.error(`[Stripe Webhook] gang_sheet_order ${gangSheetOrderId} missing or not pending — session ${session.id}; MONEY RECEIVED, investigate`);
        sendGangSheetOrphanPaymentAlert({
          sessionId: session.id,
          orderId: gangSheetOrderId,
          amountCents: session.amount_total || 0,
        }).catch((e) => console.error('[Stripe Webhook] orphan-payment alert email failed:', e.message));
        return;
      }
      const order = rows[0];
      Promise.allSettled([
        sendGangSheetPaidToCustomer({ order }),
        sendGangSheetPaidToAdmin({ order }),
      ]).then((results) => results.forEach((r) => {
        if (r.status === 'rejected') console.error('[Stripe Webhook] gang sheet email failed:', r.reason?.message);
      }));
    } catch (err) {
      console.error('[Stripe Webhook] gang sheet order handling crashed for session ' + session.id + ':', err);
    }
    return;
  }

  if (!invoiceId && !quoteId) {
    console.warn('[Stripe Webhook] checkout.session.completed had no quoteId or invoice_id in metadata; session=' + session.id);
  }
}

// POST /webhook - Stripe webhook for payment confirmation.
//
// Stripe expects a 2xx response within seconds; if we wait on DB writes plus
// Resend plus Twilio before responding, slow upstreams cause webhook timeouts
// and the endpoint gets disabled. We verify the signature, ack immediately,
// then process the event asynchronously.
router.post('/webhook', (req, res) => {
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  // Stripe sends a Buffer (because index.js mounts express.raw on this path).
  // If something upstream JSON-parsed it instead, signature verification can
  // never succeed — log loudly so this misconfiguration doesn't hide.
  if (!Buffer.isBuffer(req.body)) {
    console.error('[Stripe Webhook] req.body is not a Buffer (type=' + typeof req.body + '). Raw body middleware is not running for this route.');
    return res.status(400).send('Webhook Error: raw body not available');
  }

  let event;
  if (endpointSecret) {
    if (!sig) {
      console.error('[Stripe Webhook] missing stripe-signature header');
      return res.status(400).send('Webhook Error: missing signature');
    }
    try {
      const stripe = getStripe();
      event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    } catch (err) {
      console.error('[Stripe Webhook] Signature verification failed:', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  } else if (process.env.NODE_ENV === 'production') {
    // Fail CLOSED in production. This branch used to accept unverified
    // events whenever the secret was missing, which meant a single absent
    // env var turned the endpoint into "anyone who can POST here can
    // fabricate a paid order" — on a path that credits partner ledgers and,
    // now, moves money to connected accounts.
    console.error('[Stripe Webhook] STRIPE_WEBHOOK_SECRET missing in production — refusing event');
    return res.status(500).send('Webhook not configured');
  } else {
    // Dev/staging only, and now explicitly only there.
    console.warn('[Stripe Webhook] STRIPE_WEBHOOK_SECRET not set; skipping signature verification');
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch (err) {
      console.error('[Stripe Webhook] failed to parse body:', err.message);
      return res.status(400).send('Webhook Error: invalid JSON');
    }
  }

  // Acknowledge Stripe immediately. Anything that throws after this point
  // would crash the response if we awaited it, so it goes to a queued
  // handler whose only job is to log on failure.
  res.json({ received: true });

  console.log('[Stripe Webhook] received event ' + event.type + ' (' + event.id + ')');

  if (event.type === 'checkout.session.completed') {
    setImmediate(() => {
      handleCheckoutSessionCompleted(event.data.object).catch((err) => {
        console.error('[Stripe Webhook] handler crashed for ' + event.id + ':', err);
      });
    });
  }

  // A refund in the Stripe dashboard used to change nothing here: the order
  // still read 'paid' and the partner was still credited their share of
  // money the buyer had got back, which the next payout run would have paid
  // out. Fires again on each additional partial refund, carrying the
  // cumulative total — applyStoreRefund works out what is new.
  if (event.type === 'charge.refunded') {
    setImmediate(() => {
      applyStoreRefund(event.data.object, { findSessionId: sessionIdForPaymentIntent })
        .catch((err) => {
          console.error('[Stripe Webhook] refund handler crashed for ' + event.id + ':', err);
        });
    });
  }

  // A partner finished (or failed) Stripe onboarding. Mirrored onto the
  // store so the dashboard can say whether they are payable without calling
  // Stripe on every render — and so checkout stops routing transfers if an
  // account ever loses its capabilities.
  if (event.type === 'account.updated') {
    setImmediate(() => {
      syncAccount(event.data.object).catch((err) => {
        console.error('[Stripe Webhook] account sync crashed for ' + event.id + ':', err);
      });
    });
  }
});

// A Charge knows its payment intent; store_orders are keyed by the checkout
// session id. Stripe has no direct charge → session link, so this is the
// hop between them.
async function sessionIdForPaymentIntent(paymentIntentId) {
  try {
    const stripe = getStripe();
    const list = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
    return list.data[0]?.id ?? null;
  } catch (err) {
    console.error('[Stripe Webhook] could not map payment intent to session:', err.message);
    return null;
  }
}

// Pull the bits of a Stripe Checkout session the customer-facing success
// page needs (receipt URL, card brand + last4 / wallet, transaction id).
// Returns null if the session can't be retrieved.
async function loadStripePaymentDetails(sessionId) {
  if (!sessionId) return null;
  try {
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      // latest_charge already carries payment_method_details; that field is
      // an embedded object, not an expandable one, and naming it in expand
      // makes Stripe reject the whole retrieve. The success page now
      // requires this lookup to succeed, so it has to be a valid expand.
      expand: ['payment_intent.latest_charge'],
    });
    const charge = session.payment_intent?.latest_charge;
    const pmDetails = charge?.payment_method_details;
    const card = pmDetails?.card;
    const wallet = card?.wallet?.type || null; // 'apple_pay', 'google_pay', etc.

    return {
      session,
      transaction_id: charge?.id || session.payment_intent?.id || session.id,
      receipt_url: charge?.receipt_url || null,
      payment_method: card
        ? { brand: card.brand, last4: card.last4, wallet }
        : pmDetails
          ? { brand: pmDetails.type, last4: null, wallet: null }
          : null,
      amount_total: session.amount_total || 0,
      paid: session.payment_status === 'paid',
    };
  } catch (err) {
    console.error('[loadStripePaymentDetails] failed:', err.message);
    return null;
  }
}

// What the success page gets when no paid Stripe session backs the request.
// Carries nothing about the order, so it can't be used to read one.
const UNVERIFIED_PAYMENT = Object.freeze({ verified: false, business_name: 'TShirt Brothers' });

// Public success-page payload. Accepts either ?quote=ID or ?invoice=ID
// (plus session_id from Stripe). Returns a uniform shape so the frontend
// can render the same QB-style summary regardless of which flow paid.
//
// Shape: { invoice_number, customer_name, business_name, amount_total,
//   transaction_id, paid_at, payment_method, receipt_url, invoice_pdf_url,
//   payment_type }
router.get('/success', async (req, res, next) => {
  try {
    const { quote: quoteId, invoice: invoiceIdQuery, session_id, type } = req.query;
    if (!quoteId && !invoiceIdQuery) {
      return res.status(400).json({ error: 'Missing quote or invoice ID' });
    }

    const stripeDetails = await loadStripePaymentDetails(session_id);

    // ---------- Invoice flow (came from /api/invoices/:id/send) ----------
    if (invoiceIdQuery) {
      // The receipt is only for the session that paid this invoice. This
      // endpoint is public, so without a paid Stripe session for THIS
      // invoice it says nothing: it used to answer any ?invoice=N with a
      // "Success!" receipt dated today and the invoice's tokened PDF link,
      // which let anyone walk the invoice ids and open other customers'
      // invoices.
      const invoiceVerified = Boolean(
        stripeDetails?.paid && stripeDetails.session?.metadata?.invoice_id === String(invoiceIdQuery),
      );
      if (!invoiceVerified) return res.json(UNVERIFIED_PAYMENT);

      const invRes = await pool.query('SELECT * FROM invoices WHERE id = $1', [invoiceIdQuery]);
      if (invRes.rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });

      // If Stripe says paid and our DB hasn't recorded it yet, apply the
      // payment now so the success page never shows "amount due > 0" right
      // after a paid checkout (in case the webhook is slow / not delivered).
      if (invoiceVerified) {
        // Mirror the webhook: strip the card-processing-fee line before
        // crediting the invoice (idempotent with it via payment_intent_id).
        const feeCents = parseInt(stripeDetails.session?.metadata?.card_fee_cents || '0', 10) || 0;
        await applyPaymentToInvoice({
          invoiceId: parseInt(invoiceIdQuery, 10),
          amount: ((stripeDetails.amount_total || 0) - feeCents) / 100,
          paymentIntentId: stripeDetails.session.payment_intent?.id || stripeDetails.session.payment_intent || null,
          cardFee: feeCents / 100,
          note: feeCents > 0 ? `+ $${(feeCents / 100).toFixed(2)} card processing fee collected` : null,
        });
      }

      const fresh = await pool.query('SELECT * FROM invoices WHERE id = $1', [invoiceIdQuery]);
      const inv = fresh.rows[0];
      return res.json({
        verified: true,
        payment_type: stripeDetails?.session?.metadata?.payment_type || 'invoice',
        business_name: 'TShirt Brothers',
        customer_name: inv.customer_name,
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        amount_total: stripeDetails?.amount_total ?? Math.round(Number(inv.total) * 100),
        amount_due: Number(inv.amount_due),
        paid_at: new Date().toISOString(),
        transaction_id: stripeDetails?.transaction_id || null,
        receipt_url: stripeDetails?.receipt_url || null,
        invoice_pdf_url: invoicePdfUrl(inv, { absolute: false }),
        payment_method: stripeDetails?.payment_method || null,
      });
    }

    // ---------- Quote flow (existing deposit/balance behaviour) ----------
    // Same rule as the invoice flow: no paid Stripe session for this quote,
    // no receipt. Opening /payment/success?quote=N with no session used to
    // render "Success! Deposit date <today>" with the 50% deposit we had
    // only ASKED for (send-price stamps deposit_amount on every quoted
    // quote), plus the customer's name and product, for any quote id.
    const quoteVerified = Boolean(
      stripeDetails?.paid && stripeDetails.session?.metadata?.quoteId === String(quoteId),
    );
    if (!quoteVerified) return res.json(UNVERIFIED_PAYMENT);

    const result = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    let quote = result.rows[0];
    let invoiceForQuote = null;
    let paymentType = type || stripeDetails?.session?.metadata?.type || 'deposit';

    if (quoteVerified) {
      // Mirror the webhook: amounts credited to the quote exclude any
      // card-processing-fee line the session carried.
      const fbFeeCents = parseInt(stripeDetails.session?.metadata?.card_fee_cents || '0', 10) || 0;
      const fbNetCents = (stripeDetails.amount_total || 0) - fbFeeCents;
      if (paymentType === 'balance') {
        // Credit only what cleared, and let the invoice decide whether the
        // order is settled — same rule as the webhook branch above.
        const updated = await pool.query(
          `UPDATE quotes SET
             deposit_amount = LEAST(estimated_price, COALESCE(deposit_amount, 0) + $2)
           WHERE id = $1 AND balance_paid_at IS NULL
           RETURNING *`,
          [quoteId, fbNetCents / 100],
        );
        if (updated.rows.length > 0) {
          quote = updated.rows[0];
          console.log('[Payment Success] Quote #' + quoteId + ' balance payment verified: $' + (fbNetCents / 100));
          invoiceForQuote = await createPaidInvoiceForQuote(quote, fbNetCents, stripeDetails.session.id, fbFeeCents);
          if (invoiceForQuote && Number(invoiceForQuote.amount_due) <= 0) {
            await pool.query(
              'UPDATE quotes SET balance_paid_at = COALESCE(balance_paid_at, NOW()) WHERE id = $1',
              [quoteId],
            );
            sendBalancePaidConfirmation(quote, quoteLang(quote)).catch(() => {});
            sendBalancePaidToAdmin(quote, fbNetCents / 100).catch(() => {});
          } else {
            console.warn(
              `[Payment Success] Quote #${quoteId} still owes ` +
              `$${invoiceForQuote ? Number(invoiceForQuote.amount_due).toFixed(2) : '?'} — not marking settled`,
            );
          }
        } else {
          // Already balance-paid earlier — surface the existing invoice.
          const existing = await pool.query(
            'SELECT * FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
            [quoteId],
          );
          invoiceForQuote = existing.rows[0] || null;
        }
      } else if (paymentType === 'full') {
        // Full payment fallback when the webhook is slow. Accept the
        // quote, set deposit_amount = total, mark balance paid in one
        // shot — same shape as the webhook handler so a refresh after
        // checkout is idempotent.
        const newToken = crypto.randomBytes(32).toString('hex');
        const updated = await pool.query(
          `UPDATE quotes SET
             status = 'accepted',
             accepted_at = COALESCE(accepted_at, NOW()),
             deposit_amount = estimated_price,
             balance_paid_at = COALESCE(balance_paid_at, NOW()),
             accept_token = COALESCE(accept_token, $2),
             ${UNARCHIVE_ON_PAYMENT}
           WHERE id = $1 AND (status != 'accepted' OR balance_paid_at IS NULL)
           RETURNING *`,
          [quoteId, newToken],
        );
        if (updated.rows.length > 0) {
          quote = updated.rows[0];
          console.log('[Payment Success] Quote #' + quoteId + ' full payment verified: $' + (fbNetCents / 100));
          invoiceForQuote = await createPaidInvoiceForQuote(quote, fbNetCents, stripeDetails.session.id, fbFeeCents);
          sendQuoteAcceptedNotification(quote).catch(() => {});
          smsQuoteAcceptedToAdmin(quote).catch(() => {});
        } else {
          // Already processed — surface the existing invoice.
          const existing = await pool.query(
            'SELECT * FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
            [quoteId],
          );
          invoiceForQuote = existing.rows[0] || null;
        }
      } else if (quote.status !== 'accepted') {
        const newToken = crypto.randomBytes(32).toString('hex');
        const updated = await pool.query(
          `UPDATE quotes SET
             status = 'accepted',
             accepted_at = NOW(),
             deposit_amount = $1,
             accept_token = COALESCE(accept_token, $3),
             ${UNARCHIVE_ON_PAYMENT}
           WHERE id = $2 AND status != 'accepted'
           RETURNING *`,
          [fbNetCents / 100, quoteId, newToken],
        );
        if (updated.rows.length > 0) {
          quote = updated.rows[0];
          console.log('[Payment Success] Quote #' + quoteId + ' deposit verified & accepted: $' + (fbNetCents / 100));
          invoiceForQuote = await createDepositInvoiceForQuote(quote, fbNetCents, stripeDetails.session.id, fbFeeCents);
          sendQuoteAcceptedNotification(quote).catch(() => {});
          sendDepositReceiptToCustomer(quote).catch(() => {});
          smsQuoteAcceptedToAdmin(quote).catch(() => {});
          // Deposit paid IS the starting gun: work begins, and the first
          // piece of that work is the mockup. Both sides get told what
          // happens next, not just that money moved. Applied on both
          // confirmation paths — the webhook and the success-page fallback —
          // whose UPDATEs are mutually exclusive, so this cannot double-send.
          smsDepositReceivedToCustomer(quote).catch(() => {});
          smsDepositPaidToAdmin(quote).catch(() => {});
        }
      }
    }

    if (!invoiceForQuote && (paymentType === 'balance' || paymentType === 'full')) {
      const existing = await pool.query(
        'SELECT * FROM invoices WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
        [quoteId],
      );
      invoiceForQuote = existing.rows[0] || null;
    }

    res.json({
      verified: true,
      payment_type: paymentType,
      business_name: 'TShirt Brothers',
      customer_name: quote.customer_name,
      product_name: quote.product_name,
      quote_id: quote.id,
      invoice_id: invoiceForQuote?.id || null,
      invoice_number: invoiceForQuote?.invoice_number || null,
      amount_total: stripeDetails?.amount_total ?? Math.round(Number(quote.deposit_amount || 0) * 100),
      amount_due:
        paymentType === 'balance' || paymentType === 'full'
          ? 0
          : Math.max(0, Number(quote.estimated_price || 0) - Number(quote.deposit_amount || 0)),
      paid_at: new Date().toISOString(),
      transaction_id: stripeDetails?.transaction_id || null,
      receipt_url: stripeDetails?.receipt_url || null,
      invoice_pdf_url: invoiceForQuote ? invoicePdfUrl(invoiceForQuote, { absolute: false }) : null,
      payment_method: stripeDetails?.payment_method || null,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
