// I/O half of the printed-receipt summary: pulls the two things
// buildInvoiceReceipt() can't derive from the invoice row alone.
//
// Kept apart from invoiceReceipt.js so the arithmetic stays unit-testable
// with no DB and no Stripe key.

import pool from '../db.js';
import Stripe from 'stripe';
import { buildInvoiceReceipt, stripeChargeKey } from './invoiceReceipt.js';

// The quote's price_breakdown, needed only to back the included tax out of a
// quote-derived invoice's subtotal. Best effort: a missing quote just prints
// the invoice without a tax line, exactly as it did before.
async function loadQuoteBreakdown(invoice) {
  if (!invoice?.quote_id) return null;
  if (Number(invoice.tax) > 0) return null;   // tax already stated; no backout
  try {
    const { rows } = await pool.query(
      'SELECT price_breakdown FROM quotes WHERE id = $1',
      [invoice.quote_id],
    );
    return rows[0]?.price_breakdown ?? null;
  } catch (err) {
    console.warn(`[invoiceReceipt] quote breakdown unavailable for invoice ${invoice.id}: ${err.message}`);
    return null;
  }
}

// What Stripe actually captured, per payment intent on the invoice.
//
// Doc's ask was an invoice that matches the charge on the statement, so the
// gross comes from Stripe itself wherever we can get it rather than from our
// own 3% arithmetic. Entirely best effort — no key, a network blip or a
// deleted intent all fall back to the computed figure, because this runs on
// the request path of a PDF that must not fail over a reporting nicety.
async function loadStripeCharges(invoice) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return {};

  const raw = typeof invoice?.payments === 'string'
    ? (() => { try { return JSON.parse(invoice.payments); } catch { return []; } })()
    : (invoice?.payments || []);
  // Two id shapes reach us: invoice payments carry a payment_intent_id,
  // quote payments only the checkout session id in `ref`. Resolving both is
  // what lets invoices booked before the surcharge was recorded structurally
  // still print it — Stripe remembers even though we didn't.
  const ids = [...new Set(
    (Array.isArray(raw) ? raw : [])
      .map((p) => stripeChargeKey(p))
      .filter((id) => typeof id === 'string' && (id.startsWith('pi_') || id.startsWith('cs_'))),
  )].slice(0, 10);   // an invoice with more than ten charges is not a thing
  if (ids.length === 0) return {};

  const stripe = new Stripe(key, { maxNetworkRetries: 0, timeout: 4000 });

  const fromCharge = (charge, fallbackCents) => {
    const cents = Number(charge?.amount_captured ?? fallbackCents ?? 0);
    if (!Number.isFinite(cents) || cents <= 0) return null;
    const details = charge?.payment_method_details || null;
    const card = details?.card || null;
    return {
      amount: cents / 100,
      brand: card?.brand || null,
      last4: card?.last4 || null,
      // credit / debit / prepaid — a customer reconciling a receipt wants to
      // know which of their cards this was.
      funding: card?.funding || null,
      // apple_pay, google_pay, link… present only when one was used.
      wallet: card?.wallet?.type || null,
      // Country of issue is what distinguishes two cards with the same last4.
      network: card?.network || null,
      type: details?.type || null,
      // The id the customer's bank and our dashboard both key on, printed so
      // a disputed charge can be looked up from the paper.
      reference: charge?.id || null,
      authorized: charge?.created ? new Date(charge.created * 1000).toISOString() : null,
      receiptUrl: charge?.receipt_url || null,
    };
  };

  const out = {};
  await Promise.all(ids.map(async (id) => {
    try {
      if (id.startsWith('cs_')) {
        const session = await stripe.checkout.sessions.retrieve(id, {
          expand: ['payment_intent.latest_charge'],
        });
        const pi = typeof session?.payment_intent === 'object' ? session.payment_intent : null;
        const charge = pi?.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
        // amount_total is the session's gross — fee line included, which is
        // exactly the statement figure.
        const got = fromCharge(charge, session?.amount_total);
        if (got) out[id] = got;
        return;
      }
      const pi = await stripe.paymentIntents.retrieve(id, { expand: ['latest_charge'] });
      const charge = pi?.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
      // amount_received is what cleared; amount is only what was requested.
      const got = fromCharge(charge, pi?.amount_received);
      if (got) out[id] = got;
    } catch (err) {
      console.warn(`[invoiceReceipt] Stripe lookup failed for ${id}: ${err.message}`);
    }
  }));
  return out;
}

// Full printable summary for one invoice row.
export async function loadInvoiceReceipt(invoice, { stripe = true } = {}) {
  const [quoteBreakdown, stripeCharges] = await Promise.all([
    loadQuoteBreakdown(invoice),
    stripe ? loadStripeCharges(invoice) : Promise.resolve({}),
  ]);
  return buildInvoiceReceipt({ invoice, quoteBreakdown, stripeCharges });
}
