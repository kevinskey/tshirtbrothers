import { Router } from 'express';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import Stripe from 'stripe';
import { Resend } from 'resend';
import PDFDocument from 'pdfkit';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { tokenMatches } from '../lib/acceptToken.js';
import { invoiceMayOweMoney, quoteCollected, billableInvoices } from '../lib/orderMoney.js';
import { invoiceViewUrl, invoicePdfUrl } from '../lib/invoiceLinks.js';
import { CARD_FEE_PCT, cardFeeCents } from '../lib/invoiceReceipt.js';
import { loadInvoiceReceipt } from '../lib/invoiceReceiptData.js';
import pool from '../db.js';
import { ensureOrderForInvoice, promoteOrderForInvoicePayment, syncInvoiceArtworkToOrder } from '../lib/orderFromInvoice.js';
import * as theme from '../services/emailTheme.js';
import { mailRecipients, normalizeCcEmails } from '../services/recipients.js';
import { ARCHIVE_BCC } from '../services/email.js';

const router = Router();

const FROM_EMAIL = process.env.FROM_EMAIL || 'noreply@tshirtbrothers.com';
const DOMAIN = process.env.DOMAIN || 'https://tshirtbrothers.com';
const BRAND_ORANGE = '#f97316';
const BRAND_DARK = '#111827';

// Splat logo for the invoice PDF header. Resolved from this module so it works
// regardless of the process's working directory, and treated as optional — a
// missing file must not take the invoice down with it.
const LOGO_PATH = fileURLToPath(new URL('../../client/public/tsb-splat.png', import.meta.url));

// US Letter at 72dpi, the PDFDocument default — the orange bands are drawn
// edge to edge, so they need the page box rather than the text margin.
const PAGE_W = 612;
const PAGE_H = 792;

// Mockup thumbnails printed on the invoice. Capped because each tile is a
// network fetch on the request path and the strip has to fit between the
// totals and the repeat-order offer. Eight covers two garments proofed on
// all four sides.
const INVOICE_MOCKUP_LIMIT = 8;
const INVOICE_MOCKUP_PER_ROW = 4;
const MOCKUP_FETCH_TIMEOUT_MS = 4000;

// The printed sides of one mockup row, in the order the shop proofs them —
// the same list and precedence MockupApprovalPage uses. Note the back lives
// in preview_image_url_back; back_preview_image_url is an older column that
// current rows leave null, so reading it instead silently drops the back.
function sidesOf(m) {
  return [
    { url: m.preview_image_url, label: 'Front' },
    { url: m.preview_image_url_back, label: 'Back' },
    { url: m.preview_image_url_sleeve, label: 'Right Sleeve' },
    { url: m.preview_image_url_sleeve_left, label: 'Left Sleeve' },
  ].filter((s) => Boolean(s.url));
}

// Top edge of the repeat-order offer box; the mockup strip has to clear it.
const UPSELL_TOP = 664;
// Payments itemized on the PDF before it falls back to a "+N more" line.
const PDF_PAYMENT_LIMIT = 4;
// Where the payment-terms / card-fee footnote starts. It wraps to at most
// two lines, which lands it just above the offer box.
const FOOTNOTE_TOP = 630;

const SIDE_COLUMNS = `id, product_name, preview_image_url, preview_image_url_back,
                      preview_image_url_sleeve, preview_image_url_sleeve_left`;

