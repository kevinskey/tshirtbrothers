// What the customer's card was actually charged, reconstructed for printing.
//
// An invoice's stored totals are deliberately merchandise-only: the 3% card
// surcharge is added as its own line in the Stripe Checkout session and then
// stripped back out before the payment is credited, so `amount_paid` never
// exceeds `total`. That keeps the balance arithmetic honest, but it means a
// printed invoice was always short of the real Stripe charge by exactly the
// fee — a customer reconciling the PDF against their statement found two
// different numbers and nothing on paper to explain the gap.
//
// This module is the one place that rebuilds the charge: the fee per payment,
// the gross charged, and (for quote-derived invoices, whose prices are
// tax-inclusive and whose `tax` column is therefore 0) the tax backed out of
// the subtotal so a tax figure can be printed at all.
//
// Pure functions over plain rows — no DB, no Stripe client — so the PDF, the
// public invoice page and the receipt email all print the same numbers and
// the whole thing is testable without either service.

// Card processing fee passed to the customer on online card payments.
// 3% keeps us inside the card networks' surcharge cap while approximately
// covering Stripe's 2.9% + 30¢ (the fee is surcharged too, so exact
// pass-through would need a gross-up; 3% is the industry-standard flat
// figure). Disclosed on the invoice page before checkout and itemized as
// its own line in the Stripe session and on the payment record.
// Payments recorded by admins (cash / check / Zelle) carry no fee.
export const CARD_FEE_PCT = 0.03;

export function cardFeeCents(amountDollars) {
  return Math.round(amountDollars * CARD_FEE_PCT * 100);
}

const money = (n) => +(Number(n) || 0).toFixed(2);

function parseJsonish(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// Tax rates reach us both ways: the quote engine stores a fraction
// (0.0775) in price_breakdown.taxRate, the invoice editor a percent
// ('7.75'). Anything at or below 1 is read as a fraction — a 1% sales tax
// does not exist in any jurisdiction we bill.
export function normalizeTaxRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return null;
  return +(n <= 1 ? n * 100 : n).toFixed(4);
}

// The fee collected alongside one payment. Prefers the structured field
// written since 2026-12; falls back to parsing the note the webhook has
// been leaving on Stripe payments since the surcharge shipped, which is a
// real recorded figure rather than a recomputation. Payments predating both
// return null — printed as no fee at all, never as a guess.
export function paymentFee(payment) {
  if (!payment) return null;
  const explicit = Number(payment.card_fee);
  if (Number.isFinite(explicit) && explicit > 0) return money(explicit);
  const note = typeof payment.note === 'string' ? payment.note : '';
  if (/card\s+processing\s+fee/i.test(note)) {
    const m = note.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    if (m) {
      const parsed = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0) return money(parsed);
    }
  }
  return null;
}

const CARD_METHODS = /^(stripe|card|credit|visa|mastercard|amex|discover)/i;

export function isCardPayment(payment) {
  return CARD_METHODS.test(String(payment?.method || ''));
}

const METHOD_LABELS = {
  stripe: 'Card',
  card: 'Card',
  manual: 'Recorded by hand',
  cash: 'Cash',
  check: 'Check',
  zelle: 'Zelle',
  ach: 'Bank transfer',
};

