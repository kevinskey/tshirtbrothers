import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInvoiceReceipt,
  buildPaymentLines,
  invoiceTaxView,
  normalizeTaxRate,
  paymentFee,
  stripeChargeKey,
  cardFeeCents,
} from './invoiceReceipt.js';

test('tax rate reads both a fraction and a percent', () => {
  assert.equal(normalizeTaxRate(0.0775), 7.75);
  assert.equal(normalizeTaxRate('7.75'), 7.75);
  assert.equal(normalizeTaxRate(0), null);
  assert.equal(normalizeTaxRate(null), null);
});

test('a stated tax prints as stated, with its effective rate', () => {
  const v = invoiceTaxView({ subtotal: 500, tax: 38.75 });
  assert.deepEqual(v, { merchandise: 500, taxAmount: 38.75, taxRate: 7.75, taxIncluded: false });
});

test('a quote-derived invoice has its included tax backed out of the subtotal', () => {
  // estimated_price is tax-inclusive, so invoices.tax is 0 by design.
  const v = invoiceTaxView({ subtotal: 538.75, tax: 0, quoteBreakdown: { taxRate: 0.0775, tax: 38.75 } });
  assert.equal(v.taxIncluded, true);
  assert.equal(v.taxAmount, 38.75);
  assert.equal(v.merchandise, 500);
  // The total must not move — only how the subtotal is described.
  assert.equal(+(v.merchandise + v.taxAmount).toFixed(2), 538.75);
});

test('the backout is derived from the rate, so an edited subtotal still reconciles', () => {
  const v = invoiceTaxView({ subtotal: 1077.50, tax: 0, quoteBreakdown: { taxRate: 0.0775, tax: 38.75 } });
  assert.equal(+(v.merchandise + v.taxAmount).toFixed(2), 1077.50);
  assert.notEqual(v.taxAmount, 38.75);   // the stale stored absolute is ignored
});

test('a rate-less quote falls back to its stored tax, and a tax-exempt quote to none', () => {
  const stored = invoiceTaxView({ subtotal: 538.75, tax: 0, quoteBreakdown: { tax: 38.75 } });
  assert.deepEqual(stored, { merchandise: 500, taxAmount: 38.75, taxRate: null, taxIncluded: true });

  const exempt = invoiceTaxView({ subtotal: 500, tax: 0, quoteBreakdown: { taxRate: 0.0775, tax: 38.75, taxExempt: true } });
  assert.deepEqual(exempt, { merchandise: 500, taxAmount: 0, taxRate: null, taxIncluded: false });

  const bare = invoiceTaxView({ subtotal: 500, tax: 0 });
  assert.deepEqual(bare, { merchandise: 500, taxAmount: 0, taxRate: null, taxIncluded: false });
});

test('breakdowns arrive as JSON strings too', () => {
  const v = invoiceTaxView({ subtotal: 538.75, tax: 0, quoteBreakdown: '{"taxRate":0.0775}' });
  assert.equal(v.taxAmount, 38.75);
});

test('the fee comes from the structured field, then the note, then nowhere', () => {
  assert.equal(paymentFee({ card_fee: 16.16 }), 16.16);
  assert.equal(paymentFee({ note: '+ $16.16 card processing fee collected' }), 16.16);
  assert.equal(paymentFee({ note: '+ $1,016.16 card processing fee collected' }), 1016.16);
  assert.equal(paymentFee({ note: 'deposit' }), null);
  assert.equal(paymentFee({}), null);
  // No guessing on a payment that recorded nothing — a fee is printed only
  // when there is a real figure behind it.
  assert.equal(paymentFee({ amount: 538.75, method: 'stripe' }), null);
});

test('payment lines carry applied / fee / gross charged', () => {
  const [line] = buildPaymentLines([
    { amount: 538.75, method: 'stripe', card_fee: 16.16, date: '2026-11-14T12:00:00Z' },
  ]);
  assert.equal(line.applied, 538.75);
  assert.equal(line.fee, 16.16);
  assert.equal(line.charged, 554.91);
  assert.equal(line.isCard, true);
});