// Every mockup attached to an invoice, richest source first.
//
// mockups.quote_id is the real index — the quote carries every mockup and
// every printed side, where invoices.mockup_id only ever points at one. But
// an invoice written directly (no quote behind it) has no quote_id, and for
// those the second and later mockups live only in the invoices.extra_mockups
// jsonb: looking at mockup_id alone showed exactly one garment on an invoice
// proofing three. Both sources are read and merged, deduped by image URL so
// a mockup present in both is not printed twice.
//
// Returns mockup-shaped rows; any failure returns an empty list, because a
// slow CDN or a missing table must not cost the customer their invoice.
async function mockupRowsFor(inv) {
  const rows = [];
  try {
    if (inv.quote_id) {
      const q = await pool.query(
        `SELECT ${SIDE_COLUMNS} FROM mockups WHERE quote_id = $1 ORDER BY id`,
        [inv.quote_id],
      );
      rows.push(...q.rows);
    } else if (inv.mockup_id) {
      const q = await pool.query(`SELECT ${SIDE_COLUMNS} FROM mockups WHERE id = $1`, [inv.mockup_id]);
      rows.push(...q.rows);
    }
  } catch (err) {
    console.warn(`[invoices] mockup lookup failed for invoice ${inv.id}: ${err.message}`);
  }

  // The jsonb spells its sides differently from the mockups table.
  const extras = Array.isArray(inv.extra_mockups)
    ? inv.extra_mockups
    : (() => { try { return JSON.parse(inv.extra_mockups || '[]'); } catch { return []; } })();
  for (const m of extras) {
    if (!m) continue;
    rows.push({
      id: m.mockup_id ?? null,
      product_name: m.product_name || null,
      preview_image_url: m.front || null,
      preview_image_url_back: m.back || null,
      preview_image_url_sleeve: m.sleeve || null,
      preview_image_url_sleeve_left: m.sleeve_left || null,
    });
  }

  const seen = new Set();
  return rows.filter((r) => {
    const sides = sidesOf(r);
    if (sides.length === 0) return false;
    const key = sides.map((s) => s.url).join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Pull the approved mockup previews for an invoice so they can be embedded in
// the PDF.
async function fetchMockupImages(inv) {
  try {
    const rows = await mockupRowsFor(inv);

    const wanted = rows.flatMap(sidesOf).slice(0, INVOICE_MOCKUP_LIMIT);
    const dropped = rows.flatMap(sidesOf).length - wanted.length;
    if (dropped > 0) {
      console.warn(`[invoices] invoice ${inv.id} PDF shows ${wanted.length} of ${wanted.length + dropped} mockup sides`);
    }

    // Sequential rather than parallel: a handful of CDN images, and this runs
    // before the response stream opens.
    const images = [];
    for (const side of wanted) {
      try {
        const res = await fetch(side.url, { signal: AbortSignal.timeout(MOCKUP_FETCH_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        images.push({ label: side.label, buffer: Buffer.from(await res.arrayBuffer()) });
      } catch (err) {
        console.warn(`[invoices] mockup side skipped (${side.label}, ${side.url}): ${err.message}`);
      }
    }
    return images;
  } catch (err) {
    console.warn(`[invoices] mockup lookup failed for invoice ${inv.id}: ${err.message}`);
    return [];
  }
}
const LOGO_URL = 'https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png';

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('Stripe not configured');
  return new Stripe(key);
}

function getResend() {
  return new Resend(process.env.RESEND_API_KEY);
}

function formatCurrency(amount) {
  return `$${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// invoices.customer_address is JSONB: {"address": "<freeform>"} when the
// editor was given a plain string, or a structured object. Render one line
// of text for emails/PDFs — passing the raw object to escapeHtml prints
// "[object Object]".
export function customerAddressText(addr) {
  if (!addr) return '';
  if (typeof addr === 'string') return addr;
  if (typeof addr === 'object') {
    if (addr.address) return String(addr.address);
    return [addr.line1 || addr.street, addr.city, addr.state, addr.zip]
      .filter(Boolean).join(', ');
  }
  return String(addr);
}

// Generate next invoice number: INV-YYYYMMDD-001
export async function generateInvoiceNumber() {
  const today = new Date();
  const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `INV-${dateStr}-`;

  const { rows } = await pool.query(
    `SELECT invoice_number FROM invoices
     WHERE invoice_number LIKE $1
     ORDER BY invoice_number DESC LIMIT 1`,
    [`${prefix}%`]
  );

  let seq = 1;
  if (rows.length > 0) {
    const last = rows[0].invoice_number;
    const lastSeq = parseInt(last.split('-').pop(), 10);
    if (!isNaN(lastSeq)) seq = lastSeq + 1;
  }

  return `${prefix}${String(seq).padStart(3, '0')}`;
}

// What a customer owes RIGHT NOW on an invoice: the deposit if one is
// configured and nothing has been collected yet, otherwise whatever is left
// of the total. Shared by the send-email path, the public invoice payload and
// the on-demand checkout endpoint so those three can never quote different
// numbers at the customer.
export function computeAmountOwed(invoice) {
  const total = Number(invoice.total);
  const paid = Number(invoice.amount_paid || 0);
  const depositPercent = Number(invoice.deposit_percent || 0);

  if (depositPercent > 0 && paid === 0) {
    return {
      amount: +(total * (depositPercent / 100)).toFixed(2),
      paymentType: 'deposit',
      depositPercent,
    };
  }
  return {
    amount: +(total - paid).toFixed(2),
    paymentType: paid > 0 ? 'balance' : 'full',
    depositPercent,
  };
}

// Mint a Stripe Checkout session for an invoice.
//
// Called at click time, never at send time. A Checkout session URL dies 24h
// after it is created, so emailing the raw session URL meant every invoice
// became unpayable the next day — the customer clicked "Pay Now" and got
// Stripe's expired-session page with nothing to do about it. The email now
// links to the invoice page and the button there calls this, so the link in
// the customer's inbox keeps working for as long as the invoice is open.
// The card surcharge itself now lives in lib/invoiceReceipt.js, alongside
// the code that reconstructs it for printing. Re-exported here because
// routes/payments.js and routes/instantQuote.js import it from this module.
export { CARD_FEE_PCT, cardFeeCents };

async function createInvoiceCheckoutSession(invoice, owed) {
  const stripe = getStripe();
  const productName =
    owed.paymentType === 'deposit'
      ? `Deposit (${owed.depositPercent}%) - Invoice ${invoice.invoice_number}`
      : owed.paymentType === 'balance'
      ? `Balance - Invoice ${invoice.invoice_number}`
      : `Invoice ${invoice.invoice_number}`;

  const feeCents = cardFeeCents(owed.amount);

  return stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    line_items: [
      {
        price_data: {
          currency: 'usd',
          product_data: {
            name: productName,
            description: `Payment for invoice ${invoice.invoice_number} - ${invoice.customer_name}`,
          },
          unit_amount: Math.round(owed.amount * 100),
        },
        quantity: 1,
      },
      {
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'Card processing fee (3%)',
            description: 'Applies to online card payments only — waived for cash or check.',
          },
          unit_amount: feeCents,
        },
        quantity: 1,
      },
    ],
    mode: 'payment',
    success_url: `${DOMAIN}/payment/success?invoice=${invoice.id}&session_id={CHECKOUT_SESSION_ID}`,
    // Back to the invoice, which carries its own Pay button — so backing out
    // of Stripe is no longer a dead end the customer can't recover from.
    cancel_url: invoiceViewUrl(invoice, { domain: DOMAIN }),
    customer_email: invoice.customer_email,
    metadata: {
      invoice_id: String(invoice.id),
      invoice_number: invoice.invoice_number,
      payment_type: owed.paymentType,
      // The webhook subtracts this before crediting the invoice, so the fee
      // never inflates amount_paid against the invoice total.
      card_fee_cents: String(feeCents),
    },
  });
}

// Build invoice email HTML
// 2026-09 branded redesign — shared theme (services/emailTheme.js). Same
// data, amounts, terms, and payment link semantics as before.
export async function buildInvoiceEmailHtml(invoice, paymentUrl) {
  const items = typeof invoice.items === 'string' ? JSON.parse(invoice.items) : invoice.items;
  const amountPaid = Number(invoice.amount_paid || 0);
  const amountDue = Number(invoice.amount_due ?? invoice.total);
  // Standing terms: any deposit is due upon receipt of the invoice; the
  // remaining balance is due on delivery.
  const owedNow = computeAmountOwed(invoice);
  const termsLine = amountDue <= 0
    ? null
    : owedNow.paymentType === 'deposit'
    ? `${owedNow.depositPercent}% deposit of ${formatCurrency(owedNow.amount)} due upon receipt &middot; remaining balance of ${formatCurrency(amountDue - owedNow.amount)} due on delivery`
    : owedNow.paymentType === 'balance'
    ? `Remaining balance of ${formatCurrency(owedNow.amount)} due on delivery`
    : 'Payment due upon receipt';
  const dueDisplay = invoice.due_date
    ? theme.fmtDate(invoice.due_date)
    : amountDue > 0
    ? (owedNow.paymentType === 'balance' ? 'On delivery' : 'Upon receipt')
    : null;
  const promo = await theme.getActivePromotion();
  const pdfUrl = invoicePdfUrl(invoice, { domain: DOMAIN });

  const itemRows = (items || []).map((it) => ({
    name: it.description || '\u2014',
    color: it.color || '\u2014',
    size: it.size || '\u2014',
    qty: it.quantity || 0,
    unit: Number(it.unit_price || 0),
    subtotal: (Number(it.quantity || 0) * Number(it.unit_price || 0)),
  }));

  // Every print location of every mockup. The extras loop used to push
  // `front` only, so a customer approving a two-sided shirt on their invoice
  // saw the front and nothing else.
  const mockups = [];
  const manyMockups = (Array.isArray(invoice.extra_mockups) ? invoice.extra_mockups.length : 0) > 0;
  const pushSides = (sides, prefix) => {
    const present = sides.filter(([src]) => !!src);
    for (const [src, side] of present) {
      // Label only when there is something to tell apart — a lone front on a
      // single-mockup invoice needs no caption.
      const label = present.length > 1 || prefix ? `${prefix}${present.length > 1 ? side : ''}`.trim() : '';
      mockups.push({ src, label: label.replace(/—\s*$/, '').trim() });
    }
  };
  pushSides([
    [invoice.mockup_preview_url, 'Front'],
    [invoice.mockup_preview_url_back, 'Back'],
    [invoice.mockup_preview_url_sleeve, 'Right Sleeve'],
    [invoice.mockup_preview_url_sleeve_left, 'Left Sleeve'],
  ], manyMockups ? 'Mockup 1 — ' : '');
  if (Array.isArray(invoice.extra_mockups)) {
    invoice.extra_mockups.forEach((m, i) => {
      if (!m) return;
      pushSides([
        [m.front, 'Front'],
        [m.back, 'Back'],
        [m.sleeve, 'Right Sleeve'],
        [m.sleeve_left, 'Left Sleeve'],
      ], `Mockup ${i + 2} — `);
    });
  }

  // Same reconciliation the PDF and the invoice page print: tax backed out
  // of a tax-inclusive (quote-derived) subtotal, and the card surcharge
  // that makes the statement read higher than the invoice total.
  const receipt = await loadInvoiceReceipt(invoice);

  const summaryRows = [
    {
      label: receipt.taxIncluded ? 'Merchandise' : 'Product Subtotal',
      value: formatCurrency(receipt.merchandise),
    },
    receipt.taxAmount > 0
      ? {
        label: `Tax${receipt.taxRate ? ` (${receipt.taxRate}%)` : ''}${receipt.taxIncluded ? ' incl.' : ''}`,
        value: formatCurrency(receipt.taxAmount),
      }
      : null,
    Number(invoice.shipping) > 0 ? { label: 'Shipping', value: formatCurrency(invoice.shipping) } : null,
    Number(invoice.discount) > 0 ? { label: 'Discount', value: `&minus;${formatCurrency(invoice.discount)}`, color: '#16a34a', bold: true } : null,
    // Sits with tax, above the total, so the invoice shows one number and
    // that number is what the card was charged.
    receipt.hasFees ? { label: `Card Processing Fee (${receipt.cardFeePct}%)`, value: formatCurrency(receipt.totalFees) } : null,
    { label: 'Invoice Total', value: formatCurrency(receipt.grandTotal), bold: true },
    receipt.paidWithFees > 0 ? { label: `Payments Received`, value: `&minus;${formatCurrency(receipt.paidWithFees)}`, color: '#16a34a', bold: true } : null,
    amountDue > 0 && owedNow.paymentType === 'deposit'
      ? { label: `Balance on delivery`, value: formatCurrency(amountDue - owedNow.amount) }
      : null,
  ];
  const totalBand = amountDue <= 0
    ? { label: 'Status', value: 'PAID', color: '#16a34a' }
    : owedNow.paymentType === 'deposit'
    ? { label: `Due Now (${owedNow.depositPercent}% deposit)`, value: formatCurrency(owedNow.amount), color: BRAND_ORANGE }
    : { label: 'Amount Due (USD)', value: formatCurrency(amountDue), color: BRAND_ORANGE };

  const buttons = [];
  if (paymentUrl) buttons.push({ label: '&#128179;&nbsp; Pay Invoice', href: paymentUrl, style: 'primary' });
  buttons.push({ label: '&#8681;&nbsp; Download PDF', href: pdfUrl, style: 'outline' });
  buttons.push({ label: '&#128172;&nbsp; Contact TSB', href: `mailto:${theme.SHOP_EMAIL}?subject=Invoice%20${encodeURIComponent(invoice.invoice_number || '')}`, style: 'navy' });

  return theme.emailShell({
    title: `Invoice ${invoice.invoice_number}`,
    headerTr: theme.docHeader({
      metaLines: [
        `Invoice # <strong style="color:${BRAND_DARK};">${invoice.invoice_number}</strong>`,
        invoice.quote_id ? `Order # TSB-${invoice.quote_id}` : null,
        `Invoice Date &nbsp;${theme.fmtDate(invoice.created_at)}`,
        dueDisplay ? `Due &nbsp;${dueDisplay}` : null,
      ],
      pill: amountDue <= 0 ? theme.statusPill('Paid', 'green') : theme.statusPill('Payment Due'),
    }),
    sections: [
      theme.hero({
        titleTop: 'Your Invoice',
        titleAccent: 'is Ready!',
        greeting: `Hi ${invoice.customer_name || 'there'},`,
        copy: 'Your invoice for your custom apparel order is ready. Thank you for choosing T-Shirt Brothers! We appreciate your business and look forward to continuing to bring your ideas to life.',
      }),
      theme.bodySection(theme.infoPanels([
        { label: 'Customer Information', lines: [
          theme.escapeHtml(invoice.customer_name || ''),
          theme.escapeHtml(invoice.customer_email || ''),
          theme.escapeHtml(invoice.customer_phone || ''),
        ] },
        customerAddressText(invoice.customer_address)
          ? { label: 'Billing Information', lines: [theme.escapeHtml(customerAddressText(invoice.customer_address))] } : null,
        { label: 'Payment Terms', lines: [
          owedNow.paymentType === 'deposit' ? `<strong>${owedNow.depositPercent}% deposit up front</strong>` : (amountDue <= 0 ? 'Paid' : '<strong>Due upon receipt</strong>'),
          termsLine || 'Thank you for your payment.',
        ] },
      ].filter(Boolean))),
      mockups.length ? theme.bodySection(`
        ${theme.sectionTitle('Approved Mockup')}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:12px;"><tr>
          ${mockups.slice(0, 3).map((m) => `<td style="text-align:center;padding:12px;">
            ${m.label ? `<div style="font-size:10px;color:#9ca3af;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px;">${m.label}</div>` : ''}
            <img src="${m.src}" alt="Mockup" style="max-width:100%;height:auto;border-radius:8px;" />
          </td>`).join('')}
        </tr></table>
      `) : '',
      theme.bodySection(`
        ${theme.sectionTitle('Invoice Items')}
        ${theme.itemsTable(itemRows, { unitLabel: 'Unit Price' })}
      `),
      theme.bodySection(`
        ${theme.sectionTitle('Invoice Summary')}
        ${theme.summaryTable(summaryRows.filter(Boolean), totalBand)}
        ${termsLine ? `<p style="margin:12px 0 0;font-size:12px;color:#6b7280;text-align:center;"><strong>Payment terms:</strong> ${termsLine}</p>` : ''}
      `),
      invoice.notes ? theme.bodySection(`
        <div style="background:#f0fdf4;border-left:4px solid #22c55e;padding:12px 16px;border-radius:0 8px 8px 0;">
          <p style="margin:0;font-size:13px;font-weight:700;color:#166534;">Notes</p>
          <p style="margin:4px 0 0;font-size:13px;color:#166534;">${theme.escapeHtml(invoice.notes)}</p>
        </div>
      `) : '',
      promo ? theme.bodySection(theme.couponPanel(promo)) : '',
      theme.bodySection(`
        ${theme.buttonRow(buttons)}
        <p style="margin:16px 0 20px;font-size:13px;color:#9ca3af;text-align:center;">Questions about this invoice? Reply to this email or call ${theme.SHOP_PHONE}.</p>
      `),
    ].filter(Boolean),
  });
}