export function paymentMethodLabel(payment) {
  const raw = String(payment?.method || '').toLowerCase();
  const base = METHOD_LABELS[raw] || (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Payment');
  const brand = payment?.card_brand ? String(payment.card_brand) : null;
  const last4 = payment?.card_last4 ? String(payment.card_last4) : null;
  if (brand || last4) {
    const pretty = brand ? titleCase(brand) : base;
    return last4 ? `${pretty} ••••${last4}` : pretty;
  }
  return base;
}

function titleCase(s) {
  // amex -> Amex, but keep the all-caps brands the networks print on the
  // card itself readable: visa -> Visa, mastercard -> Mastercard.
  const str = String(s).replace(/_/g, ' ');
  return str.charAt(0).toUpperCase() + str.slice(1);
}

const WALLETS = {
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
  samsung_pay: 'Samsung Pay',
  link: 'Link',
  amex_express_checkout: 'Amex Express Checkout',
  masterpass: 'Masterpass',
  visa_checkout: 'Visa Checkout',
};

// The second line under a payment: how it was taken, in the words a
// customer would use when matching it to their statement.
//   "Credit card · Apple Pay"   "Debit card"   "Check"   "Cash"
export function paymentMethodDetail(payment, charge) {
  const bits = [];
  const funding = charge?.funding || payment?.card_funding || null;
  const raw = String(payment?.method || '').toLowerCase();

  if (funding) {
    bits.push(funding === 'prepaid' ? 'Prepaid card' : `${titleCase(funding)} card`);
  } else if (CARD_METHODS.test(raw)) {
    bits.push('Card');
  } else if (METHOD_LABELS[raw]) {
    bits.push(METHOD_LABELS[raw]);
  }

  const wallet = charge?.wallet || payment?.card_wallet || null;
  if (wallet) bits.push(WALLETS[wallet] || titleCase(wallet));

  return bits.length > 0 ? bits.join(' · ') : null;
}

// One printable row per payment: what was applied to the invoice, the fee
// that rode along with it, and the gross the customer's statement shows.
//
// `stripeCharges` optionally maps a Stripe id -> { amount, brand, last4 }
// straight from Stripe. When present it wins: the gross becomes the figure
// Stripe actually captured and the fee is the difference, so the printed
// invoice ties to the statement even if our 3% arithmetic ever drifted from
// what was charged. Keyed on whichever id the payment carries — invoice
// payments record a payment_intent_id, quote payments a checkout session id
// in `ref` — which is what lets the surcharge be printed on invoices booked
// before it was ever recorded structurally.
export function stripeChargeKey(payment) {
  const pi = payment?.payment_intent_id;
  if (typeof pi === 'string' && pi) return pi;
  const ref = payment?.ref;
  return typeof ref === 'string' && ref ? ref : null;
}

export function buildPaymentLines(rawPayments, stripeCharges = {}) {
  const list = parseJsonish(rawPayments, []);
  if (!Array.isArray(list)) return [];

  return list
    .filter((p) => p && Number.isFinite(Number(p.amount)) && Number(p.amount) > 0)
    .map((p) => {
      const applied = money(p.amount);
      const key = stripeChargeKey(p);
      const charge = key ? stripeCharges[key] : null;
      const enriched = charge ? { ...p, card_brand: charge.brand ?? p.card_brand, card_last4: charge.last4 ?? p.card_last4 } : p;

      let fee = paymentFee(p);
      let charged = fee == null ? applied : money(applied + fee);

      // Stripe's gross, when the gap above what we credited is the size a
      // surcharge can plausibly be. A bigger gap means the charge and this
      // payment entry are not the same money (a session that paid more than
      // one thing, a clamped credit) — calling that difference a "card fee"
      // on the customer's invoice would be a worse error than omitting it,
      // so the computed figure stands.
      const plausibleFee = applied * (CARD_FEE_PCT + 0.01) + 0.5;
      let fromStripe = false;
      if (charge && Number.isFinite(Number(charge.amount)) && Number(charge.amount) > 0) {
        const gross = money(charge.amount);
        const gap = money(gross - applied);
        if (gap >= -0.004 && gap <= plausibleFee) {
          charged = gross;
          fee = gap > 0.004 ? gap : null;
          fromStripe = true;
        }
      }

      return {
        date: p.date || charge?.authorized || null,
        method: p.method || null,
        label: paymentMethodLabel(enriched),
        // "Credit card · Apple Pay" — printed under the label on receipts.
        detail: paymentMethodDetail(p, charge),
        brand: charge?.brand ?? p.card_brand ?? null,
        last4: charge?.last4 ?? p.card_last4 ?? null,
        // Stripe charge id: what the customer's bank and our dashboard both
        // key on if a payment has to be traced.
        reference: charge?.reference || null,
        receiptUrl: charge?.receiptUrl || null,
        isCard: isCardPayment(p),
        applied,
        fee,
        charged,
        // True when the gross above came from Stripe itself, so a caller can
        // say so rather than implying our recomputation is the bank's number.
        fromStripe,
      };
    });
}

// Subtotal / tax as they should PRINT.
//
// `invoices.tax` is 0 on every invoice created from a quote, because
// `quotes.estimated_price` already has the 7.75% folded in — adding a tax
// row on top of it would double-tax the customer (and did, twice, in
// Oct 2026). Those invoices consequently printed with no tax line at all.
// Here the included tax is backed out of the subtotal instead: the total
// does not move, it just reads like a real invoice.
//
// Derived from the rate rather than price_breakdown.tax so it reconciles
// against the subtotal actually printed, even on an invoice whose lines
// were edited after it was created. The stored absolute is the fallback
// for older quotes that carry no rate.
export function invoiceTaxView({ subtotal, tax, quoteBreakdown } = {}) {
  const sub = money(subtotal);
  const stated = money(tax);

  if (stated > 0) {
    return {
      merchandise: sub,
      taxAmount: stated,
      taxRate: sub > 0 ? +((stated / sub) * 100).toFixed(2) : null,
      taxIncluded: false,
    };
  }

  const none = { merchandise: sub, taxAmount: 0, taxRate: null, taxIncluded: false };
  const pb = parseJsonish(quoteBreakdown, null);
  if (!pb || typeof pb !== 'object' || Array.isArray(pb) || pb.taxExempt) return none;

  const rate = normalizeTaxRate(pb.taxRate);
  if (rate) {
    const included = money(sub - sub / (1 + rate / 100));
    if (included > 0) {
      return { merchandise: money(sub - included), taxAmount: included, taxRate: rate, taxIncluded: true };
    }
    return none;
  }

  const stored = money(pb.tax);
  if (stored > 0 && stored < sub) {
    return { merchandise: money(sub - stored), taxAmount: stored, taxRate: null, taxIncluded: true };
  }
  return none;
}

// Everything a printed invoice needs below the line items.
export function buildInvoiceReceipt({ invoice, quoteBreakdown = null, stripeCharges = {} } = {}) {
  const inv = invoice || {};
  const taxView = invoiceTaxView({ subtotal: inv.subtotal, tax: inv.tax, quoteBreakdown });
  const payments = buildPaymentLines(inv.payments, stripeCharges);

  const totalApplied = money(payments.reduce((s, p) => s + p.applied, 0));
  const totalFees = money(payments.reduce((s, p) => s + (p.fee || 0), 0));
  const totalCharged = money(payments.reduce((s, p) => s + p.charged, 0));
  const total = money(inv.total);

  // What PRINTS as the total: the stored total plus any fee collected, so
  // the one bold number on the invoice is the number on the card statement.
  // Doc's call 2026-12-08 — a customer reading an invoice wants one total,
  // not a total and a reconciliation beneath it.
  //
  // Paid and Balance are derived from the invoice's own amount_paid /
  // amount_due rather than from payments[], which on older rows can sum to
  // something else; this way grandTotal − paidWithFees === balance always,
  // whatever the payment history looks like.
  const amountPaid = money(inv.amount_paid);
  const grandTotal = money(total + totalFees);
  const paidWithFees = money(amountPaid + totalFees);
  const balance = inv.amount_due != null ? money(inv.amount_due) : money(total - amountPaid);

  return {
    ...taxView,
    shipping: money(inv.shipping),
    discount: money(inv.discount),
    total,
    grandTotal,
    amountPaid,
    paidWithFees,
    payments,
    totalApplied,
    totalFees,
    totalCharged,
    // Any fee at all means the printed total carries one.
    hasFees: totalFees > 0,
    balance,
    cardFeePct: +(CARD_FEE_PCT * 100).toFixed(2),
  };
}