test('an offline payment prints no fee and no gross-up', () => {
  const [line] = buildPaymentLines([{ amount: 100, method: 'check' }]);
  assert.equal(line.fee, null);
  assert.equal(line.charged, 100);
  assert.equal(line.isCard, false);
  assert.equal(line.label, 'Check');
});

test('a card payment carries the detail a bank statement shows', () => {
  const [line] = buildPaymentLines(
    [{ amount: 982.68, method: 'stripe', payment_intent_id: 'pi_9', date: '2026-12-06T19:41:00Z' }],
    {
      pi_9: {
        amount: 1012.16, brand: 'visa', last4: '5076', funding: 'credit',
        wallet: 'apple_pay', reference: 'ch_3ABC', receiptUrl: 'https://pay.stripe.com/r/x',
      },
    },
  );
  assert.equal(line.label, 'Visa ••••5076');
  assert.equal(line.detail, 'Credit card · Apple Pay');
  assert.equal(line.brand, 'visa');
  assert.equal(line.last4, '5076');
  assert.equal(line.reference, 'ch_3ABC');
  assert.equal(line.receiptUrl, 'https://pay.stripe.com/r/x');
  assert.equal(line.fee, 29.48);
  assert.equal(line.charged, 1012.16);
});

test('a debit card says debit, and a wallet-free card says only card', () => {
  const [debit] = buildPaymentLines(
    [{ amount: 100, method: 'stripe', payment_intent_id: 'pi_d' }],
    { pi_d: { amount: 103, brand: 'mastercard', last4: '4444', funding: 'debit' } },
  );
  assert.equal(debit.detail, 'Debit card');
  assert.equal(debit.label, 'Mastercard ••••4444');

  const [plain] = buildPaymentLines([{ amount: 100, method: 'stripe' }]);
  assert.equal(plain.detail, 'Card');
});

test('offline payments name their own method and carry no reference', () => {
  const [check] = buildPaymentLines([{ amount: 50, method: 'check' }]);
  assert.equal(check.detail, 'Check');
  assert.equal(check.reference, null);
  const [cash] = buildPaymentLines([{ amount: 50, method: 'cash' }]);
  assert.equal(cash.detail, 'Cash');
});

test('a payment with no date of ours falls back to when Stripe captured it', () => {
  const [line] = buildPaymentLines(
    [{ amount: 100, method: 'stripe', payment_intent_id: 'pi_t' }],
    { pi_t: { amount: 103, authorized: '2026-12-06T19:41:00.000Z' } },
  );
  assert.equal(line.date, '2026-12-06T19:41:00.000Z');
});

test("Stripe's own gross wins, and names the card", () => {
  const lines = buildPaymentLines(
    [{ amount: 538.75, method: 'stripe', payment_intent_id: 'pi_1' }],
    { pi_1: { amount: 554.91, brand: 'visa', last4: '4242' } },
  );
  assert.equal(lines[0].charged, 554.91);
  assert.equal(lines[0].fee, 16.16);
  assert.equal(lines[0].fromStripe, true);
  assert.equal(lines[0].label, 'Visa ••••4242');
});

test('a quote payment is matched by its checkout session ref', () => {
  assert.equal(stripeChargeKey({ ref: 'cs_abc' }), 'cs_abc');
  assert.equal(stripeChargeKey({ ref: 'cs_abc', payment_intent_id: 'pi_1' }), 'pi_1');
  const lines = buildPaymentLines(
    [{ amount: 200, method: 'stripe', ref: 'cs_abc', note: 'deposit' }],
    { cs_abc: { amount: 206, brand: 'amex', last4: '1001' } },
  );
  assert.equal(lines[0].fee, 6);
  assert.equal(lines[0].charged, 206);
});

test('a Stripe gross too far above the credited amount is not called a fee', () => {
  // One session that paid for more than this invoice, or a credit the quote
  // path clamped. Printing the difference as a surcharge would be a lie, so
  // the line falls back to what we recorded.
  const lines = buildPaymentLines(
    [{ amount: 100, method: 'stripe', payment_intent_id: 'pi_2' }],
    { pi_2: { amount: 500 } },
  );
  assert.equal(lines[0].fee, null);
  assert.equal(lines[0].charged, 100);
  assert.equal(lines[0].fromStripe, false);
});