// ── Who may see an invoice without an admin session ───────────────────────
//
// These three routes are reachable without auth so the link in the customer's
// email works for someone who has no account. They used to take nothing but
// the integer id, which meant `for id in 1..N` dumped every customer's name,
// email, phone, address and balance. They now need the capability token from
// that email — same shape as quotes.accept_token.
//
// Two authenticated exceptions, because the UI already links here without a
// token: an admin (the print view at AdminPage.tsx), and the customer whose
// own invoice it is (CustomerPage.tsx). Soft-decode on purpose — a missing or
// bad Authorization header is not an error here, it just means "fall back to
// the token".
function softUser(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
  } catch {
    return null;
  }
}

export function mayViewInvoice(req, invoice) {
  const supplied = req.query.token || req.body?.token;
  if (invoice.public_token && tokenMatches(invoice.public_token, supplied)) return true;
  const user = softUser(req);
  if (!user) return false;
  if (user.role === 'admin') return true;
  const owner = (invoice.customer_email || '').trim().toLowerCase();
  return !!owner && owner === (user.email || '').trim().toLowerCase();
}

// Recover the token for an invoice link that predates it.
//
// Every invoice emailed before migrations/invoice_public_token.sql has a
// tokenless /invoice/view/:id link sitting in a customer's inbox, and some of
// those invoices are unpaid. 403'ing them would stop real customers paying
// us, so the viewer falls back to this: prove you know the address the
// invoice went to, and we hand back the token.
//
// This is not a weaker gate than the token itself. A guesser has to already
// know the (id, email) pair, and the email is the main thing the token is
// protecting — so there is nothing here to harvest. The limiter is what keeps
// it from being used to test an address list against a known invoice.
const invoiceVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts — try again in a few minutes.' },
});

router.post('/public/:id/verify', invoiceVerifyLimiter, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT customer_email, public_token FROM invoices WHERE id = $1',
      [req.params.id],
    );
    // Identical answer whether the invoice is missing or the email is wrong,
    // so this can't be used to probe which invoice ids exist.
    const bad = { error: "That doesn't match the email this invoice was sent to." };
    if (rows.length === 0) return res.status(403).json(bad);

    const supplied = String(req.body?.email || '').trim().toLowerCase();
    const actual = String(rows[0].customer_email || '').trim().toLowerCase();
    if (!supplied || !actual || supplied !== actual) return res.status(403).json(bad);

    res.json({ token: rows[0].public_token });
  } catch (err) { next(err); }
});

function publicPayments(raw) {
  let list = raw;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p && Number(p.amount) > 0)
    .map((p) => ({ amount: Number(p.amount), method: p.method || null, date: p.date || null }));
}

// Every mockup on the invoice, shaped the way the public page reads them:
// the primary's four sides at the top level, the rest as `extra_mockups`.
//
// The page has always been able to render many — it was the payload that
// only ever carried one, so a three-garment invoice printed a single front.
// Built from the same rows the PDF prints, so the two never disagree about
// what was proofed.
async function publicMockupSet(inv) {
  const rows = await mockupRowsFor(inv);
  if (rows.length === 0) return null;

  // Keep the invoice's own linked mockup first — it is "Mockup 1" everywhere
  // else — and fall back to the lowest-id row when it isn't among them.
  const primaryIdx = inv.mockup_id ? rows.findIndex((r) => r.id === inv.mockup_id) : -1;
  const primary = rows[primaryIdx >= 0 ? primaryIdx : 0];

  return {
    mockup_preview_url: primary.preview_image_url || null,
    mockup_preview_url_back: primary.preview_image_url_back || null,
    mockup_preview_url_sleeve: primary.preview_image_url_sleeve || null,
    mockup_preview_url_sleeve_left: primary.preview_image_url_sleeve_left || null,
    extra_mockups: rows
      .filter((r) => r !== primary)
      .slice(0, INVOICE_MOCKUP_LIMIT - 1)
      .map((r) => ({
        mockup_id: r.id ?? null,
        front: r.preview_image_url || null,
        back: r.preview_image_url_back || null,
        sleeve: r.preview_image_url_sleeve || null,
        sleeve_left: r.preview_image_url_sleeve_left || null,
      })),
  };
}

// Public: minimal invoice view (for customer print/share link). Returns only
// customer-visible fields. Needs ?token= (or an admin/owner session).
router.get('/public/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT i.*, m.preview_image_url AS mockup_preview_url,
              COALESCE(m.preview_image_url_back, m.back_preview_image_url) AS mockup_preview_url_back,
              m.preview_image_url_sleeve AS mockup_preview_url_sleeve,
              m.preview_image_url_sleeve_left AS mockup_preview_url_sleeve_left
         FROM invoices i
         LEFT JOIN mockups m ON m.id = i.mockup_id
        WHERE i.id = $1`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    const i = rows[0];
    if (!mayViewInvoice(req, i)) return res.status(403).json({ error: 'Invalid token' });
    const owed = computeAmountOwed(i);
    // Server-computed so the page, the PDF and the receipt email can never
    // print three different reconciliations of the same charge.
    const receipt = await loadInvoiceReceipt(i);
    // Falls back to the row's own joined columns if the mockups table has
    // nothing for this invoice.
    const mockupSet = await publicMockupSet(i);
    res.json({
      id: i.id,
      invoice_number: i.invoice_number,
      customer_name: i.customer_name,
      customer_email: i.customer_email,
      customer_phone: i.customer_phone,
      customer_address: i.customer_address,
      items: i.items,
      subtotal: i.subtotal,
      tax: i.tax,
      shipping: i.shipping,
      discount: i.discount,
      total: i.total,
      amount_paid: i.amount_paid,
      amount_due: i.amount_due,
      status: i.status,
      due_date: i.due_date,
      notes: i.notes,
      created_at: i.created_at,
      deposit_percent: i.deposit_percent,
      // Server-computed so the Pay button can never quote a different figure
      // from the one the Stripe session is created for.
      amount_due_now: owed.amount,
      payment_type: owed.paymentType,
      // Card-surcharge disclosure (network rules require it before payment).
      card_fee_now: owed.amount > 0 ? cardFeeCents(owed.amount) / 100 : 0,
      mockup_id: i.mockup_id,
      mockup_preview_url: mockupSet?.mockup_preview_url ?? i.mockup_preview_url ?? null,
      mockup_preview_url_back: mockupSet?.mockup_preview_url_back ?? i.mockup_preview_url_back ?? null,
      mockup_preview_url_sleeve: mockupSet?.mockup_preview_url_sleeve ?? i.mockup_preview_url_sleeve ?? null,
      mockup_preview_url_sleeve_left: mockupSet?.mockup_preview_url_sleeve_left ?? i.mockup_preview_url_sleeve_left ?? null,
      // Second and later garments. Absent from this payload until 2026-12-08,
      // which is why the print view showed one mockup however many were
      // proofed.
      extra_mockups: mockupSet?.extra_mockups ?? [],
      // Linked order, shown as TSB-<id> next to the invoice number.
      quote_id: i.quote_id,
      // Ready-made PDF link, token included. The page used to build this
      // from the ?token= in its own URL, which an admin opening the print
      // view (?print=1) does not have — their session rides in an
      // Authorization header, and a download anchor cannot send one, so
      // "Download receipt (PDF)" 403'd for every admin. Handing the link
      // back from a payload that has already authorized the viewer is no
      // more exposure than the customer's own emailed link.
      pdf_url: invoicePdfUrl(i, { absolute: false }),
      // Payment history — amount/method/date only; no provider refs or notes.
      payments: publicPayments(i.payments),
      // Printed-receipt reconciliation: tax backed out of a tax-inclusive
      // subtotal, the 3% surcharge per payment, and the gross charged to the
      // card. Carries no refs, notes or payment-intent ids.
      receipt,
    });
  } catch (err) { next(err); }
});

// POST /public/:id/create-checkout - Mint a fresh Stripe Checkout session for
// an invoice and hand back its URL. Unauthenticated for the same reason
// GET /public/:id is: the customer paying has no account. Token-gated all the
// same — the hosted Stripe page shows the customer's email and line items, so
// an id-guesser does rather more than "pay someone else's bill".
router.post('/public/:id/create-checkout', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM invoices WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });

    const invoice = rows[0];
    if (!mayViewInvoice(req, invoice)) return res.status(403).json({ error: 'Invalid token' });
    const owed = computeAmountOwed(invoice);
    if (owed.amount <= 0) {
      return res.status(400).json({ error: 'This invoice is already paid in full.' });
    }

    const session = await createInvoiceCheckoutSession(invoice, owed);
    res.json({ checkoutUrl: session.url, amount: owed.amount, paymentType: owed.paymentType });
  } catch (err) {
    next(err);
  }
});

// Public: PDF of the invoice. Accessed from the customer success page's
// "Download invoice" button, so it carries the same capability token as the
// invoice view rather than trusting the id alone.
router.get('/:id/pdf', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM invoices WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    const inv = rows[0];
    if (!mayViewInvoice(req, inv)) return res.status(403).json({ error: 'Invalid token' });

    // Fetched before the stream opens: once headers are out we can no longer
    // answer with an error, so any mockup trouble has to surface here.
    const mockups = await fetchMockupImages(inv);
    // Tax backed out of tax-inclusive (quote-derived) subtotals, plus the
    // card surcharge per payment and the gross Stripe captured — so the
    // printed invoice reconciles against the customer's statement.
    const receipt = await loadInvoiceReceipt(inv);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${inv.invoice_number}.pdf"`);

    const doc = new PDFDocument({ size: 'LETTER', margin: 50 });
    doc.pipe(res);

    const items = typeof inv.items === 'string' ? JSON.parse(inv.items) : (inv.items || []);
    const isPaid = inv.status === 'paid' || Number(inv.amount_due) <= 0;

    // Orange masthead band, edge to edge. The splat logo is mostly orange
    // itself, so it sits on a white chip to keep its shape readable against
    // the band; a missing image just leaves the chip out.
    doc.rect(0, 0, PAGE_W, 104).fill(BRAND_ORANGE);

    let headerX = 50;
    try {
      doc.roundedRect(40, 16, 92, 72, 8).fill('#ffffff');
      doc.image(LOGO_PATH, 46, 24, { width: 80 });
      headerX = 148;
    } catch (imgErr) {
      console.warn(`[invoices] logo unavailable for PDF header: ${imgErr.message}`);
    }

    doc.fillColor('#ffffff').fontSize(20).font('Helvetica-Bold')
      .text('T-SHIRT BROTHERS', headerX, 28);
    doc.fontSize(9).font('Helvetica').fillColor('#ffedd5')
      .text('6010 Renaissance Parkway, Fairburn, GA 30213', headerX, 54)
      .text('(470) 622-1392  ·  tshirtbrothers.com', headerX, 66);

    doc.fontSize(20).font('Helvetica-Bold').fillColor('#ffffff')
      .text('INVOICE', 400, 28, { width: 162, align: 'right' });
    doc.fontSize(10).font('Helvetica').fillColor('#ffedd5')
      .text(inv.invoice_number, 400, 54, { width: 162, align: 'right' });
    if (isPaid) {
      // White pill so the green PAID stays legible on orange.
      doc.roundedRect(502, 68, 60, 20, 10).fill('#ffffff');
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#16a34a')
        .text('PAID', 502, 73, { width: 60, align: 'center' });
    }

    // Bill to
    let y = 140;
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#9ca3af').text('BILL TO', 50, y);
    doc.fontSize(11).font('Helvetica-Bold').fillColor(BRAND_DARK).text(inv.customer_name, 50, y + 12);
    doc.fontSize(10).font('Helvetica').fillColor('#4b5563');
    let lineY = y + 28;
    if (inv.customer_email) { doc.text(inv.customer_email, 50, lineY); lineY += 12; }
    if (inv.customer_phone) { doc.text(inv.customer_phone, 50, lineY); lineY += 12; }

    doc.fontSize(8).font('Helvetica-Bold').fillColor('#9ca3af').text('DATE', 400, y, { align: 'right' });
    doc.fontSize(10).font('Helvetica').fillColor(BRAND_DARK)
      .text(new Date(inv.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), 400, y + 12, { align: 'right' });
    if (inv.due_date) {
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#9ca3af').text('DUE', 400, y + 30, { align: 'right' });
      doc.fontSize(10).font('Helvetica').fillColor(BRAND_DARK)
        .text(new Date(inv.due_date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), 400, y + 42, { align: 'right' });
    } else if (!isPaid) {
      const owedPdf = computeAmountOwed(inv);
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#9ca3af').text('DUE', 400, y + 30, { align: 'right' });
      doc.fontSize(10).font('Helvetica').fillColor(BRAND_DARK)
        .text(owedPdf.paymentType === 'balance' ? 'On delivery' : 'Upon receipt', 400, y + 42, { align: 'right' });
    }

    // Items table
    const tableTop = Math.max(lineY, y + 70) + 20;
    doc.moveTo(50, tableTop).lineTo(562, tableTop).strokeColor('#e5e7eb').stroke();
    doc.fontSize(9).font('Helvetica-Bold').fillColor('#6b7280');
    doc.text('DESCRIPTION', 50, tableTop + 8, { width: 280 });
    doc.text('QTY', 330, tableTop + 8, { width: 50, align: 'center' });
    doc.text('UNIT', 380, tableTop + 8, { width: 80, align: 'right' });
    doc.text('TOTAL', 462, tableTop + 8, { width: 100, align: 'right' });
    doc.moveTo(50, tableTop + 24).lineTo(562, tableTop + 24).strokeColor('#e5e7eb').stroke();

    let rowY = tableTop + 32;
    doc.fontSize(10).font('Helvetica').fillColor(BRAND_DARK);
    for (const it of items) {
      const desc = it.description || '—';
      const qty = it.quantity || 1;
      const unit = Number(it.unit_price || 0);
      const lineTotal = it.total != null ? Number(it.total) : qty * unit;
      const variant = [it.color, it.size].filter(Boolean).join(' · ');
      doc.fontSize(10).fillColor(BRAND_DARK).text(desc, 50, rowY, { width: 280 });
      doc.fillColor('#4b5563').text(String(qty), 330, rowY, { width: 50, align: 'center' });
      doc.text(`$${unit.toFixed(2)}`, 380, rowY, { width: 80, align: 'right' });
      doc.fillColor(BRAND_DARK).text(`$${lineTotal.toFixed(2)}`, 462, rowY, { width: 100, align: 'right' });
      if (variant) {
        doc.fontSize(8).fillColor('#6b7280').text(variant, 50, rowY + 12, { width: 280 });
        rowY += 30;
      } else {
        rowY += 22;
      }
    }
    doc.moveTo(50, rowY + 6).lineTo(562, rowY + 6).strokeColor('#e5e7eb').stroke();

    // Totals (right-aligned column)
    let totalsY = rowY + 22;
    const labelX = 380;
    const valueX = 462;
    const labelW = 80;
    const valueW = 100;
    const drawRow = (label, value, opts = {}) => {
      // `wide` borrows room from the empty column to its left: the default
      // 80pt label slot wraps anything longer than "Shipping", and a wrapped
      // label runs straight through the rule under the totals.
      const lx = opts.wide ? 250 : labelX;
      const lw = opts.wide ? labelW + (labelX - 250) : labelW;
      doc.fontSize(opts.bold ? 11 : 10)
        .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fillColor(opts.color || '#6b7280')
        .text(label, lx, totalsY, { width: lw, align: 'right' });
      doc.fillColor(opts.color || BRAND_DARK)
        .text(value, valueX, totalsY, { width: valueW, align: 'right' });
      totalsY += opts.bold ? 20 : 16;
    };
    // A quote-derived invoice carries its tax inside the line prices, so the
    // printed subtotal is relabelled "Merchandise" and the included tax shown
    // beneath it. The total is identical either way.
    drawRow(receipt.taxIncluded ? 'Merchandise' : 'Subtotal', `$${receipt.merchandise.toFixed(2)}`);
    if (receipt.taxAmount > 0) {
      drawRow(
        receipt.taxRate ? `Tax (${receipt.taxRate}%)` : 'Tax',
        `$${receipt.taxAmount.toFixed(2)}${receipt.taxIncluded ? ' incl.' : ''}`,
        { wide: true },
      );
    }
    if (Number(inv.shipping) > 0) drawRow('Shipping', `$${Number(inv.shipping).toFixed(2)}`);
    if (Number(inv.discount) > 0) drawRow('Discount', `-$${Number(inv.discount).toFixed(2)}`, { color: '#16a34a' });
    // The card surcharge sits with tax, above the total, so the one bold
    // number on the invoice is the one on the customer's card statement.
    if (receipt.hasFees) {
      drawRow(`Card processing fee (${receipt.cardFeePct}%)`, `$${receipt.totalFees.toFixed(2)}`, { wide: true });
    }
    doc.moveTo(380, totalsY).lineTo(562, totalsY).strokeColor('#e5e7eb').stroke();
    totalsY += 6;
    drawRow('Invoice Total', `$${receipt.grandTotal.toFixed(2)}`, { bold: true, color: BRAND_DARK });
    if (receipt.paidWithFees > 0) drawRow('Paid', `-$${receipt.paidWithFees.toFixed(2)}`, { color: '#16a34a' });
    doc.moveTo(380, totalsY).lineTo(562, totalsY).strokeColor(BRAND_DARK).lineWidth(1.5).stroke();
    doc.lineWidth(1);
    totalsY += 6;
    drawRow(
      isPaid ? 'Balance' : 'Due',
      `$${receipt.balance.toFixed(2)}`,
      { bold: true, color: isPaid ? '#16a34a' : BRAND_ORANGE },
    );

    // How it was paid, in the empty column beside the totals — so the block
    // costs no vertical room and cannot push the mockups off the page.
    // Enough to match the line on a bank statement: card brand and last four,
    // credit vs debit, wallet, the date it cleared, and the Stripe charge id
    // to quote if it ever has to be traced.
    let paymentsBottom = 0;
    if (receipt.payments.length > 0) {
      let payY = rowY + 22;            // level with the top of the totals
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#9ca3af')
        .text(receipt.payments.length > 1 ? 'PAYMENTS' : 'PAYMENT', 50, payY);
      payY += 13;

      let shown = 0;
      for (const p of receipt.payments.slice(0, PDF_PAYMENT_LIMIT)) {
        // Each entry is up to ~42pt; stop before the block reaches the
        // footnote band rather than printing over it.
        if (payY + 42 > FOOTNOTE_TOP - 14) break;
        shown += 1;
        const when = p.date
          ? new Date(p.date).toLocaleString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric',
            hour: 'numeric', minute: '2-digit',
          })
          : null;
        doc.fontSize(9).font('Helvetica-Bold').fillColor(BRAND_DARK)
          .text(`$${p.charged.toFixed(2)} · ${p.label}`, 50, payY, { width: 300 });
        payY += 12;
        const sub = [p.detail, when].filter(Boolean).join(' · ');
        if (sub) {
          doc.fontSize(8).font('Helvetica').fillColor('#6b7280').text(sub, 50, payY, { width: 300 });
          payY += 10;
        }
        if (p.fee) {
          doc.fontSize(8).font('Helvetica').fillColor('#6b7280')
            .text(`Includes $${p.fee.toFixed(2)} card processing fee`, 50, payY, { width: 300 });
          payY += 10;
        }
        if (p.reference) {
          doc.fontSize(7).font('Helvetica').fillColor('#9ca3af')
            .text(`Ref ${p.reference}`, 50, payY, { width: 300 });
          payY += 10;
        }
        payY += 4;
      }
      if (receipt.payments.length > shown) {
        doc.fontSize(8).font('Helvetica').fillColor('#9ca3af')
          .text(`+ ${receipt.payments.length - shown} more payment(s)`, 50, payY, { width: 300 });
        payY += 10;
      }
      paymentsBottom = payY;
    }


    // Everything below the totals — notes, the mockup strip, the terms
    // footnote — has to fit the band above the repeat-order offer. A long
    // itemized invoice pushes the totals INTO that band, and when it did,
    // the notes printed under the offer box or off the paper entirely:
    // invoice 134's delivery note was saved and never appeared. Content now
    // flows to a second page rather than being lost.
    //
    // The footnote is measured first because it reserves the bottom of the
    // band, and it is drawn last.
    const footnoteText = !isPaid
      ? (() => {
        const owedTerms = computeAmountOwed(inv);
        const terms = owedTerms.paymentType === 'deposit'
          ? `Payment terms: ${owedTerms.depositPercent}% deposit ($${owedTerms.amount.toFixed(2)}) due upon receipt; remaining balance due on delivery.`
          : owedTerms.paymentType === 'balance'
          ? 'Payment terms: remaining balance due on delivery.'
          : 'Payment terms: due upon receipt.';
        // Surcharge disclosure before the fact, matching the invoice page —
        // the card networks require the customer be told before they pay.
        return `${terms} A ${receipt.cardFeePct}% card processing fee applies to online card `
          + 'payments only — cash and check carry no fee.';
      })()
      : receipt.hasFees
      ? `Paid in full. The ${receipt.cardFeePct}% card processing fee applies to online card `
        + 'payments only — cash and check carry no fee.'
      : null;

    // Orange footer band, mirroring the masthead. The band sits below the
    // 50pt bottom margin, and PDFKit answers text past that margin by opening
    // a new page — so drop the margin to zero first, or the footer lands on
    // page 2 and the invoice goes out a page longer than it should.
    // A function because an overflowing invoice has to stamp page one before
    // moving on.
    const drawFooterBand = () => {
      doc.page.margins.bottom = 0;
      doc.rect(0, PAGE_H - 46, PAGE_W, 46).fill(BRAND_ORANGE);
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#ffffff')
        .text('T-SHIRT BROTHERS  ·  tshirtbrothers.com  ·  (470) 622-1392',
          50, PAGE_H - 34, { width: 512, align: 'center' });
      doc.fontSize(8).font('Helvetica').fillColor('#ffedd5')
        .text('Screen Printing  ·  DTF Transfers  ·  Embroidery  ·  Rhinestones  ·  Fairburn, GA',
          50, PAGE_H - 21, { width: 512, align: 'center' });
    };

    doc.fontSize(9).font('Helvetica');
    const footnoteH = footnoteText ? doc.heightOfString(footnoteText, { width: 512 }) : 0;
    // Nothing may flow past here; the footnote sits in the gap beneath.
    const bandLimit = UPSELL_TOP - 10 - (footnoteText ? footnoteH + 8 : 0);

    let flowY = Math.max(totalsY + 30, paymentsBottom + 10);
    let continued = false;
    // Opens the overflow page once, keeping page one's footer band.
    const ensureRoom = (needed) => {
      if (flowY + needed <= bandLimit || continued) return;
      drawFooterBand();
      doc.addPage();
      continued = true;
      // A slim continuation masthead, so page two reads as part of the
      // invoice rather than a loose sheet of text.
      doc.rect(0, 0, PAGE_W, 56).fill(BRAND_ORANGE);
      doc.fontSize(13).font('Helvetica-Bold').fillColor('#ffffff')
        .text('T-SHIRT BROTHERS', 50, 20);
      doc.fontSize(10).font('Helvetica').fillColor('#ffedd5')
        .text(`Invoice ${inv.invoice_number} · continued`, 300, 22, { width: 262, align: 'right' });
      flowY = 86;
    };

    if (inv.notes) {
      const text = String(inv.notes);
      doc.fontSize(10).font('Helvetica');
      ensureRoom(14 + doc.heightOfString(text, { width: 512 }));
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#9ca3af').text('NOTES', 50, flowY);
      doc.fontSize(10).font('Helvetica').fillColor('#4b5563').text(text, 50, flowY + 14, { width: 512 });
      flowY = doc.y + 16;
    }

    // Approved mockups, so the invoice shows what was actually printed.
    //
    // The strip shrinks to the room it has rather than disappearing: four
    // sides at the full 150pt tile need 138pt of height and the band above
    // the repeat-order offer is usually nearer 120, so a fixed size meant a
    // three-garment invoice printed no proofs at all. Tiles scale down to
    // MIN_TILE and only below that is the strip dropped.
    if (mockups.length > 0) {
      const gap = 12;
      const labelH = 13;                         // square tiles: the previews
      const MIN_TILE = 54;                       // are rendered square
      const perRow = Math.min(mockups.length, INVOICE_MOCKUP_PER_ROW);
      const rowCount = Math.ceil(mockups.length / perRow);
      // The footnote, not the offer box, is the real ceiling whenever there
      // is one to print — without this the tiles ran through the sentence.
      ensureRoom(14 + rowCount * (MIN_TILE + labelH + 6));
      const stripTop = flowY + 14;
      const available = bandLimit - stripTop;

      const widthCap = Math.min(150, Math.floor((512 - gap * (perRow - 1)) / perRow));
      const heightCap = Math.floor(available / rowCount) - labelH - 6;
      const tileW = Math.min(widthCap, heightCap);
      const tileH = tileW;
      const rowH = tileH + labelH + 6;

      if (tileW >= MIN_TILE) {
        if (tileW < widthCap) {
          console.log(`[invoices] invoice ${inv.id} PDF mockup tiles scaled to ${tileW}pt to fit the page`);
        }
        doc.fontSize(9).font('Helvetica-Bold').fillColor('#9ca3af')
          .text(mockups.length > 1 ? 'APPROVED MOCKUPS' : 'APPROVED MOCKUP', 50, flowY);

        mockups.forEach((m, i) => {
          const row = Math.floor(i / perRow);
          const col = i % perRow;
          const inThisRow = Math.min(perRow, mockups.length - row * perRow);
          const rowW = tileW * inThisRow + gap * (inThisRow - 1);
          const tileX = 50 + Math.floor((512 - rowW) / 2) + col * (tileW + gap);
          const tileY = stripTop + row * rowH;

          doc.roundedRect(tileX, tileY, tileW, tileH, 6).fillAndStroke('#ffffff', '#e5e7eb');
          try {
            // `fit` keeps the garment's aspect ratio inside the tile.
            doc.image(m.buffer, tileX + 6, tileY + 6, {
              fit: [tileW - 12, tileH - 12],
              align: 'center',
              valign: 'center',
            });
          } catch (imgErr) {
            console.warn(`[invoices] mockup image unreadable (${m.label}): ${imgErr.message}`);
          }
          doc.fontSize(8).font('Helvetica').fillColor('#6b7280')
            .text(m.label, tileX, tileY + tileH + 4, { width: tileW, align: 'center' });
        });
        flowY = stripTop + rowH * rowCount;
      } else {
        console.warn(`[invoices] mockups omitted from invoice ${inv.id} PDF — no room above the offer even at minimum tile size`);
      }
    }

    // Anchored just above the offer box, or pushed below the content when
    // that ran long — never on top of it.
    if (footnoteText) {
      doc.fontSize(9).font('Helvetica').fillColor('#6b7280')
        .text(footnoteText, 50, Math.max(flowY + 8, FOOTNOTE_TOP), { align: 'center', width: 512 });
    }

    // Repeat-order offer. THANKS10 is a real standing code in the promotions
    // table, so /validate-promo accepts it — printing a code that bounces at
    // checkout would be worse than printing nothing.
    doc.roundedRect(50, UPSELL_TOP, 512, 64, 10).fillAndStroke('#fff7ed', BRAND_ORANGE);
    doc.fontSize(15).font('Helvetica-Bold').fillColor(BRAND_ORANGE)
      .text('10% OFF YOUR NEXT ORDER', 50, UPSELL_TOP + 16, { width: 512, align: 'center' });
    doc.fontSize(10).font('Helvetica').fillColor('#7c2d12')
      .text('Use code THANKS10 at tshirtbrothers.com — thank you for your business!',
        50, UPSELL_TOP + 38, { width: 512, align: 'center' });

    drawFooterBand();

    doc.end();
  } catch (err) { next(err); }
});