test('a refund or short capture below the credited amount is left alone', () => {
  const lines = buildPaymentLines(
    [{ amount: 100, method: 'stripe', payment_intent_id: 'pi_3' }],
    { pi_3: { amount: 40 } },
  );
  assert.equal(lines[0].charged, 100);
  assert.equal(lines[0].fromStripe, false);
});

test('the printed total carries the fee, and ties to the card statement', () => {
  const r = buildInvoiceReceipt({
    invoice: {
      subtotal: 538.75, tax: 0, shipping: 0, discount: 0, total: 538.75,
      amount_paid: 538.75, amount_due: 0,
      payments: [
        { amount: 200, method: 'stripe', note: 'deposit', card_fee: 6 },
        { amount: 338.75, method: 'stripe', card_fee: 10.16 },
      ],
    },
    quoteBreakdown: { taxRate: 0.0775 },
  });
  assert.equal(r.merchandise, 500);
  assert.equal(r.taxAmount, 38.75);
  assert.equal(r.taxIncluded, true);
  assert.equal(r.total, 538.75);          // the stored total, untouched
  assert.equal(r.totalFees, 16.16);
  assert.equal(r.grandTotal, 554.91);     // what prints as "Invoice Total"
  assert.equal(r.paidWithFees, 554.91);
  assert.equal(r.balance, 0);
  // Merchandise + tax + fee must equal the printed total, or the invoice
  // does not add up on its face.
  assert.equal(+(r.merchandise + r.taxAmount + r.totalFees).toFixed(2), r.grandTotal);
  assert.equal(r.grandTotal - r.paidWithFees, r.balance);
});

test('a part-paid invoice keeps its real balance once the fee is in the total', () => {
  const r = buildInvoiceReceipt({
    invoice: {
      subtotal: 1000, tax: 0, total: 1000, amount_paid: 400, amount_due: 600,
      payments: [{ amount: 400, method: 'stripe', card_fee: 12 }],
    },
  });
  assert.equal(r.grandTotal, 1012);
  assert.equal(r.paidWithFees, 412);
  assert.equal(r.balance, 600);           // unchanged — the fee is not a credit
  assert.equal(r.grandTotal - r.paidWithFees, r.balance);
});

test('an unpaid invoice reports its balance and claims no fees', () => {
  const r = buildInvoiceReceipt({
    invoice: { subtotal: 500, tax: 38.75, total: 538.75, amount_paid: 0, amount_due: 538.75, payments: [] },
  });
  assert.equal(r.grandTotal, 538.75);
  assert.equal(r.balance, 538.75);
  assert.equal(r.paidWithFees, 0);
  assert.equal(r.hasFees, false);
  assert.deepEqual(r.payments, []);
});

test('fees never count as money credited against the merchandise', () => {
  const r = buildInvoiceReceipt({
    invoice: {
      subtotal: 100, tax: 0, total: 100, amount_paid: 100, amount_due: 0,
      payments: [{ amount: 100, method: 'stripe', card_fee: 3 }],
    },
  });
  assert.equal(r.totalApplied, 100);      // against the invoice
  assert.equal(r.totalCharged, 103);      // against the card
  assert.equal(r.grandTotal, 103);
  assert.equal(r.balance, 0);
});

test('a drifting payments[] cannot move the balance', () => {
  // Older rows exist whose payments array does not sum to amount_paid. The
  // printed Paid/Balance come from the invoice's own columns so the three
  // numbers always agree on the page.
  const r = buildInvoiceReceipt({
    invoice: {
      subtotal: 500, tax: 0, total: 500, amount_paid: 500, amount_due: 0,
      payments: [{ amount: 200, method: 'stripe', card_fee: 6 }],
    },
  });
  assert.equal(r.grandTotal, 506);
  assert.equal(r.paidWithFees, 506);
  assert.equal(r.balance, 0);
});

test('the surcharge arithmetic is unchanged', () => {
  assert.equal(cardFeeCents(538.75), 1616);
  assert.equal(cardFeeCents(100), 300);
});