router.use(authenticate, adminOnly);

// POST /:id/send-sms - text the customer a link to the invoice.
// The link is the invoice page, which carries its own Pay button, so a texted
// invoice is payable for as long as it is open (unlike a Stripe session URL).
router.post('/:id/send-sms', async (req, res, next) => {
  let inv;
  try {
    const { rows } = await pool.query('SELECT * FROM invoices WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    inv = rows[0];
  } catch (err) {
    return next(err);
  }

  if (!inv.customer_phone) return res.status(400).json({ error: 'No phone number on this invoice' });

  try {
    const { smsInvoiceLinkToCustomer } = await import('../services/sms.js');
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    const sid = await smsInvoiceLinkToCustomer(inv, invoiceViewUrl(inv, { domain }));
    res.json({ sent: true, sid });
  } catch (err) {
    // Reported here rather than handed to the generic error middleware, which
    // replaces err.message with "Internal server error" in production. This
    // route used to answer { sent: true } even when Twilio was unconfigured
    // and nothing went out; an admin needs to see why a text failed.
    console.error('[Invoice SMS] failed for invoice ' + inv.id + ':', err);
    res.status(502).json({ error: `Could not text this invoice: ${err.message}` });
  }
});

// GET / - List all invoices, optional ?status= filter
router.get('/', async (req, res, next) => {
  try {
    const { status } = req.query;
    let whereClause = '';
    const params = [];

    // Archived invoices leave the normal views (status=archived shows them).
    if (status === 'archived') {
      whereClause = 'WHERE i.archived_at IS NOT NULL';
    } else if (status && status !== 'all') {
      params.push(status);
      whereClause = `WHERE i.archived_at IS NULL AND i.status = $${params.length}`;
    } else {
      whereClause = 'WHERE i.archived_at IS NULL';
    }

    const { rows } = await pool.query(
      `SELECT i.*, m.preview_image_url AS mockup_preview_url,
              COALESCE(m.preview_image_url_back, m.back_preview_image_url) AS mockup_preview_url_back,
              m.preview_image_url_sleeve AS mockup_preview_url_sleeve,
              m.preview_image_url_sleeve_left AS mockup_preview_url_sleeve_left
         FROM invoices i
         LEFT JOIN mockups m ON m.id = i.mockup_id
         ${whereClause ? whereClause.replace('WHERE status', 'WHERE i.status') : ''}
        ORDER BY i.created_at DESC`,
      params
    );

    // Whether a balance might still be owed is decided here, not in the UI.
    // The admin list used to gate its Send / Text / Record-payment buttons on
    // `status !== 'paid' && amount_due > 0`, which hid every control on the
    // 11 invoices marked paid while still showing a balance — the rows most
    // in need of chasing had no way to chase them.
    res.json(rows.map((r) => ({ ...r, may_owe_money: invoiceMayOweMoney(r) })));
  } catch (err) {
    next(err);
  }
});

// GET /:id - Get single invoice
router.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT i.*, m.preview_image_url AS mockup_preview_url,
              COALESCE(m.preview_image_url_back, m.back_preview_image_url) AS mockup_preview_url_back,
              m.preview_image_url_sleeve AS mockup_preview_url_sleeve,
              m.preview_image_url_sleeve_left AS mockup_preview_url_sleeve_left
         FROM invoices i
         LEFT JOIN mockups m ON m.id = i.mockup_id
        WHERE i.id = $1`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// Sanitize the extra_mockups jsonb payload: https-only urls, capped list.
// Every side is carried through — truncating to front/back here was silently
// deleting sleeve prints from any invoice that passed through this function.
function cleanExtraMockups(v) {
  if (!Array.isArray(v)) return [];
  const url = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
  return v
    .filter((m) => m && (url(m.front) || url(m.back) || url(m.sleeve) || url(m.sleeve_left)))
    .slice(0, 12)
    .map((m) => ({
      mockup_id: Number.isInteger(m.mockup_id) ? m.mockup_id : null,
      front: url(m.front),
      back: url(m.back),
      sleeve: url(m.sleeve),
      sleeve_left: url(m.sleeve_left),
    }));
}

// What a quote has already collected that a NEW invoice for it should start
// from. Zero unless the quote shows money actually arrived (accepted_at /
// balance_paid_at — see quoteCollected) AND no other billable invoice is
// already carrying that order's money.
async function carriedQuotePayment(quoteId) {
  const none = { amount: 0, method: 'quote', date: new Date().toISOString() };
  const id = parseInt(quoteId, 10);
  if (!Number.isInteger(id)) return none;
  try {
    const { rows: qrows } = await pool.query(
      'SELECT estimated_price, deposit_amount, accepted_at, balance_paid_at FROM quotes WHERE id = $1',
      [id],
    );
    if (qrows.length === 0) return none;
    const collected = quoteCollected(qrows[0]);
    if (!(collected > 0)) return none;
    // Another invoice on this order already carries its money — either a
    // sent/partial/paid bill, or a draft the Stripe webhook booked the
    // deposit onto (payments.js writes the deposit to the newest invoice
    // for the quote whatever its status). Seeding again would double it.
    const { rows: irows } = await pool.query(
      'SELECT status, amount_paid FROM invoices WHERE quote_id = $1 AND archived_at IS NULL',
      [id],
    );
    if (billableInvoices(irows).length > 0) return none;
    if (irows.some((r) => Number(r.amount_paid) > 0)) return none;
    return {
      amount: +collected.toFixed(2),
      method: qrows[0].balance_paid_at ? 'card (paid on quote)' : 'card (deposit on quote)',
      date: new Date(qrows[0].balance_paid_at || qrows[0].accepted_at || Date.now()).toISOString(),
    };
  } catch (err) {
    console.error('[invoices] could not read quote money for invoice seed:', err.message);
    return none;
  }
}

// POST / - Create invoice
router.post('/', async (req, res, next) => {
  try {
    const {
      customer_name, customer_email, customer_phone, customer_address,
      items, subtotal, tax, shipping, discount, total, notes, due_date, quote_id,
      deposit_percent, mockup_id, extra_mockups, cc_emails,
    } = req.body;

    // A bill needs a name and SOME way to reach the customer. Email is the
    // norm, but a walk-in paying by text link may only give a phone number
    // — the Quick Bill path sends the pay link by SMS in that case.
    const email = typeof customer_email === 'string' ? customer_email.trim() : '';
    const phone = typeof customer_phone === 'string' ? customer_phone.trim() : '';
    if (!customer_name || (!email && !phone)) {
      return res.status(400).json({ error: 'customer_name and an email or phone number are required' });
    }

    const cc = normalizeCcEmails(cc_emails);
    if (cc.error) return res.status(400).json({ error: cc.error });

    const invoice_number = await generateInvoiceNumber();
    const totalNum = Number(total) || 0;
    const depositPct = Math.max(0, Math.min(100, parseInt(deposit_percent, 10) || 0));

    // Money already collected on the order this bill is written against.
    // A customer who accepted a quote paid its deposit through Stripe on
    // the QUOTE; when the admin later converts that quote into an invoice,
    // the invoice used to open with amount_paid 0 and the emailed Pay Now
    // asked for the deposit a second time. Seed the invoice with what the
    // quote already collected — but only on the first bill for the order,
    // so a second invoice on the same job doesn't double-credit it.
    const carried = await carriedQuotePayment(quote_id);
    const amountPaid = Math.min(totalNum, carried.amount);
    const amount_due = +(totalNum - amountPaid).toFixed(2);
    const seedPayments = amountPaid > 0
      ? [{ amount: amountPaid, method: carried.method, date: carried.date, note: 'Collected on the quote before this invoice was written' }]
      : [];

    const { rows } = await pool.query(
      `INSERT INTO invoices
        (invoice_number, customer_name, customer_email, customer_phone, customer_address,
         items, subtotal, tax, shipping, discount, total, amount_paid, amount_due,
         notes, due_date, quote_id, status, deposit_percent, mockup_id, extra_mockups, cc_emails, payments)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$20,$12,$13,$14,$15,'draft',$16,$17,$18::jsonb,$19::jsonb,$21::jsonb)
       RETURNING *`,
      [
        invoice_number, customer_name, email || null, phone || null,
        (customer_address && customer_address !== '') ? (typeof customer_address === 'string' ? JSON.stringify({ address: customer_address }) : JSON.stringify(customer_address)) : null,
        JSON.stringify(items || []), Number(subtotal) || 0, Number(tax) || 0, Number(shipping) || 0, Number(discount) || 0, totalNum,
        amount_due, notes || null, due_date || null, quote_id || null, depositPct,
        mockup_id ? Number(mockup_id) : null,
        JSON.stringify(cleanExtraMockups(extra_mockups)),
        JSON.stringify(cc.emails),
        amountPaid,
        JSON.stringify(seedPayments),
      ]
    );

    // Every invoice carries an order number (TSB-<quote id>). One written
    // without a quote behind it gets an order opened for it now, so the
    // number is on the invoice from the first send.
    const invoice = rows[0];
    if (invoice.quote_id == null) {
      try {
        // Opening the order also copies the invoice's artwork onto it.
        invoice.quote_id = await ensureOrderForInvoice(invoice);
      } catch (err) {
        // The invoice is saved either way; the admin can link an order by hand.
        console.error(`[invoices] could not open an order for ${invoice.invoice_number}:`, err.message);
      }
    } else {
      // Written against an order that already exists, so nothing opened it —
      // mirror the artwork across anyway, or the order keeps an empty Art
      // column while the proof sits on the invoice.
      await syncInvoiceArtworkToOrder(invoice, invoice.quote_id).catch((err) => {
        console.error(`[invoices] artwork sync failed for ${invoice.invoice_number}:`, err.message);
      });
    }

    // A new invoice can also be attached to an already-paid order. Its new
    // balance must reopen the order's final-payment marker.
    await promoteOrderForInvoicePayment(invoice.quote_id);
    res.status(201).json(invoice);
  } catch (err) {
    next(err);
  }
});

// PUT /:id - Update invoice
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      customer_name, customer_email, customer_phone, customer_address,
      items, subtotal, tax, shipping, discount, total, notes, due_date, status,
      deposit_percent, mockup_id, extra_mockups, cc_emails, quote_id,
    } = req.body;

    // Additional addresses that ride along on every customer-facing send
    // for this invoice. null is a COALESCE no-op, so an untouched field
    // leaves the existing list alone.
    let ccJson = null;
    if (cc_emails !== undefined) {
      const cc = normalizeCcEmails(cc_emails);
      if (cc.error) return res.status(400).json({ error: cc.error });
      ccJson = JSON.stringify(cc.emails);
    }

    const existing = await pool.query('SELECT * FROM invoices WHERE id = $1', [id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });

    const inv = existing.rows[0];
    const newTotal = total !== undefined ? Number(total) : Number(inv.total);
    const newAmountPaid = Number(inv.amount_paid);
    const newAmountDue = +(newTotal - newAmountPaid).toFixed(2);

    // A total change can invalidate a payment-derived status: raising the
    // total on a 'paid' invoice reopens a balance, and lowering it on a
    // 'partial' one can settle it. Recompute unless the caller is
    // explicitly setting a status.
    let newStatus = status || null;
    if (!newStatus && newAmountPaid > 0 && ['paid', 'partial'].includes(inv.status)) {
      newStatus = newAmountDue <= 0 ? 'paid' : 'partial';
    }

    const { rows } = await pool.query(
      `UPDATE invoices SET
        customer_name = COALESCE($2, customer_name),
        customer_email = COALESCE($3, customer_email),
        customer_phone = COALESCE($4, customer_phone),
        customer_address = COALESCE($5, customer_address),
        items = COALESCE($6, items),
        subtotal = COALESCE($7, subtotal),
        tax = COALESCE($8, tax),
        shipping = COALESCE($9, shipping),
        discount = COALESCE($10, discount),
        total = COALESCE($11, total),
        amount_due = $12,
        notes = COALESCE($13, notes),
        due_date = COALESCE($14, due_date),
        status = COALESCE($15, status),
        deposit_percent = COALESCE($16, deposit_percent),
        mockup_id = COALESCE($17, mockup_id),
        extra_mockups = COALESCE($18::jsonb, extra_mockups),
        cc_emails = COALESCE($19::jsonb, cc_emails),
        -- Order link: only touched when the request names it (null unlinks).
        quote_id = CASE WHEN $21::boolean THEN $20::integer ELSE quote_id END,
        updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        customer_name || null, customer_email || null, customer_phone,
        (customer_address && customer_address !== '') ? (typeof customer_address === 'string' ? JSON.stringify({ address: customer_address }) : JSON.stringify(customer_address)) : null,
        items ? JSON.stringify(items) : null, subtotal !== undefined ? Number(subtotal) : null,
        tax !== undefined ? Number(tax) : null, shipping !== undefined ? Number(shipping) : null,
        discount !== undefined ? Number(discount) : null, total !== undefined ? Number(total) : null,
        newAmountDue, notes, due_date, newStatus,
        deposit_percent !== undefined ? Math.max(0, Math.min(100, parseInt(deposit_percent, 10) || 0)) : null,
        mockup_id !== undefined ? (mockup_id ? Number(mockup_id) : null) : null,
        extra_mockups !== undefined ? JSON.stringify(cleanExtraMockups(extra_mockups)) : null,
        ccJson,
        quote_id !== undefined && quote_id !== null && quote_id !== '' ? (parseInt(quote_id, 10) || null) : null,
        quote_id !== undefined,
      ]
    );

    // Invoice totals are editable after payment. Keep the linked order's
    // payment stamps aligned when an edit settles or reopens a balance.
    await promoteOrderForInvoicePayment(rows[0].quote_id);

    // Art is usually attached to an invoice well after the order was opened,
    // so copying at creation alone would still leave the order's Art column
    // empty. Best-effort: the invoice is saved either way.
    const saved = rows[0];
    if (saved.quote_id != null && (mockup_id !== undefined || extra_mockups !== undefined)) {
      await syncInvoiceArtworkToOrder(saved, saved.quote_id).catch((err) => {
        console.error(`[invoices] artwork sync failed for ${saved.invoice_number}:`, err.message);
      });
    }

    res.json(saved);
  } catch (err) {
    next(err);
  }
});

// POST /:id/send - Email the invoice with a Pay Now link.
// The link points at the invoice page, which mints the Stripe session on
// click (see createInvoiceCheckoutSession for why it is not minted here).
// What gets charged — deposit vs. balance vs. full — is decided at that
// point by computeAmountOwed, so re-sending an invoice after a partial
// payment naturally asks for the remainder.
router.post('/:id/send', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { rows } = await pool.query(
      `SELECT i.*, m.preview_image_url AS mockup_preview_url,
              COALESCE(m.preview_image_url_back, m.back_preview_image_url) AS mockup_preview_url_back,
              m.preview_image_url_sleeve AS mockup_preview_url_sleeve,
              m.preview_image_url_sleeve_left AS mockup_preview_url_sleeve_left
         FROM invoices i
         LEFT JOIN mockups m ON m.id = i.mockup_id
        WHERE i.id = $1`,
      [id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });

    const invoice = rows[0];
    if (!invoice.customer_email) {
      return res.status(400).json({ error: 'No email address on this invoice' });
    }

    const owed = computeAmountOwed(invoice);
    const { paymentType } = owed;

    // If nothing is owed, send a receipt (no Pay Now button).
    const isReceipt = owed.amount <= 0;

    // Link to the invoice page, NOT a Stripe session URL. Sessions expire 24h
    // after creation, so a session minted here was dead by the time most
    // customers got round to paying. The invoice page mints a fresh one on
    // click, so this link stays good for the life of the invoice.
    const paymentUrl = isReceipt ? null : `${DOMAIN}/invoice/view/${id}`;

    const subject = isReceipt
      ? `Receipt for Invoice ${invoice.invoice_number} from TShirt Brothers`
      : paymentType === 'deposit'
      ? `Deposit due — Invoice ${invoice.invoice_number} from TShirt Brothers`
      : paymentType === 'balance'
      ? `Balance due — Invoice ${invoice.invoice_number} from TShirt Brothers`
      : `Invoice ${invoice.invoice_number} from TShirt Brothers`;

    const html = await buildInvoiceEmailHtml(invoice, paymentUrl);

    // Resend REPORTS send failures in the response rather than throwing them,
    // so a bare `await` reads a rejected send as a successful one and the
    // surrounding try/catch never fires. This route used to mark the invoice
    // 'sent' and answer 200 on that path, so an unverified sending domain, a
    // bad recipient, or a rate limit looked exactly like a delivered email
    // while the customer got nothing.
    //
    // Config problems DO throw (getResend() with no RESEND_API_KEY), so both
    // shapes are collected here and reported the same way.
    let sendError = null;
    try {
      ({ error: sendError } = await getResend().emails.send({
        from: FROM_EMAIL,
        to: mailRecipients(invoice),
        bcc: ARCHIVE_BCC ? [ARCHIVE_BCC] : undefined,
        subject,
        html,
      }));
    } catch (err) {
      sendError = err;
    }

    if (sendError) {
      console.error(
        `[Invoice] Resend rejected invoice ${invoice.invoice_number} to ${invoice.customer_email}:`,
        sendError,
      );
      // Said here rather than thrown, because the generic error middleware
      // replaces err.message with "Internal server error" in production and
      // the reason is the whole point.
      return res.status(502).json({
        error: `Could not email this invoice: ${sendError.message || 'the mail provider rejected it.'}`,
      });
    }

    // Only now is the invoice genuinely sent.
    // Don't downgrade a paid invoice back to 'sent'; just bump sent_at.
    const updated = await pool.query(
      isReceipt
        ? `UPDATE invoices SET sent_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`
        // Re-sending a balance request must not relabel a 'partial' invoice
        // as merely 'sent' — the badge would then hide that money came in.
        : `UPDATE invoices
              SET status = CASE WHEN amount_paid > 0 AND amount_due > 0 THEN 'partial' ELSE 'sent' END,
                  sent_at = NOW(), updated_at = NOW()
            WHERE id = $1 RETURNING *`,
      [id]
    );

    console.log(`[Invoice] Sent invoice ${invoice.invoice_number} to ${invoice.customer_email}`);
    res.json(updated.rows[0]);
  } catch (err) {
    next(err);
  }
});

// POST /:id/record-payment - Record manual payment
router.post('/:id/record-payment', async (req, res, next) => {
  try {
    const { id } = req.params;
    // card_fee is optional and only meaningful for a card payment taken
    // outside Stripe Checkout (a terminal, a phone order): it is recorded
    // alongside the payment, never added to it, so the printed invoice can
    // show what the customer's statement will say.
    const { amount, method, overpay_ok, card_fee } = req.body;

    if (!amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      return res.status(400).json({ error: 'A positive amount is required' });
    }

    const { rows: existing } = await pool.query('SELECT * FROM invoices WHERE id = $1', [id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Invoice not found' });

    const invoice = existing[0];
    // Match Stripe's cent rounding before deciding whether the balance is
    // settled. For example, 25.07 + 25.06 can otherwise leave a tiny positive
    // floating-point remainder on a 50.13 invoice and keep it 'partial'.
    const newAmountPaid = +(Number(invoice.amount_paid) + Number(amount)).toFixed(2);
    const newAmountDue = +(Number(invoice.total) - newAmountPaid).toFixed(2);

    // Refuse a payment that would take the invoice past its total unless the
    // caller says it meant to. Two invoices had already drifted this way by
    // 2026-11-02 — a payment already collected through Stripe got recorded a
    // second time by hand, and amount_paid just kept adding. Invoice 96 ended
    // up printing "Paid -$3,844.19" against a $1,996.02 total on the
    // customer's own PDF. Nothing downstream validates amount_paid, so the
    // only place to catch it is here, before the row is written.
    if (!overpay_ok && newAmountPaid > Number(invoice.total) + 0.01) {
      return res.status(409).json({
        error:
          `That payment would take this invoice to $${newAmountPaid.toFixed(2)} ` +
          `against a total of $${Number(invoice.total).toFixed(2)}. ` +
          `$${Number(invoice.amount_paid).toFixed(2)} is already recorded — ` +
          `check whether this payment was logged when it cleared Stripe.`,
        already_paid: Number(invoice.amount_paid),
        total: Number(invoice.total),
        would_become: newAmountPaid,
        overpay_ok_required: true,
      });
    }
    // Flip to 'partial' when some — but not all — of the total has been
    // paid, so the UI can show a distinct status badge and the admin can
    // see at a glance which invoices have a balance still due.
    const newStatus = newAmountDue <= 0
      ? 'paid'
      : (newAmountPaid > 0 ? 'partial' : invoice.status);

    // Store payment in a JSON array
    const payments = typeof invoice.payments === 'string'
      ? JSON.parse(invoice.payments)
      : (invoice.payments || []);
    const recordedFee = Number(card_fee);
    payments.push({
      amount: Number(amount),
      method: method || 'manual',
      date: new Date().toISOString(),
      ...(Number.isFinite(recordedFee) && recordedFee > 0
        ? { card_fee: +recordedFee.toFixed(2) }
        : {}),
    });

    const { rows } = await pool.query(
      `UPDATE invoices SET
        amount_paid = $2,
        amount_due = $3,
        status = $4,
        payments = $5,
        updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, newAmountPaid, Math.max(0, newAmountDue), newStatus, JSON.stringify(payments)]
    );

    // An invoice is a quote written by hand, so its order row opens unpaid
    // and only money turns it into an order. This is one of the two places
    // money lands on an invoice (the other is the Stripe webhook).
    await promoteOrderForInvoicePayment(invoice.quote_id);

    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /:id - Delete any invoice
router.delete('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await pool.query('DELETE FROM invoices WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// Archive/restore an invoice — archived invoices leave the pipeline and
// invoice lists (mirrors the quote archive added the same day).
router.post('/:id/archive', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE invoices SET archived_at = NOW(), archive_reason = $2 WHERE id = $1 AND archived_at IS NULL RETURNING id`,
      [req.params.id, String(req.body?.reason || 'archived').slice(0, 60)],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found or already archived' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.post('/:id/unarchive', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE invoices SET archived_at = NULL, archive_reason = NULL WHERE id = $1 RETURNING id`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
