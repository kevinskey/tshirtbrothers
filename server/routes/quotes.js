import express, { Router } from 'express';
import crypto from 'crypto';
import pool from '../db.js';
import { tokenMatches } from '../lib/acceptToken.js';
import { resolveOrderMoney } from '../lib/orderMoney.js';
import { loadOrderMoney } from '../lib/orderMoneyDb.js';
import { recordOptIn } from '../services/smsConsent.js';
import { notifyShipped } from '../services/shipNotify.js';
import { sendPushToAdmins, sendPushToUser } from '../services/push.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import {
  sendQuoteRequestNotification,
  sendQuoteRequestAckToCustomer,
  sendQuotePriceToCustomer,
  sendQuoteAcceptedNotification,
  sendQuoteStatusUpdate,
  sendBalanceDueToCustomer,
  sendQuoteUpdatedToCustomer,
  sendReviewRequestEmail,
  sendArtworkRequestToCustomer,
  sendArtworkReceivedToAdmin,
  sendArtworkHelpToAdmin,
  sendQuoteDeclinedToAdmin,
  quoteLang,
  normalizeCcEmails,
} from '../services/email.js';
import {
  smsNewQuoteToAdmin,
  smsQuotePriceToCustomer,
  smsQuoteAcceptedToAdmin,
  smsStatusUpdateToCustomer,
  smsReviewRequest,
} from '../services/sms.js';

import { uploadObject } from '../services/spaces.js';
import { sendMockupApprovalById } from './mockups.js';
import { ensureCustomer, isValidPhone } from '../lib/customers.js';

const router = Router();

// ── Auto-triage that stays current ─────────────────────────────────────────
// Re-classify a quote from its CURRENT rows (quote + line items) so the AI
// triage card never describes a version of the order that no longer exists.
// Debounced per quote: bulk item rebuilds (delete-all + N inserts) trigger
// one classification, not N. Fire-and-forget; failures only log.
const retriageTimers = new Map();

async function retriageQuote(quoteId) {
  try {
    const { rows } = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    const quote = rows[0];
    if (!quote) return;
    const { rows: items } = await pool.query(
      'SELECT product_name, color, quantity, unit_price FROM quote_items WHERE quote_id = $1 ORDER BY position',
      [quoteId]
    );
    const itemLines = items.map((it) =>
      `${it.quantity}x ${it.product_name || 'item'}${it.color ? ` (${it.color})` : ''}${it.unit_price ? ` @ $${it.unit_price}` : ''}`
    ).join('; ');
    const quoteText =
      `Status: ${quote.status}. Customer: ${quote.customer_name}. ` +
      `Total qty: ${quote.quantity}. Estimated total: ${quote.estimated_price ? `$${quote.estimated_price}` : 'not priced yet'}. ` +
      `Items: ${itemLines || quote.product_name || 'not specified'}. ` +
      `Notes: ${quote.notes || 'none'}. Date needed: ${quote.date_needed || 'not specified'}. ` +
      `Shipping: ${quote.shipping_method || 'pickup'}.`;

    const { default: OpenAI } = await import('openai');
    const client = new OpenAI({ baseURL: 'https://api.deepseek.com', apiKey: process.env.DEEPSEEK_API_KEY });
    const result = await client.chat.completions.create({
      model: 'deepseek-chat',
      temperature: 0.2,
      max_tokens: 400,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Classify this quote request for a custom apparel shop. Output JSON: {"urgency":"low"|"medium"|"high"|"rush","complexity":"simple"|"moderate"|"complex","estimated_hours":number,"summary":"one sentence"}. RUSH=under 7 days. HIGH=under 14 days or 100+ qty. COMPLEX=custom design, multi-location, special fabric. If already priced and accepted, urgency reflects the deadline only.' },
        { role: 'user', content: quoteText },
      ],
    });
    const triage = result.choices?.[0]?.message?.content;
    if (triage) {
      await pool.query('UPDATE quotes SET triage = $1 WHERE id = $2', [triage, quoteId]);
      console.log('[Triage] Quote #' + quoteId + ' re-classified:', triage.slice(0, 80));
    }
  } catch (err) {
    console.error('[Triage] failed for quote #' + quoteId + ':', err.message);
  }
}

function scheduleRetriage(quoteId, delayMs = 20_000) {
  if (!process.env.DEEPSEEK_API_KEY) return;
  const key = String(quoteId);
  clearTimeout(retriageTimers.get(key));
  retriageTimers.set(key, setTimeout(() => {
    retriageTimers.delete(key);
    void retriageQuote(quoteId);
  }, delayMs));
}

// POST /upload-design - Upload a design file for a quote (no auth required)
router.post('/upload-design', express.json({ limit: '20mb' }), async (req, res, next) => {
  try {
    const { imageBase64, filename, customerEmail } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 is required' });
    // A URL sent here would get base64-decoded into a garbage blob and
    // stored as a broken "image" — reject it so callers fail loudly.
    if (/^https?:\/\//i.test(String(imageBase64).trim())) {
      return res.status(400).json({ error: 'imageBase64 must be image data (data URL or base64), not a URL' });
    }

    if (!process.env.SPACES_KEY || !process.env.SPACES_SECRET) {
      return res.status(500).json({ error: 'File storage not configured' });
    }

    const safeName = (filename || 'design').replace(/[^a-zA-Z0-9.-]/g, '-');
    const folder = customerEmail
      ? `quote-designs/${customerEmail.replace(/[^a-zA-Z0-9]/g, '-')}`
      : 'quote-designs/anonymous';

    // Sniff the real content type from the bytes. This endpoint used to
    // stamp EVERYTHING `.png` + image/png, so customer PDFs/SVGs came
    // back as "images" that no <img> tag could render — broken admin
    // thumbnails and un-previewable files (quotes #133/#155/#17).
    const buf = Buffer.from(String(imageBase64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    const head = buf.subarray(0, 256).toString('latin1');
    const [ext, contentType] =
      head.startsWith('\x89PNG') ? ['png', 'image/png']
      : buf[0] === 0xff && buf[1] === 0xd8 ? ['jpg', 'image/jpeg']
      : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' ? ['webp', 'image/webp']
      : head.startsWith('GIF8') ? ['gif', 'image/gif']
      : head.startsWith('%PDF-') ? ['pdf', 'application/pdf']
      : /^\s*(<\?xml|<svg)/i.test(head) ? ['svg', 'image/svg+xml']
      : ['png', 'image/png'];

    const key = `${folder}/${safeName}-${Date.now()}.${ext}`;
    const url = await uploadObject({ key, body: buf, contentType });
    res.json({ url });
  } catch (err) {
    next(err);
  }
});

// POST / - Create a new quote (no auth required)
router.post('/', async (req, res, next) => {
  try {
    const {
      customer_name,
      customer_email,
      customer_phone,
      product_id,
      product_name,
      color,
      sizes,
      print_areas,
      design_type,
      design_url,
      extra_design_urls,
      mockup_image_url,
      quantity,
      estimated_price,
      notes,
      shipping_address,
      date_needed,
      shipping_method,
    } = req.body;

    if (!customer_name || !customer_email || !quantity) {
      return res.status(400).json({
        error: 'customer_name, customer_email, and quantity are required',
      });
    }

    // Phone is required alongside email so the shop can always reach the
    // customer. Same rule the DTF store checkout enforces.
    if (!isValidPhone(customer_phone)) {
      return res.status(400).json({ error: 'customer_phone is required' });
    }

    // Optionally extract user_id from token if customer is logged in
    let userId = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const jwt = await import('jsonwebtoken');
        const decoded = jwt.default.verify(
          authHeader.split(' ')[1],
          process.env.JWT_SECRET
        );
        userId = decoded.id || decoded.userId || null;
      } catch {
        // Token invalid or expired — continue without user_id
      }
    }

    // Auto-add the customer to the users table on quote submission. The
    // quote form is the primary intake for new leads, so every submission
    // should land the person in the admin customer list. If a user already
    // exists for this email we just link the quote to them; otherwise we
    // create a customer row with a random password_hash (they can reset
    // via the forgot-password flow later). Failures here are non-fatal —
    // the quote must still save.
    if (!userId && customer_email) {
      const addr = shipping_address && typeof shipping_address === 'object' ? shipping_address : {};
      userId = await ensureCustomer({
        name: customer_name, email: customer_email, phone: customer_phone, address: addr,
      });
    }

    const result = await pool.query(
      `INSERT INTO quotes
        (customer_name, customer_email, customer_phone, product_id, product_name, color, sizes, print_areas, design_type, design_url, extra_design_urls, mockup_image_url, quantity, estimated_price, notes, user_id, shipping_address, date_needed, shipping_method)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING *`,
      [
        customer_name,
        customer_email,
        customer_phone || null,
        product_id || null,
        product_name || null,
        color || null,
        JSON.stringify(sizes || []),
        JSON.stringify(print_areas || []),
        design_type || null,
        design_url || null,
        JSON.stringify(Array.isArray(extra_design_urls) ? extra_design_urls : []),
        mockup_image_url || null,
        quantity,
        estimated_price || null,
        notes || null,
        userId,
        shipping_address ? JSON.stringify(shipping_address) : null,
        date_needed || null,
        shipping_method || 'pickup',
      ]
    );

    const quote = result.rows[0];

    // Auto-create a placeholder line item so the admin drawer never
    // shows the "No product on this quote yet" state. The item carries
    // the top-level product / sizes / quantity / estimated-price
    // snapshot; admins can then edit or replace it via the line-items
    // editor. Non-fatal — the quote must still save.
    try {
      const perUnit = (
        estimated_price != null &&
        Number(estimated_price) > 0 &&
        Number(quantity) > 0
      ) ? Number(estimated_price) / Number(quantity) : null;
      await pool.query(
        `INSERT INTO quote_items
           (quote_id, position, product_id, product_name, color,
            sizes, quantity, print_areas, design_url,
            unit_price, line_total)
         VALUES ($1, 0, $2, $3, $4,
                 $5::jsonb, $6, $7::jsonb, $8,
                 $9, $10)`,
        [
          quote.id,
          product_id || null,
          product_name || null,
          color || null,
          JSON.stringify(Array.isArray(sizes) ? sizes : []),
          Number(quantity) || 0,
          JSON.stringify(Array.isArray(print_areas) ? print_areas : []),
          design_url || null,
          perUnit != null ? perUnit.toFixed(2) : null,
          estimated_price != null && Number(estimated_price) > 0 ? Number(estimated_price).toFixed(2) : null,
        ],
      );
    } catch (err) {
      console.error(`[quotes] placeholder line item insert failed for quote ${quote.id}:`, err.message);
    }

    // Fire-and-forget: notify admin of new quote
    sendQuoteRequestNotification(quote).catch(() => {});
    smsNewQuoteToAdmin(quote).catch(() => {});

    // ...and the customer. This block notified the SHOP and nobody else, so
    // the person who had just typed in their details heard nothing until a
    // human got round to pricing it — which is exactly when they open a
    // second tab and fill in a national printer's form. Fire-and-forget and
    // stamped, so a mail hiccup can never fail the submission itself.
    // Record marketing-SMS consent against the phone number, not the quote:
    // the same number turns up on many quotes with no account behind any of
    // them, and both consent and opt-out have to hold across all of them.
    if (req.body?.sms_consent === true && quote.customer_phone) {
      recordOptIn(quote.customer_phone, {
        source: 'quote_form',
        text: 'Text me order updates and the occasional offer. Msg & data rates may apply. '
            + "Reply STOP to opt out — consent isn't required to order.",
      })
        .then(() => pool.query(
          `UPDATE quotes SET sms_consent_at = NOW(), sms_consent_source = 'quote_form' WHERE id = $1`,
          [quote.id],
        ))
        .catch((err) => console.error(`[quotes] sms consent write failed for ${quote.id}:`, err.message));
    }

    if (quote.customer_email) {
      sendQuoteRequestAckToCustomer(quote)
        .then(() => pool.query(
          'UPDATE quotes SET request_ack_sent_at = NOW() WHERE id = $1', [quote.id],
        ))
        .catch((err) => console.error(`[quotes] request ack failed for ${quote.id}:`, err.message));
    }
    sendPushToAdmins({
      title: 'New quote request',
      body: `${quote.customer_name || 'Customer'} — ${quote.product_name || 'custom order'}${quote.quantity ? ` ×${quote.quantity}` : ''}`,
      data: { type: 'quote', id: quote.id },
    }).catch(() => {});

    // Fire-and-forget: auto-triage the quote with AI (debounced helper —
    // the same one item edits use, so triage stays current after changes).
    scheduleRetriage(quote.id, 2000);

    res.status(201).json(quote);
  } catch (err) {
    next(err);
  }
});

// GET / - List all quotes (admin only)
// Shared aggregation: attach an ordered `items` array to each quote row by
// pulling rows from quote_items via a lateral subquery. Returned as `[]`
// when a quote has no items (shouldn't happen post-backfill, but defensive).
const QUOTE_ITEMS_SUBQUERY = `
  COALESCE((
    SELECT json_agg(json_build_object(
      'id',           qi.id,
      'position',     qi.position,
      'product_id',   qi.product_id,
      'product_name', qi.product_name,
      'color',        qi.color,
      'sizes',        qi.sizes,
      'quantity',     qi.quantity,
      'print_areas',  qi.print_areas,
      'design_url',   qi.design_url,
      'unit_price',   qi.unit_price,
      'line_total',   qi.line_total,
      'notes',        qi.notes,
      'item_type',    qi.item_type
    ) ORDER BY qi.position, qi.id)
    FROM quote_items qi
    WHERE qi.quote_id = quotes.id
  ), '[]'::json) AS items
`;

// Every invoice linked to the quote, so resolveOrderMoney can decide what
// the job really costs without a second round trip per row. Selected as one
// aggregated column rather than a join so quotes.* stays one row per quote.
const QUOTE_INVOICES_SUBQUERY = `
  COALESCE((
    SELECT json_agg(json_build_object(
      'id',             i.id,
      'invoice_number', i.invoice_number,
      'status',         i.status,
      'total',          i.total,
      'amount_paid',    i.amount_paid
    ) ORDER BY i.id)
    FROM invoices i
    WHERE i.quote_id = quotes.id
  ), '[]'::json) AS invoice_rows
`;

/**
 * Attach the resolved `money` block to a quote row (or rows) on its way out
 * of the API. Stage 1 of making the invoice authoritative: every consumer
 * can read one trustworthy number instead of doing its own arithmetic on
 * estimated_price / deposit_amount. The legacy columns still ship unchanged
 * so nothing breaks while readers migrate.
 *
 * `invoice_rows` is dropped from the payload — it exists only to feed the
 * resolver, and shipping it would invite a second source of truth.
 */
function withOrderMoney(row) {
  if (!row) return row;
  const { invoice_rows: invoiceRows, ...rest } = row;
  return { ...rest, money: resolveOrderMoney(row, invoiceRows || []) };
}


router.get('/admin/referral-analytics', authenticate, adminOnly, async (req, res, next) => {
  try {
    const days = [30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const allowed = new Set(['chatgpt','perplexity','gemini','copilot','claude','other_ai','google_ai','google_search','google_maps','organic_search','social','referral','direct','repeat','drove_by','shirt','other']);
    const groups = new Map();
    const bucket = key => {
      const channel = allowed.has(key) ? key : 'unknown';
      if (!groups.has(channel)) groups.set(channel, { channel, sessions: 0, quotes: 0, completed: 0, paid: 0, collected: 0 });
      return groups.get(channel);
    };
    const visits = await pool.query(`SELECT data->>'channel' AS channel, count(*)::int AS sessions
      FROM activity_events WHERE event = 'discovery_source'
      AND created_at >= NOW() - $1::int * INTERVAL '1 day' GROUP BY 1`, [days]);
    for (const row of visits.rows) bucket(row.channel).sessions += row.sessions;
    const quotes = await pool.query(`SELECT quotes.id, quotes.status, quotes.estimated_price,
      quotes.deposit_amount, quotes.accepted_at, quotes.balance_paid_at, a.reported, a.detected,
      COALESCE((SELECT json_agg(json_build_object('status', i.status, 'total', i.total,
      'amount_paid', i.amount_paid, 'amount_due', i.amount_due)) FROM invoices i
      WHERE i.quote_id = quotes.id), '[]'::json) AS invoice_rows
      FROM quotes LEFT JOIN LATERAL (
        SELECT data->>'self_reported' AS reported, data->>'detected_channel' AS detected
        FROM activity_events WHERE event = 'quote_attribution'
        AND data->>'quote_id' = quotes.id::text AND lower(email) = lower(quotes.customer_email)
        ORDER BY created_at DESC LIMIT 1
      ) a ON TRUE WHERE quotes.created_at >= NOW() - $1::int * INTERVAL '1 day'`, [days]);
    for (const q of quotes.rows) {
      const row = bucket(q.reported || q.detected);
      const money = resolveOrderMoney(q, q.invoice_rows);
      row.quotes++;
      if (q.status === 'completed') row.completed++;
      if (money.collected > 0) row.paid++;
      row.collected += Math.round(money.collected * 100);
    }
    res.json({ days, channels: [...groups.values()].map(row => ({ ...row, collected: row.collected / 100 })) });
  } catch (err) { next(err); }
});

router.get('/', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { status, search, sort } = req.query;

    const conditions = [];
    const params = [];

    // The archive is its own view: status=archived shows only archived
    // quotes; every other view hides them so expired quotes leave the
    // pipeline entirely.
    // Columns must be quotes-qualified: the blanks-PO LATERAL join (bp)
    // also has a status column, and a bare `status = ...` makes Postgres
    // reject the whole query as ambiguous — which blanked every status tab.
    if (status === 'archived') {
      conditions.push('quotes.archived_at IS NOT NULL');
    } else if (status === 'deposit_paid') {
      // The "Deposit Paid" tab: every quote where money has actually been
      // received, whatever stage it's in now. deposit_amount alone is NOT
      // evidence — send-price stamps it with the 50% ask on every quoted
      // quote; the payment webhook is what sets accepted_at / 'accepted'.
      // Status is not evidence either: admins can advance a quote through
      // production manually, which is exactly how Quote #270 showed up here
      // with zero dollars collected (no Stripe charge, accepted_at NULL).
      conditions.push(`quotes.archived_at IS NULL AND (
        quotes.accepted_at IS NOT NULL OR quotes.balance_paid_at IS NOT NULL
      )`);
    } else {
      conditions.push('quotes.archived_at IS NULL');
      if (status) {
        params.push(status);
        conditions.push(`quotes.status = $${params.length}`);
      }
    }

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(quotes.customer_name ILIKE $${params.length} OR quotes.customer_email ILIKE $${params.length} OR quotes.product_name ILIKE $${params.length})`);
    }

    let orderClause = 'ORDER BY quotes.created_at DESC';
    if (sort === 'date_needed') {
      orderClause = 'ORDER BY quotes.date_needed ASC NULLS LAST, quotes.created_at DESC';
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    // Latest real blanks PO per quote, so the list can show whether blanks
    // were ordered (and shipped/received) without opening Purchasing.
    const query = `
      SELECT quotes.*, ${QUOTE_ITEMS_SUBQUERY}, ${QUOTE_INVOICES_SUBQUERY},
             bp.status AS blanks_status, bp.po_number AS blanks_po_number
        FROM quotes
        LEFT JOIN LATERAL (
          SELECT status, po_number FROM purchase_orders
           WHERE quote_id = quotes.id AND is_test = FALSE
           ORDER BY created_at DESC LIMIT 1
        ) bp ON TRUE
        ${whereClause} ${orderClause}`;

    const result = await pool.query(query, params);
    res.json(result.rows.map(withOrderMoney));
  } catch (err) {
    next(err);
  }
});

// GET /:id — single quote with items. Admin-only.
// Public summary for the customer-facing payment-choice page. Requires
// the accept_token from the original email so we don't leak quote data
// to anyone who guesses the numeric id. Returns ONLY the fields the
// payment screen needs — not the admin payload.
router.get('/:id/public', async (req, res, next) => {
  try {
    const token = req.query.token;
    if (!token) return res.status(400).json({ error: 'token is required' });
    const result = await pool.query(
      `SELECT id, customer_name, product_name, estimated_price, deposit_amount,
              balance_paid_at, accepted_at, archived_at, status, accept_token,
              mockup_image_url, mockup_image_url_back,
              mockup_image_url_sleeve, mockup_image_url_sleeve_left,
              extra_mockups
       FROM quotes WHERE id = $1`,
      [req.params.id],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const q = result.rows[0];
    if (!tokenMatches(q.accept_token, token)) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    // Someone paying a deposit should be able to see what they are paying
    // for. The mockups table is the lossless record, so read the set through
    // quote_id and fall back to the quote's own columns if it has none.
    let mockups = [];
    try {
      const { rows } = await pool.query(
        `SELECT id, name, preview_image_url, preview_image_url_back, back_preview_image_url,
                preview_image_url_sleeve, preview_image_url_sleeve_left
           FROM mockups WHERE quote_id = $1 ORDER BY id ASC`,
        [req.params.id],
      );
      mockups = rows.map((m) => ({
        id: m.id,
        name: m.name,
        front: m.preview_image_url,
        back: m.preview_image_url_back || m.back_preview_image_url || null,
        sleeve: m.preview_image_url_sleeve,
        sleeve_left: m.preview_image_url_sleeve_left,
      }));
    } catch (err) {
      console.error(`[quotes] public mockup lookup failed for ${req.params.id}:`, err.message);
    }
    if (mockups.length === 0 && q.mockup_image_url) {
      mockups = [{
        id: null,
        name: null,
        front: q.mockup_image_url,
        back: q.mockup_image_url_back,
        sleeve: q.mockup_image_url_sleeve,
        sleeve_left: q.mockup_image_url_sleeve_left,
      }];
    }

    // The itemised order, so the checkout screen shows what is being paid for.
    const { quoteProductData } = await import('../services/quoteProductData.js');
    const product = await quoteProductData(req.params.id);

    // Don't echo the token back.
    const { accept_token: _t, ...safe } = q;
    res.json({ ...safe, mockups, items: product?.items ?? [] });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT quotes.*, ${QUOTE_ITEMS_SUBQUERY}, ${QUOTE_INVOICES_SUBQUERY} FROM quotes WHERE id = $1`,
      [req.params.id],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json(withOrderMoney(result.rows[0]));
  } catch (err) {
    next(err);
  }
});

// ─── Line items CRUD ────────────────────────────────────────────────
// All admin-only. Items are rendered against the quote on every read via
// QUOTE_ITEMS_SUBQUERY above, so these routes only need to mutate.

// Helper: total quantity from a sizes array of {size, quantity}.
function totalQtyFromSizes(sizes) {
  if (!Array.isArray(sizes)) return 0;
  return sizes.reduce((n, s) => n + (Number(s?.quantity) || 0), 0);
}

// Line items are either garments ('product') or non-apparel charge lines
// ('fee' — delivery, bagging, gift wrap, art, digitizing, misc). Anything
// unrecognised is a product: the column is NOT NULL, and mistyping a garment
// as a fee would quietly drop it from the quote's garment count.
function normalizeItemType(v) {
  return String(v ?? '').toLowerCase() === 'fee' ? 'fee' : 'product';
}

// Helper: compute line_total when not explicitly given.
function deriveLineTotal({ unit_price, quantity, line_total }) {
  if (line_total != null && line_total !== '') return Number(line_total);
  const u = Number(unit_price);
  const q = Number(quantity);
  if (Number.isFinite(u) && Number.isFinite(q)) return Math.round(u * q * 100) / 100;
  return null;
}

// After any items mutation, mirror the items' aggregates onto the legacy
// quotes columns (estimated_price, quantity, product_id, product_name) so
// every read path that still uses those columns — price email, customer
// accept page, invoice generation, the Send Price modal's header summary —
// reflects whatever the admin shaped the quote into. The "first" item by
// position drives the single-row product fields; SUMs cover the totals.
async function rebuildQuoteTotals(quoteId, client = pool) {
  await client.query(
    `UPDATE quotes q
       SET estimated_price = COALESCE((
             SELECT SUM(line_total) FROM quote_items WHERE quote_id = $1
           ), q.estimated_price),
           quantity = COALESCE((
             SELECT SUM(quantity) FROM quote_items
               WHERE quote_id = $1 AND item_type <> 'fee'
           ), q.quantity),
           product_id = COALESCE((
             SELECT product_id FROM quote_items
               WHERE quote_id = $1 AND item_type <> 'fee'
               ORDER BY position, id LIMIT 1
           ), q.product_id),
           product_name = COALESCE((
             SELECT product_name FROM quote_items
               WHERE quote_id = $1 AND item_type <> 'fee'
               ORDER BY position, id LIMIT 1
           ), q.product_name)
     WHERE q.id = $1`,
    [quoteId],
  );
  // Keep the 50% deposit ask in step with the new total. send-price stamps
  // deposit_amount and the payment webhook overwrites it with what was
  // actually paid — but item edits in between left it frozen at the old
  // total's 50%, so the admin modal showed e.g. $13.47 due on a $660 quote.
  // Only pre-deposit stages refresh: once money has moved (accepted_at or
  // any post-deposit status), deposit_amount is a payment record, not an ask.
  await client.query(
    `UPDATE quotes
        SET deposit_amount = ROUND(estimated_price * 0.5, 2)
      WHERE id = $1
        AND accepted_at IS NULL
        AND status IN ('pending', 'quoted')
        AND estimated_price IS NOT NULL`,
    [quoteId],
  );
}

// POST /:id/items — add a line item.
router.post('/:id/items', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      product_id   = null,
      product_name = null,
      color        = null,
      sizes        = [],
      quantity, // optional — derived from sizes if absent
      print_areas  = [],
      design_url   = null,
      unit_price   = null,
      line_total,
      notes        = null,
      position,
      item_type,
    } = req.body || {};

    const exists = await pool.query('SELECT 1 FROM quotes WHERE id = $1', [id]);
    if (exists.rowCount === 0) return res.status(404).json({ error: 'Quote not found' });

    const qty = Number.isFinite(Number(quantity)) ? Number(quantity) : totalQtyFromSizes(sizes);
    const lt  = deriveLineTotal({ unit_price, quantity: qty, line_total });

    // Default position: append after current last.
    const posRes = await pool.query(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM quote_items WHERE quote_id = $1',
      [id],
    );
    const pos = Number.isFinite(Number(position)) ? Number(position) : posRes.rows[0].next;

    const inserted = await pool.query(
      `INSERT INTO quote_items
         (quote_id, position, product_id, product_name, color, sizes, quantity,
          print_areas, design_url, unit_price, line_total, notes, item_type)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10,$11,$12,$13)
       RETURNING *`,
      [id, pos, product_id, product_name, color, JSON.stringify(sizes),
       qty, JSON.stringify(print_areas), design_url, unit_price, lt, notes,
       normalizeItemType(item_type)],
    );

    await rebuildQuoteTotals(id);
    scheduleRetriage(id);
    res.status(201).json(inserted.rows[0]);
  } catch (err) {
    next(err);
  }
});

// PATCH /:id/items/:itemId — update a line item. Whitelisted fields only.
router.patch('/:id/items/:itemId', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id, itemId } = req.params;

    const allowed = ['product_id', 'product_name', 'color', 'sizes', 'quantity',
                     'print_areas', 'design_url', 'unit_price', 'line_total',
                     'notes', 'position', 'item_type'];
    const sets = [];
    const params = [];
    for (const key of allowed) {
      if (!(key in (req.body || {}))) continue;
      if (key === 'item_type') { params.push(normalizeItemType(req.body[key])); }
      else params.push(['sizes', 'print_areas'].includes(key)
        ? JSON.stringify(req.body[key] ?? [])
        : req.body[key]);
      sets.push(`${key} = $${params.length}${['sizes','print_areas'].includes(key) ? '::jsonb' : ''}`);
    }
    if (sets.length === 0) return res.status(400).json({ error: 'No editable fields supplied' });

    sets.push(`updated_at = NOW()`);
    params.push(itemId, id);

    const result = await pool.query(
      `UPDATE quote_items SET ${sets.join(', ')}
        WHERE id = $${params.length - 1} AND quote_id = $${params.length}
        RETURNING *`,
      params,
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Item not found' });

    // If qty or unit_price changed and line_total wasn't explicitly set, recompute it.
    const row = result.rows[0];
    if ('line_total' in (req.body || {}) === false &&
        ('unit_price' in (req.body || {}) || 'quantity' in (req.body || {}) || 'sizes' in (req.body || {}))) {
      const qty = Number.isFinite(Number(row.quantity)) && Number(row.quantity) > 0
        ? Number(row.quantity)
        : totalQtyFromSizes(row.sizes);
      const lt = deriveLineTotal({ unit_price: row.unit_price, quantity: qty, line_total: null });
      if (lt != null) {
        await pool.query('UPDATE quote_items SET quantity = $1, line_total = $2 WHERE id = $3',
          [qty, lt, itemId]);
      }
    }

    await rebuildQuoteTotals(id);
    const fresh = await pool.query('SELECT * FROM quote_items WHERE id = $1', [itemId]);
    scheduleRetriage(id);
    res.json(fresh.rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /:id/items/:itemId
router.delete('/:id/items/:itemId', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id, itemId } = req.params;
    const result = await pool.query(
      'DELETE FROM quote_items WHERE id = $1 AND quote_id = $2 RETURNING id',
      [itemId, id],
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Item not found' });
    await rebuildQuoteTotals(id);
    scheduleRetriage(id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// PUT /:id/items — replace the whole items list in one go. Easier for the
// admin edit modal: the client sends the full desired array and we diff.
router.put('/:id/items', authenticate, adminOnly, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items) return res.status(400).json({ error: 'items array required' });

    const exists = await client.query('SELECT 1 FROM quotes WHERE id = $1', [id]);
    if (exists.rowCount === 0) return res.status(404).json({ error: 'Quote not found' });

    await client.query('BEGIN');
    await client.query('DELETE FROM quote_items WHERE quote_id = $1', [id]);

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const qty = Number.isFinite(Number(it.quantity)) ? Number(it.quantity)
                : totalQtyFromSizes(it.sizes);
      const lt = deriveLineTotal({ unit_price: it.unit_price, quantity: qty, line_total: it.line_total });
      await client.query(
        `INSERT INTO quote_items
           (quote_id, position, product_id, product_name, color, sizes, quantity,
            print_areas, design_url, unit_price, line_total, notes, item_type)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
        [id, i, it.product_id ?? null, it.product_name ?? null, it.color ?? null,
         JSON.stringify(it.sizes ?? []), qty,
         JSON.stringify(it.print_areas ?? []), it.design_url ?? null,
         it.unit_price ?? null, lt, it.notes ?? null,
         normalizeItemType(it.item_type)],
      );
    }
    await rebuildQuoteTotals(id, client);
    await client.query('COMMIT');
    scheduleRetriage(id);

    const fresh = await pool.query(
      `SELECT quotes.*, ${QUOTE_ITEMS_SUBQUERY} FROM quotes WHERE id = $1`,
      [id],
    );
    res.json(fresh.rows[0]);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* noop */ }
    next(err);
  } finally {
    client.release();
  }
});

// PATCH /:id/admin-notes - Update admin private notes
// PATCH /:id/customer — fix who a quote belongs to. Exists because
// mockup→quote conversion can create quotes with customer_email = ''
// (see routes/mockups.js), which later breaks every customer-facing send.
router.patch('/:id/customer', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { customer_name, customer_email, customer_phone } = req.body;
    if (!customer_name && !customer_email && !customer_phone) {
      return res.status(400).json({ error: 'Nothing to update' });
    }
    const { rows } = await pool.query(
      `UPDATE quotes SET
         customer_name  = COALESCE(NULLIF($1, ''), customer_name),
         customer_email = COALESCE(NULLIF($2, ''), customer_email),
         customer_phone = COALESCE(NULLIF($3, ''), customer_phone)
       WHERE id = $4
       RETURNING id, customer_name, customer_email, customer_phone`,
      [customer_name || '', customer_email || '', customer_phone || '', req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json({ success: true, quote: rows[0] });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/admin-notes', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { admin_notes } = req.body;
    const result = await pool.query(
      'UPDATE quotes SET admin_notes = $1 WHERE id = $2 RETURNING id, admin_notes',
      [admin_notes || null, id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// POST /admin/send-price - Admin sends a price quote to the customer
router.post('/admin/send-price', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { quoteId, priceBreakdown, message, customerEmail, customerName, customerPhone } = req.body;

    console.log('[send-price] Received:', JSON.stringify({ quoteId, hasBreakdown: !!priceBreakdown, total: priceBreakdown?.total }));
    if (!quoteId || !priceBreakdown || priceBreakdown.total === undefined) {
      return res.status(400).json({
        error: 'quoteId and priceBreakdown (with total) are required',
      });
    }

    // Mockup-converted quotes can carry an empty customer_email ('' — the
    // column is NOT NULL), and Resend rejects a missing `to` AFTER we've
    // already flipped the quote to 'quoted'. Catch it here, before any
    // mutation, and let the caller supply the address in the same request.
    if (customerEmail !== undefined || customerName !== undefined || customerPhone !== undefined) {
      await pool.query(
        `UPDATE quotes SET
           customer_email = COALESCE(NULLIF($1, ''), customer_email),
           customer_name  = COALESCE(NULLIF($2, ''), customer_name),
           customer_phone = COALESCE(NULLIF($3, ''), customer_phone)
         WHERE id = $4`,
        [customerEmail || '', customerName || '', customerPhone || '', quoteId]
      );
    }
    const existing = await pool.query('SELECT customer_email FROM quotes WHERE id = $1', [quoteId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }
    if (!existing.rows[0].customer_email) {
      return res.status(400).json({
        error: 'Quote has no customer email — add one before sending (pass customerEmail or edit the quote).',
      });
    }

    // lineFees carries the quote's fee line items (digitizing, printing on
    // customer-supplied garments). They are part of the total, so they have
    // to survive this round-trip — the breakdown is what the customer email,
    // the accept page and the invoice all read back.
    const { basePrice, printingCost, designFee, rushFee, shipping, tax, taxExempt, taxRate, total, discountPct, discountReason, discountAmount, lineFees, lineFeesTotal } = priceBreakdown;

    // Accept token: minted once, then kept. Re-sending a price used to mint
    // a fresh token, which silently killed the link in the email the
    // customer already had.
    const acceptToken = crypto.randomBytes(32).toString('hex');
    const depositAmount = (Number(total) * 0.5).toFixed(2);

    // Update the quote. calculated_price is overwritten here too so the
    // admin-set total replaces the original auto-estimate — otherwise
    // reports and downstream readers can show a stale figure.
    const result = await pool.query(
      `UPDATE quotes
       SET estimated_price = $1,
           calculated_price = $1,
           status = 'quoted',
           accept_token = COALESCE(accept_token, $2),
           price_breakdown = $3,
           admin_message = $4,
           deposit_amount = $5
       WHERE id = $6
       RETURNING *`,
      [
        total,
        acceptToken,
        JSON.stringify({ basePrice, printingCost, designFee, rushFee, shipping, tax, taxExempt, taxRate, total, discountPct, discountReason, discountAmount, lineFees: lineFees || [], lineFeesTotal: lineFeesTotal || 0 }),
        message || null,
        depositAmount,
        quoteId,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = result.rows[0];

    // The admin's total is the price; make the line items say the same
    // thing. The customer's checkout page and the order page both list
    // quote_items, so an override that touched only estimated_price showed
    // "$666.90" on the line and "$642.00" in the total for the same shirts.
    await syncQuoteItemPricesToTotal(quoteId, {
      total: Number(total), tax: Number(tax) || 0, shipping: Number(shipping) || 0,
      lineFeesTotal: Number(lineFeesTotal) || 0,
    }).catch((err) => console.error(`[send-price] item price sync failed for quote ${quoteId}:`, err.message));

    // Send the price quote email to the customer. The price is saved either
    // way — a mail outage must not read as "the price didn't take", and the
    // admin can text the link instead. Reported, not thrown.
    let emailError = null;
    try {
    await sendQuotePriceToCustomer(quote, {
      basePrice,
      printingCost,
      designFee,
      rushFee,
      lineFees: lineFees || [],
      lineFeesTotal: lineFeesTotal || 0,
      discountPct,
      discountReason,
      discountAmount,
      shipping,
      tax,
      taxExempt,
      taxRate,
      total,
      message,
    });
    } catch (err) {
      emailError = err?.message || 'The mail provider rejected the message.';
      console.error(`[send-price] email failed for quote ${quoteId}:`, err);
    }
    smsQuotePriceToCustomer(quote, total).catch(() => {});
    sendPushToUser(quote.user_id, {
      title: 'Your quote is ready',
      body: `Quote #${quote.id} — $${Number(total).toFixed(2)}. Tap to review and accept.`,
      data: { type: 'quote-priced', id: quote.id },
    }).catch(() => {});

    res.json({ success: true, quote, ...(emailError ? { emailError } : {}) });
  } catch (err) {
    next(err);
  }
});

// Spread the admin's garment total across the quote's product lines so the
// per-line prices the customer sees add up to the figure they were sent.
// Fee lines keep their own totals; tax/shipping sit outside the lines.
async function syncQuoteItemPricesToTotal(quoteId, { total, tax, shipping, lineFeesTotal }) {
  const { rows } = await pool.query(
    `SELECT id, quantity, item_type FROM quote_items WHERE quote_id = $1 AND item_type <> 'fee' ORDER BY position`,
    [quoteId],
  );
  const garments = rows.filter((r) => Number(r.quantity) > 0);
  const qty = garments.reduce((n, r) => n + Number(r.quantity), 0);
  if (qty <= 0) return;
  const net = Math.max(0, Number(total) - Number(tax) - Number(shipping) - Number(lineFeesTotal));
  const unit = Math.round((net / qty) * 100) / 100;
  // Rounding remainder lands on the last line so the lines sum exactly.
  let remaining = Math.round(net * 100);
  for (let i = 0; i < garments.length; i++) {
    const r = garments[i];
    const q = Number(r.quantity);
    let lineCents = i === garments.length - 1 ? remaining : Math.round(unit * q * 100);
    lineCents = Math.max(0, Math.min(lineCents, remaining));
    remaining -= lineCents;
    await pool.query(
      'UPDATE quote_items SET unit_price = $1, line_total = $2, updated_at = NOW() WHERE id = $3',
      [Math.round((lineCents / q)) / 100, lineCents / 100, r.id],
    );
  }
}

// POST /accept/:id - Redirect customer to payment checkout (deposit required to accept)
router.post('/accept/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { token } = req.query;

    if (!token) {
      return res.status(400).json({ error: 'Token is required' });
    }

    // Look up the quote and validate the token
    const lookup = await pool.query(
      'SELECT * FROM quotes WHERE id = $1',
      [id]
    );

    if (lookup.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = lookup.rows[0];

    if (!tokenMatches(quote.accept_token, token)) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    // Quotes expire two weeks after the customer goes quiet — the scheduler
    // moves them to the non-responsive archive, after which the old accept
    // link must not lock in stale pricing.
    if (quote.archived_at) {
      return res.status(410).json({ error: 'This quote has expired (quotes are valid for 14 days). Please request a new quote — we\'d love to work with you.' });
    }

    if (quote.status === 'accepted') {
      return res.json({
        success: true,
        message: 'Quote has already been accepted',
        redirectUrl: `${process.env.DOMAIN || 'https://tshirtbrothers.com'}/quote/accepted/${id}`,
      });
    }

    // Redirect to payment checkout — 50% deposit is required to accept
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    res.json({
      success: true,
      message: 'Please pay the 50% deposit to accept this quote',
      redirectUrl: `${domain}/payment/checkout?quote=${id}&token=${token}`,
    });
  } catch (err) {
    next(err);
  }
});

// POST /decline/:id — the quote email has always carried a "Decline this
// quote" link, but the page behind it never existed: a customer's "no"
// simply 404'd and the shop kept following up with someone who had already
// walked away. Token-gated like /accept.
router.post('/decline/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const token = req.query.token || req.body?.token;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
    if (!token) return res.status(400).json({ error: 'Token is required' });

    const lookup = await pool.query('SELECT * FROM quotes WHERE id = $1', [id]);
    if (lookup.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = lookup.rows[0];
    if (!tokenMatches(quote.accept_token, token)) return res.status(403).json({ error: 'Invalid token' });
    if (quote.status === 'rejected') return res.json({ success: true, message: 'Quote already declined' });
    // Money has moved — declining is now a phone call, not a link click.
    if (quote.accepted_at || !['pending', 'reviewed', 'quoted'].includes(quote.status)) {
      return res.status(409).json({ error: 'This order is already underway. Call us at (470) 622-1392 and we\'ll sort it out.' });
    }

    await pool.query(
      `UPDATE quotes
          SET status = 'rejected',
              archived_at = COALESCE(archived_at, NOW()),
              archive_reason = 'customer_declined',
              notes = CASE WHEN $2 <> '' THEN COALESCE(notes || E'\n\n', '') || 'Customer declined: ' || $2 ELSE notes END
        WHERE id = $1`,
      [id, reason],
    );
    sendQuoteDeclinedToAdmin(quote, reason).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// ── Customer artwork request flow ───────────────────────────────────────
// Admin asks for artwork; customer gets a tokenized upload page that drops
// files straight onto the quote — no account, no email attachments to
// shepherd into the right folder by hand.

// POST /admin/:id/request-artwork — send (or re-send) the ask.
router.post('/admin/:id/request-artwork', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 2000) : '';
    const lookup = await pool.query('SELECT * FROM quotes WHERE id = $1', [id]);
    if (lookup.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    let quote = lookup.rows[0];
    if (!quote.customer_email) return res.status(400).json({ error: 'Quote has no customer email' });

    // The upload link reuses accept_token — same trust level as the pay
    // link, and older quotes that were never priced may not have one yet.
    if (!quote.accept_token) {
      const token = crypto.randomBytes(16).toString('hex');
      const upd = await pool.query('UPDATE quotes SET accept_token = $1 WHERE id = $2 RETURNING *', [token, id]);
      quote = upd.rows[0];
    }
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    const uploadUrl = `${domain}/quote/artwork/${id}?token=${quote.accept_token}`;
    await sendArtworkRequestToCustomer(quote, uploadUrl, { message, lang: quoteLang(quote) });
    res.json({ success: true, uploadUrl });
  } catch (err) {
    next(err);
  }
});

// GET /artwork/:id — what the upload page shows (token-gated).
router.get('/artwork/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, accept_token, customer_name, product_name, quantity, design_url, extra_design_urls, archived_at, customer_email, artwork_help_requested_at FROM quotes WHERE id = $1',
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const q = rows[0];
    if (!tokenMatches(q.accept_token, req.query.token)) return res.status(403).json({ error: 'Invalid token' });
    res.json({
      id: q.id,
      customer_name: q.customer_name,
      customer_email: q.customer_email,
      product_name: q.product_name,
      quantity: q.quantity,
      design_url: q.design_url,
      extra_design_urls: q.extra_design_urls || [],
      artwork_help_requested_at: q.artwork_help_requested_at,
    });
  } catch (err) {
    next(err);
  }
});

// POST /artwork/:id — attach uploaded file URLs to the quote. The files
// themselves went up through POST /upload-design (public, returns Spaces
// URLs); this endpoint only accepts URLs from our own bucket so the token
// can't be used to graffiti arbitrary links onto an order.
router.post('/artwork/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const token = req.query.token || req.body?.token;
    const urls = (Array.isArray(req.body?.urls) ? req.body.urls : [])
      .filter((u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]*digitaloceanspaces\.com\//i.test(u))
      .slice(0, 10);
    if (urls.length === 0) return res.status(400).json({ error: 'urls must contain at least one uploaded file URL' });

    const lookup = await pool.query('SELECT * FROM quotes WHERE id = $1', [id]);
    if (lookup.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = lookup.rows[0];
    if (!tokenMatches(quote.accept_token, token)) return res.status(403).json({ error: 'Invalid token' });

    // First file becomes the primary design if the slot is empty; everything
    // else lands in extra_design_urls, same shape the admin uploader uses.
    const primary = quote.design_url ? null : urls[0];
    const extras = quote.design_url ? urls : urls.slice(1);
    await pool.query(
      `UPDATE quotes
          SET design_url = COALESCE($1, design_url),
              extra_design_urls = COALESCE(extra_design_urls, '[]'::jsonb) || $2::jsonb
        WHERE id = $3`,
      [primary, JSON.stringify(extras), id],
    );
    sendArtworkReceivedToAdmin(quote, urls).catch(() => {});
    scheduleRetriage(id);
    res.json({ success: true, attached: urls.length });
  } catch (err) {
    next(err);
  }
});

// POST /artwork/:id/help — "I need help with my graphic" on the upload page.
//
// Same token gate as the upload itself: anyone holding the link can already
// put files on the order, so asking for a callback is no greater trust. The
// ask has to leave a trace in three places or it is just another email to
// miss — the quote (so the admin UI can flag it), order_notes (so it shows
// in the job's history), and your phone (so a stalled job interrupts you
// instead of waiting to be discovered).
router.post('/artwork/:id/help', async (req, res, next) => {
  try {
    const { id } = req.params;
    const token = req.query.token || req.body?.token;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 2000) : '';

    const lookup = await pool.query('SELECT * FROM quotes WHERE id = $1', [id]);
    if (lookup.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = lookup.rows[0];
    if (!tokenMatches(quote.accept_token, token)) return res.status(403).json({ error: 'Invalid token' });

    // Re-taps re-stamp rather than stack: the dashboard ages off this
    // timestamp, and a customer tapping twice means they are still waiting,
    // not that two people need calling.
    await pool.query(
      'UPDATE quotes SET artwork_help_requested_at = NOW(), artwork_help_note = $1 WHERE id = $2',
      [note || null, id],
    );
    await pool.query(
      'INSERT INTO order_notes (quote_id, author, body) VALUES ($1, $2, $3)',
      [id, 'Customer', note ? `Asked for design help: ${note}` : 'Asked for design help with their graphic.'],
    );

    // Fire-and-forget both alerts: a Twilio or Resend outage must not make
    // the customer's tap look like it failed, or they will tap again (or
    // give up) over a problem on our side.
    sendArtworkHelpToAdmin(quote, note).catch(() => {});
    import('../services/sms.js')
      .then(({ smsArtworkHelpToAdmin }) => smsArtworkHelpToAdmin(quote, note))
      .catch(() => {});

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// PATCH /:id - Update quote status (admin only)
// ── Live blank cost (admin) ─────────────────────────────────────────────
// Resolves a style from free text (style number or name), then pulls the
// account's live per-size pricing from S&S. 10-minute cache per style —
// enough to keep the pricing modal snappy without going stale on sale
// expirations.
const liveCostCache = new Map(); // ss_id -> { at, rows }

async function fetchLiveCostRows(ssId) {
  let cached = liveCostCache.get(ssId);
  if (!cached || Date.now() - cached.at > 10 * 60 * 1000) {
    const credentials = Buffer.from(`${process.env.SS_ACCOUNT_NUMBER}:${process.env.SS_API_KEY}`).toString('base64');
    const r = await fetch(
      `https://api.ssactivewear.com/v2/products/?styleid=${ssId}&fields=colorName,sizeName,piecePrice,salePrice,saleExpiration,customerPrice`,
      { headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) },
    );
    if (!r.ok) return null;
    cached = { at: Date.now(), rows: await r.json() };
    liveCostCache.set(ssId, cached);
  }
  return cached;
}

const normSize = (x) => String(x || '').toUpperCase().replace(/^([0-9])X$/, '$1XL').trim();

// Batch: resolve a live blank cost for each invoice line by reading the
// style number straight out of its description ("... Gildan 18500 ...").
// Lines whose description names no known style come back with style: null.
router.post('/admin/live-cost/lines', authenticate, adminOnly, async (req, res, next) => {
  try {
    const lines = Array.isArray(req.body?.lines) ? req.body.lines.slice(0, 200) : [];
    // Candidate style tokens per line (e.g. 18500, G500, NL9302, 1717).
    const tokenRe = /\b([A-Z]{0,3}\d{3,6}[A-Z]{0,2})\b/gi;
    const allTokens = new Set();
    const lineTokens = lines.map((l) => {
      const t = [...String(l.description || '').matchAll(tokenRe)].map((m) => m[1].toUpperCase());
      t.forEach((x) => allTokens.add(x));
      return t;
    });
    const styleByToken = new Map();
    if (allTokens.size) {
      const { rows } = await pool.query(
        `SELECT ss_id, name, brand, style_number FROM products WHERE UPPER(style_number) = ANY($1)`,
        [[...allTokens]],
      );
      for (const r of rows) styleByToken.set(String(r.style_number).toUpperCase(), r);
    }
    // Fallback for catalog-picker lines ("<name> (<brand>)") that carry no
    // style number token in the description.
    const styleByName = new Map();
    async function styleFromName(desc) {
      const m = String(desc || '').match(/^(.*?)\s*\(([^)]+)\)\s*$/);
      if (!m) return null;
      const key = `${m[1]}|${m[2]}`.toLowerCase();
      if (styleByName.has(key)) return styleByName.get(key);
      const { rows } = await pool.query(
        `SELECT ss_id, name, brand, style_number FROM products
          WHERE LOWER(name) = LOWER($1) AND LOWER(brand) = LOWER($2) LIMIT 1`,
        [m[1], m[2]],
      );
      const style = rows[0] || null;
      styleByName.set(key, style);
      return style;
    }
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      let style = lineTokens[i].map((t) => styleByToken.get(t)).find(Boolean) || null;
      if (!style) style = await styleFromName(lines[i].description);
      if (!style) { out.push({ style: null, cost: null }); continue; }
      const cached = await fetchLiveCostRows(style.ss_id);
      let cost = null;
      let saleExpires = null;
      if (cached) {
        const want = normSize(lines[i].size);
        const color = String(lines[i].color || '').toLowerCase();
        const rows = cached.rows.filter((x) => !color || String(x.colorName || '').toLowerCase().includes(color));
        const hit = (rows.length ? rows : cached.rows).find((x) => normSize(x.sizeName) === want);
        if (hit) {
          cost = Number(hit.customerPrice ?? hit.salePrice ?? hit.piecePrice);
          saleExpires = hit.saleExpiration ? String(hit.saleExpiration).slice(0, 10) : null;
        }
      }
      out.push({ style: { ss_id: style.ss_id, brand: style.brand, style_number: style.style_number }, cost, sale_expires: saleExpires });
    }
    res.json({ lines: out });
  } catch (err) { next(err); }
});

// The quote-engine tier defaults, mapped to concrete catalog styles so the
// cost panel can resolve garment+tier quotes with no picked product.
// (Tees per the /compare tiers; fleece/long-sleeve are the Standard house
// blanks. Missing combos fall through to text search.)
const TIER_STYLE_SSIDS = {
  'T-shirt|Standard': '16',        // Gildan 5000
  'T-shirt|Premium': '3227',       // Next Level 6210
  'T-shirt|Ultra': '1822',         // Comfort Colors 1717
  'Hoodie|Standard': '395',        // Gildan 18500
  'Hoodie|Premium': '10163',       // Next Level 9302 Malibu
  'Hoodie|Ultra': '3946',          // Comfort Colors 1567
  'Sweatshirt|Standard': '372',    // Gildan 18000
  'Sweatshirt|Premium': '10142',   // Next Level 9002 Malibu Crew
  'Sweatshirt|Ultra': '1610',      // Comfort Colors 1566
  'Long-sleeve|Standard': '135',   // Gildan 2400
  'Long-sleeve|Premium': '3215',   // Next Level 3601
  'Long-sleeve|Ultra': '2217',     // Comfort Colors 6014
  'Tank|Standard': '2766',         // Bella+Canvas 3480
  'Tank|Premium': '3216',          // Next Level 3633
  'Tank|Ultra': '2437',            // Comfort Colors 9360
};

router.get('/admin/live-cost', authenticate, adminOnly, async (req, res, next) => {
  try {
    const q = String(req.query.styleQ || '').trim();
    const quoteId = req.query.quote_id ? Number(req.query.quote_id) : null;
    const productId = req.query.product_id ? Number(req.query.product_id) : null;
    let color = String(req.query.color || '').trim().toLowerCase();

    let resolved = null; // { ss_id?, searchText?, from }
    // An explicit catalog product id is unambiguous — style numbers are not
    // (e.g. "202" is both Tultex 10667 and a discontinued SoftShirts style,
    // and the text search picked the wrong one).
    if (productId) {
      const pr = await pool.query('SELECT ss_id FROM products WHERE id = $1', [productId]);
      if (pr.rows.length === 0) return res.status(404).json({ error: 'Product not found' });
      if (!pr.rows[0].ss_id) return res.status(404).json({ error: 'Product has no S&S style id' });
      resolved = { ss_id: String(pr.rows[0].ss_id), from: 'product id' };
    }
    if (!resolved && !q && quoteId) {
      const qr = await pool.query(
        'SELECT product_id, product_name, color, inputs_json FROM quotes WHERE id = $1', [quoteId]);
      if (qr.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
      const quote = qr.rows[0];
      if (!color && quote.color) color = String(quote.color).trim().toLowerCase();
      const ij = typeof quote.inputs_json === 'string' ? JSON.parse(quote.inputs_json || '{}') : (quote.inputs_json || {});
      const firstItem = Array.isArray(ij.items) ? ij.items[0] : null;
      if (quote.product_id) {
        const pr = await pool.query('SELECT ss_id FROM products WHERE id = $1', [quote.product_id]);
        if (pr.rows.length) resolved = { ss_id: pr.rows[0].ss_id, from: 'quote product' };
      }
      if (!resolved && firstItem?.picked_product?.ss_id) {
        resolved = { ss_id: String(firstItem.picked_product.ss_id), from: 'picked product' };
      }
      if (!resolved && firstItem?.inputs?.garmentName) {
        const gName = firstItem.inputs.garmentName;
        const gTier = firstItem.inputs.qualityTier || 'Standard';
        // Admin-configured default (Instant Quote Pricing → Garments) wins;
        // the hardcoded map is only the fallback for unconfigured rows.
        const cfg = await pool.query(
          'SELECT default_ss_id FROM instant_quote_garments WHERE name = $1 AND quality_tier = $2 LIMIT 1',
          [gName, gTier],
        );
        const key = `${gName}|${gTier}`;
        const ssId = cfg.rows[0]?.default_ss_id || TIER_STYLE_SSIDS[key];
        if (ssId) resolved = { ss_id: String(ssId), from: `${gName} · ${gTier} default` };
      }
      if (!resolved && quote.product_name) {
        resolved = { searchText: quote.product_name, from: 'name search' };
      }
      if (!resolved) return res.status(404).json({ error: 'Could not resolve a style from this quote — enter one manually.' });
    }

    const searchText = q || resolved?.searchText || '';
    if (!resolved?.ss_id && searchText.length < 2) return res.status(400).json({ error: 'styleQ or quote_id required' });

    const prod = resolved?.ss_id
      ? await pool.query('SELECT ss_id, name, brand, style_number FROM products WHERE ss_id = $1 LIMIT 1', [resolved.ss_id])
      : await pool.query(
          `SELECT ss_id, name, brand, style_number FROM products
            WHERE style_number ILIKE $1 OR name ILIKE $2 OR (brand || ' ' || name) ILIKE $2
            ORDER BY (style_number ILIKE $1) DESC, brand, name LIMIT 1`,
          [searchText, `%${searchText}%`],
        );
    if (prod.rows.length === 0) return res.status(404).json({ error: `No catalog match for "${searchText || resolved?.ss_id}"` });
    const { ss_id, name, brand, style_number } = prod.rows[0];
    const resolvedFrom = q ? 'manual' : (resolved?.from || 'search');

    const cached = await fetchLiveCostRows(ss_id);
    if (!cached) return res.status(502).json({ error: 'S&S API error' });

    const rows = cached.rows.filter((x) => !color || String(x.colorName || '').toLowerCase().includes(color));
    const colors = [...new Set(cached.rows.map((x) => x.colorName))];
    const sizes = {};
    for (const x of rows) {
      if (!sizes[x.sizeName]) {
        sizes[x.sizeName] = {
          cost: Number(x.customerPrice ?? x.salePrice ?? x.piecePrice),
          regular: Number(x.piecePrice),
          sale_expires: x.saleExpiration ? String(x.saleExpiration).slice(0, 10) : null,
        };
      }
    }
    res.json({ style: { ss_id, name, brand, style_number }, resolved_from: resolvedFrom, matched_color: color || null, colors, sizes });
  } catch (err) { next(err); }
});

// POST /:id/production-step — toggle one production sub-stage on a job.
// Body: { step, done } where step is one of the checklist keys, or
// { delivered: 'pickup' | 'mailed' } which also completes the quote.
// Ordered and in-hand are different facts: the press can't be scheduled off
// a PO number, only off goods on the shelf. The *_received pair closes that
// gap (Doc, 2026-10-30). blanks_received is also stamped automatically when
// the S&S purchase order flips to 'received' — see services/purchaseOrders.js.
const PRODUCTION_STEPS = [
  'blanks_ordered', 'blanks_received',
  'print_ordered', 'prints_received',
  'press_in_progress', 'pressed',
];
router.post('/:id/production-step', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { step, done, delivered } = req.body || {};

    if (delivered !== undefined) {
      if (!['pickup', 'mailed'].includes(delivered)) {
        return res.status(400).json({ error: "delivered must be 'pickup' or 'mailed'" });
      }
      const { rows } = await pool.query(
        `UPDATE quotes SET
           production_steps = production_steps || jsonb_build_object('delivered', $2::text, 'delivered_at', NOW()::text),
           status = 'completed'
         WHERE id = $1 RETURNING *`,
        [id, delivered],
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
      return res.json(rows[0]);
    }

    if (!PRODUCTION_STEPS.includes(step)) {
      return res.status(400).json({ error: `step must be one of: ${PRODUCTION_STEPS.join(', ')}` });
    }
    const { rows } = await pool.query(
      done === false
        ? `UPDATE quotes SET production_steps = production_steps - $2 WHERE id = $1 RETURNING *`
        : `UPDATE quotes SET production_steps = production_steps || jsonb_build_object($2::text, NOW()::text) WHERE id = $1 RETURNING *`,
      [id, step],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    // 'pressed' is shared with the Order Detail stage circles
    // (quotes.order_stages) — mirror it so the ops dashboard and both
    // UIs agree no matter which one the admin ticks.
    if (step === 'pressed') {
      await pool.query(
        done === false
          ? `UPDATE quotes SET order_stages = COALESCE(order_stages, '{}'::jsonb) - 'pressed' WHERE id = $1`
          : `UPDATE quotes SET order_stages = COALESCE(order_stages, '{}'::jsonb) || jsonb_build_object('pressed', to_jsonb(NOW())) WHERE id = $1`,
        [id],
      );
    }
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, notes, customer_email, customer_name, customer_phone, date_needed, cc_emails } = req.body;

    // Status is optional now — this endpoint accepts partial updates
    // covering status / notes / customer contact info. At least one
    // field must be present.
    // The order ladder, in the order a job actually travels:
    //   pending -> quoted -> accepted (50% deposit paid, set by the Stripe
    //   webhook) -> awaiting_approval (mockup sent) -> approved (customer
    //   said yes) -> in_production -> ready (balance due, pickup or delivery
    //   chosen) -> completed.
    // 'reviewed' and 'rejected' stay for the pre-quote triage path.
    // 'paid' is a real stored status — the Stripe webhook and the invoice
    // "Mark paid" path both write it, and the ops dashboard queries for it —
    // but it was missing here, so patching anything on a fully-paid order
    // that also sent its own status back 400'd.
    const validStatuses = [
      'pending', 'reviewed', 'quoted', 'rejected',
      'accepted', 'paid', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed',
    ];
    if (status !== undefined && !validStatuses.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` });
    }
    if (customer_email !== undefined && customer_email !== null && customer_email !== '') {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(customer_email))) {
        return res.status(400).json({ error: 'customer_email must be a valid email' });
      }
    }

    const patches = [];
    const params = [];
    const push = (col, val) => { params.push(val); patches.push(`${col} = $${params.length}`); };
    if (status         !== undefined) push('status',         status);
    // Stamp when each stage was entered, so the dashboard can show how long a
    // job has been sitting rather than only where it is.
    if (status === 'awaiting_approval') patches.push('mockup_sent_at = NOW()');
    if (status === 'in_production')     patches.push('in_production_at = NOW()');
    if (status === 'ready')             patches.push('ready_at = NOW()');
    // An admin setting 'rejected' means the shop passed on the job; the
    // customer-facing /quote/decline/:id path stamps 'customer_declined'.
    // Both used to land in one undifferentiated bucket. Recording which is
    // which — and taking a passed job off the active board, the way a
    // declined one already comes off — is what makes the tab answerable.
    if (status === 'rejected') {
      patches.push(`archive_reason = COALESCE(archive_reason, 'shop_declined')`);
      patches.push('archived_at = COALESCE(archived_at, NOW())');
    }
    // Completing via the status dropdown should leave the same fulfillment
    // trail as the fulfill endpoint: stamp picked_up_at (or shipped_at for
    // ship orders) and fulfillment_method — but never overwrite stamps the
    // fulfill endpoint already set.
    if (status === 'completed') {
      patches.push(`fulfillment_method = COALESCE(fulfillment_method,
        CASE WHEN shipping_method = 'ship' THEN 'ship' ELSE 'pickup' END)`);
      patches.push(`picked_up_at = CASE
        WHEN picked_up_at IS NULL AND shipped_at IS NULL
             AND COALESCE(shipping_method, 'pickup') <> 'ship'
        THEN NOW() ELSE picked_up_at END`);
      patches.push(`shipped_at = CASE
        WHEN picked_up_at IS NULL AND shipped_at IS NULL
             AND shipping_method = 'ship'
        THEN NOW() ELSE shipped_at END`);
    }
    if (notes          !== undefined) push('notes',          notes);
    if (customer_email !== undefined) push('customer_email', customer_email);
    if (customer_name  !== undefined) push('customer_name',  customer_name);
    if (customer_phone !== undefined) push('customer_phone', customer_phone);
    // Additional addresses that ride along on every customer-facing send.
    if (cc_emails !== undefined) {
      const cc = normalizeCcEmails(cc_emails);
      if (cc.error) return res.status(400).json({ error: cc.error });
      params.push(JSON.stringify(cc.emails));
      patches.push(`cc_emails = $${params.length}::jsonb`);
    }
    // Due date. '' and null both clear it; anything else must be a plain
    // YYYY-MM-DD so a DATE column never gets a timezone-shifted timestamp.
    if (date_needed !== undefined) {
      if (date_needed === null || date_needed === '') {
        push('date_needed', null);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(date_needed))) {
        push('date_needed', String(date_needed));
      } else {
        return res.status(400).json({ error: 'date_needed must be YYYY-MM-DD or null' });
      }
    }
    if (patches.length === 0) {
      return res.status(400).json({ error: 'no fields to update' });
    }

    params.push(id);
    const result = await pool.query(
      `UPDATE quotes SET ${patches.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params,
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Quote not found' });
    }

    const quote = result.rows[0];
    scheduleRetriage(id);

    // Fire-and-forget: send status update email to customer.
    //
    // SMS is deliberately NOT sent for every hop. Texting someone at each of
    // eight stages reads as spam and earns a STOP, which then costs us the
    // messages that matter. The four that matter: their mockup needs a look,
    // it went into production, it is ready and the balance is due, and it is
    // done. Everything else is email only.
    const SMS_WORTHY = ['awaiting_approval', 'in_production', 'ready', 'completed'];
    // awaiting_approval is SMS-only: sending the mockup already emailed them
    // the approval link, and a second generic email in the same minute is
    // just noise. The text is a nudge toward the mail that matters.
    if (['approved', 'completed', 'rejected', 'in_production', 'ready'].includes(status)) {
      sendQuoteStatusUpdate(quote, status).catch(() => {});
      if (SMS_WORTHY.includes(status)) {
        smsStatusUpdateToCustomer(quote, status).catch(() => {});
      }
    } else if (status === 'awaiting_approval') {
      smsStatusUpdateToCustomer(quote, status).catch(() => {});
    }
    // App push mirrors the SMS-worthy set — same spam calculus applies.
    const PUSH_COPY = {
      awaiting_approval: 'Your mockup is ready — take a look and approve it.',
      in_production: 'Your order is on the press!',
      ready: 'Your order is ready — the remaining balance is due.',
      completed: 'Your order is complete. Thanks for choosing T-Shirt Brothers!',
    };
    if (PUSH_COPY[status]) {
      sendPushToUser(quote.user_id, {
        title: `Order update — Quote #${quote.id}`,
        body: PUSH_COPY[status],
        data: { type: 'status', id: quote.id, status },
      }).catch(() => {});
    }

    // 'ready' is the money hop: the work is done, the remaining 50% is due,
    // and we need to know whether they are collecting it or we are sending
    // it. Both questions go in one message rather than two.
    if (status === 'ready') {
      (async () => {
        try {
          // Read the money off the invoice when one exists. Reading the
          // quote alone billed a customer $335 on an order he had paid in
          // full three weeks earlier — the payment was recorded on the
          // invoice and the quote's stamps were never written back.
          const money = await loadOrderMoney(quote);
          if (money.due > 0) {
            await sendBalanceDueToCustomer(quote, {
              total: money.total, depositPaid: money.collected, balanceDue: money.due,
            }).catch(() => {});
          }
        } catch (err) {
          console.error('[quotes] balance-due on ready failed', err);
        }
      })();
    }

    // Auto review request — fires once per quote when the order is
    // completed. Dedupe via review_request_sent_at: an admin who flips
    // status to completed again (e.g. fixing a typo) won't re-send.
    if (status === 'completed' && !quote.review_request_sent_at) {
      (async () => {
        try {
          await Promise.all([
            sendReviewRequestEmail(quote).catch(() => {}),
            smsReviewRequest(quote).catch(() => {}),
          ]);
          await pool.query(
            'UPDATE quotes SET review_request_sent_at = NOW() WHERE id = $1',
            [quote.id],
          );
        } catch (err) {
          console.error('[review-request] failed:', err.message);
        }
      })();
    }

    res.json(quote);
  } catch (err) {
    next(err);
  }
});

// PATCH /admin/:id/design-url — replace the artwork file on a quote.
// Used by the "Fix in Art Library" workflow: admin opens a customer's
// uploaded graphic in DesignWorkspace, vectorizes / removes BG / cleans
// it up, then saves the cleaned version back to the quote.
// Body accepts design_url (replace the primary design) and/or
// add_extra_urls (append to extra_design_urls) — the admin "upload user
// graphics onto a quote" flow sends freshly-uploaded Spaces URLs here.
router.patch('/admin/:id/design-url', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { design_url, add_extra_urls } = req.body;
    const extras = Array.isArray(add_extra_urls)
      ? add_extra_urls.filter((u) => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 20)
      : [];
    if ((!design_url || typeof design_url !== 'string') && extras.length === 0) {
      return res.status(400).json({ error: 'design_url or add_extra_urls is required' });
    }
    const result = await pool.query(
      `UPDATE quotes SET
         design_url = COALESCE($1, design_url),
         extra_design_urls = COALESCE(extra_design_urls, '[]'::jsonb) || $2::jsonb
       WHERE id = $3 RETURNING id, design_url, extra_design_urls`,
      [typeof design_url === 'string' ? design_url : null, JSON.stringify(extras), id],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /admin/:id/design-url — detach one uploaded graphic from a quote,
// identified by its URL. Removes it from extra_design_urls, or nulls the
// primary design_url when that's the match — for graphics uploaded to the
// wrong quote by accident. The file itself stays in Spaces (it may be
// referenced elsewhere, e.g. the art library).
router.delete('/admin/:id/design-url', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { url } = req.body || {};
    if (typeof url !== 'string' || !url) return res.status(400).json({ error: 'url is required' });
    const { rows } = await pool.query('SELECT design_url, extra_design_urls FROM quotes WHERE id = $1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Quote not found' });
    const extras = Array.isArray(rows[0].extra_design_urls) ? rows[0].extra_design_urls : [];
    const keptExtras = extras.filter((u) => u !== url);
    const newPrimary = rows[0].design_url === url ? null : rows[0].design_url;
    if (newPrimary === rows[0].design_url && keptExtras.length === extras.length) {
      return res.status(404).json({ error: 'That graphic is not on this quote' });
    }
    const result = await pool.query(
      'UPDATE quotes SET design_url = $1, extra_design_urls = $2::jsonb WHERE id = $3 RETURNING *',
      [newPrimary, JSON.stringify(keptExtras), req.params.id],
    );
    res.json(result.rows[0]);
  } catch (err) { next(err); }
});

// PATCH /admin/:id/mockup — attach a Mockup Studio mockup to a quote so it
// shows up wherever the quote design preview is rendered. Body accepts either
// a raw mockup_image_url or a mockup_id (or both). When mockup_id is given
// we mirror the link onto the mockups row so the relationship is queryable
// from either side.
router.patch('/admin/:id/mockup', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      mockup_image_url, mockup_image_url_back, mockup_id,
      mockup_image_url_sleeve, mockup_image_url_sleeve_left,
    } = req.body || {};
    const str = (v) => (typeof v === 'string' && v ? v : null);
    let urlFront = str(mockup_image_url);
    let urlBack = str(mockup_image_url_back);
    // Sleeves ride along so a left-chest + sleeve-hit order survives the trip
    // through extra_mockups; the jsonb used to carry front/back only, which
    // silently lost every sleeve print the moment it was attached.
    let urlSleeve = str(mockup_image_url_sleeve);
    let urlSleeveLeft = str(mockup_image_url_sleeve_left);
    if (mockup_id && (urlFront == null || urlBack == null || urlSleeve == null || urlSleeveLeft == null)) {
      const m = await pool.query(
        `SELECT preview_image_url, preview_image_url_back, back_preview_image_url,
                preview_image_url_sleeve, preview_image_url_sleeve_left
           FROM mockups WHERE id = $1`,
        [mockup_id],
      );
      if (m.rows.length === 0) return res.status(404).json({ error: 'Mockup not found' });
      const row = m.rows[0];
      if (urlFront == null) urlFront = row.preview_image_url;
      // back_preview_image_url is the older duplicate column that no renderer
      // reads; fall back to it so those backs are not lost here either.
      if (urlBack == null) urlBack = row.preview_image_url_back || row.back_preview_image_url;
      if (urlSleeve == null) urlSleeve = row.preview_image_url_sleeve;
      if (urlSleeveLeft == null) urlSleeveLeft = row.preview_image_url_sleeve_left;
    }
    // A sleeve-only or back-only design is a real order; requiring a front
    // print refused it outright.
    if (!urlFront && !urlBack && !urlSleeve && !urlSleeveLeft) {
      return res.status(400).json({ error: 'mockup_image_url or mockup_id is required' });
    }

    // add_extra: true appends to the extra_mockups array instead of
    // replacing the primary mockup — quotes can carry several mockups.
    const result = req.body?.add_extra
      ? await pool.query(
          `UPDATE quotes SET extra_mockups = COALESCE(extra_mockups, '[]'::jsonb) || $1::jsonb
           WHERE id = $2 RETURNING *`,
          [JSON.stringify([{
            mockup_id: mockup_id || null,
            front: urlFront,
            back: urlBack,
            sleeve: urlSleeve,
            sleeve_left: urlSleeveLeft,
          }]), id],
        )
      : await pool.query(
          `UPDATE quotes SET mockup_image_url = $1, mockup_image_url_back = $2,
                  mockup_image_url_sleeve = $3, mockup_image_url_sleeve_left = $4
             WHERE id = $5 RETURNING *`,
          [urlFront, urlBack, urlSleeve, urlSleeveLeft, id],
        );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });

    if (mockup_id) {
      await pool.query('UPDATE mockups SET quote_id = $1 WHERE id = $2', [id, mockup_id]);
    }

    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /admin/:id/mockup — detach the primary mockup (front + back pair)
// from a quote. If extra mockups exist, the first one is promoted to
// primary so the quote keeps a face wherever previews render. The mockups
// row itself is untouched — it stays in the Studio library.
router.delete('/admin/:id/mockup', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT mockup_image_url, extra_mockups FROM quotes WHERE id = $1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Quote not found' });
    if (!rows[0].mockup_image_url) return res.status(404).json({ error: 'This quote has no mockup attached' });
    const extras = Array.isArray(rows[0].extra_mockups) ? rows[0].extra_mockups : [];
    const [promoted, ...restExtras] = extras;
    // Promote every side, not just front/back — an extra with a sleeve print
    // used to lose it on the way up to primary.
    const result = await pool.query(
      `UPDATE quotes SET mockup_image_url = $1, mockup_image_url_back = $2,
              mockup_image_url_sleeve = $3, mockup_image_url_sleeve_left = $4,
              extra_mockups = $5::jsonb
       WHERE id = $6 RETURNING *`,
      [
        promoted?.front || null, promoted?.back || null,
        promoted?.sleeve || null, promoted?.sleeve_left || null,
        JSON.stringify(restExtras), req.params.id,
      ],
    );
    res.json(result.rows[0]);
  } catch (err) { next(err); }
});

// DELETE /admin/:id/extra-mockup — remove one entry from extra_mockups,
// identified by its front-image URL or by mockup_id. mockup_id matters now
// that back-only and sleeve-only mockups can be attached: matching on `front`
// alone left those entries with no way to be removed.
router.delete('/admin/:id/extra-mockup', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { front, mockup_id } = req.body || {};
    const byFront = typeof front === 'string' && front;
    const byId = Number.isInteger(mockup_id);
    if (!byFront && !byId) return res.status(400).json({ error: 'front or mockup_id is required' });
    const { rows } = await pool.query('SELECT extra_mockups FROM quotes WHERE id = $1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Quote not found' });
    const kept = (Array.isArray(rows[0].extra_mockups) ? rows[0].extra_mockups : []).filter((m) => {
      if (byId && m?.mockup_id === mockup_id) return false;
      if (byFront && m?.front === front) return false;
      return true;
    });
    const result = await pool.query(
      'UPDATE quotes SET extra_mockups = $1::jsonb WHERE id = $2 RETURNING *',
      [JSON.stringify(kept), req.params.id],
    );
    res.json(result.rows[0]);
  } catch (err) { next(err); }
});

// POST /admin/:id/send-mockup — email the customer the approval link for
// the Studio mockup linked to this quote (newest quote_id match wins).
// Customer contact is backfilled from the quote first so mockups born in
// the Studio attach-to-quote round trip send without manual editing. The
// shared sender in mockups.js stamps status/approve_token and advances the
// quote to awaiting_approval when its status allows.
router.post('/admin/:id/send-mockup', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const q = await pool.query('SELECT * FROM quotes WHERE id = $1', [id]);
    if (q.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = q.rows[0];
    if (!quote.customer_email) return res.status(400).json({ error: 'Quote has no customer email' });

    const m = await pool.query(
      'SELECT id, customer_email, customer_name FROM mockups WHERE quote_id = $1 ORDER BY id DESC LIMIT 1',
      [id],
    );
    if (m.rows.length === 0) {
      return res.status(404).json({ error: 'No Studio mockup is linked to this quote yet — design or pick one first' });
    }
    const mockup = m.rows[0];
    if (!mockup.customer_email || !mockup.customer_name) {
      await pool.query(
        `UPDATE mockups
            SET customer_email = COALESCE(customer_email, $1),
                customer_name = COALESCE(customer_name, $2),
                updated_at = NOW()
          WHERE id = $3`,
        [quote.customer_email, quote.customer_name || null, mockup.id],
      );
    }

    const sent = await sendMockupApprovalById(mockup.id, { message: req.body?.message });
    if (sent.error) return res.status(sent.code || 500).json({ error: sent.error });

    const fresh = await pool.query(
      `SELECT quotes.*, ${QUOTE_ITEMS_SUBQUERY} FROM quotes WHERE id = $1`,
      [id],
    );
    res.json({
      quote: fresh.rows[0],
      approve_url: sent.approveUrl,
      mockup_id: mockup.id,
      is_revision: sent.isRevision,
    });
  } catch (err) { next(err); }
});

// DELETE /admin/:id/artwork — strip the customer-uploaded artwork from a
// quote without touching anything else (line items, status, payments). Used
// when the admin wants to remove a graphic that came in via a quote — e.g.
// it was uploaded to the wrong account or was test data.
router.delete('/admin/:id/artwork', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      'UPDATE quotes SET design_url = NULL, mockup_image_url = NULL WHERE id = $1 RETURNING id',
      [id],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /admin/send-balance - Admin sends balance payment request to customer
router.post('/admin/send-balance', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { quoteId } = req.body;
    if (!quoteId) return res.status(400).json({ error: 'quoteId is required' });

    const result = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });

    const quote = result.rows[0];

    // A balance can be requested any time after the deposit — the job may
    // already be awaiting mockup approval, in production, or ready. Only
    // pre-deposit and terminal states are refused.
    // 'completed' included: marking a pickup done flips the status before
    // the balance is always collected, and the request must still go out.
    const BALANCE_OK = ['accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed'];
    if (!BALANCE_OK.includes(quote.status)) {
      return res.status(400).json({ error: 'Quote must be accepted (deposit paid) first' });
    }

    // The invoice is the money record wherever one exists; the quote's own
    // columns are a copy that nothing reliably keeps in sync.
    const money = await loadOrderMoney(quote);
    const { total, collected: depositPaid, due: balanceDue } = money;

    if (balanceDue <= 0) {
      return res.status(400).json({ error: 'No balance due — already paid in full' });
    }

    await sendBalanceDueToCustomer(quote, { total, depositPaid, balanceDue });

    res.json({ success: true, balanceDue });
  } catch (err) {
    next(err);
  }
});

// POST /admin/:id/fulfill — the order left the building. Body:
//   { method: 'pickup' }                                — handed over in person
//   { method: 'ship', tracking_number?, carrier? }      — went in the mail
// Stamps picked_up_at / shipped_at, completes the quote, and notifies the
// customer (tracking email for ship; the standard completed email + SMS for
// pickup). Fires the one-shot review request, same dedupe as PATCH /:id.
router.post('/admin/:id/fulfill', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { method, tracking_number, carrier } = req.body || {};
    // 'delivery' = we drove it to them (the Courier/Delivery Fee path, see
    // services/quoteFulfillment.js). It completes like a pickup — the goods
    // left our hands with no carrier and no tracking — so it stamps
    // picked_up_at rather than shipped_at, which keeps it out of
    // shipNotify's tracking-email path.
    if (!['pickup', 'ship', 'delivery'].includes(method)) {
      return res.status(400).json({ error: "method must be 'pickup', 'delivery' or 'ship'" });
    }
    const stamp = method === 'ship' ? 'shipped_at' : 'picked_up_at';
    // production_steps.delivered is what the quotes table renders and what
    // the Actions menu used to write on its own. Mirroring it here means the
    // row badge and the order page can't disagree about a completed job —
    // same reason 'pressed' is mirrored into order_stages below.
    const deliveredTag = method === 'ship' ? 'mailed' : method;
    const { rows } = await pool.query(
      `UPDATE quotes
          SET status = 'completed',
              fulfillment_method = $2,
              ${stamp} = NOW(),
              production_steps = COALESCE(production_steps, '{}'::jsonb)
                || jsonb_build_object('delivered', $5::text, 'delivered_at', NOW()::text),
              tracking_number = COALESCE($3, tracking_number),
              tracking_carrier = COALESCE($4, tracking_carrier)
        WHERE id = $1 RETURNING *`,
      [id, method, tracking_number || null, carrier || null, deliveredTag],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = rows[0];
    const lang = quoteLang(quote);

    // Did the customer actually hear from us? notifyShipped declines to send
    // for several good reasons (no tracking, already notified, pickup), and
    // the admin UI claimed "tracking email sent" either way — so an order
    // marked shipped with no tracking left the customer silently uninformed.
    // Await it and report the real outcome. Shape: { sent, reason }; null
    // for pickup/delivery, which notify through their own path below.
    let shippedEmail = null;
    if (method === 'ship') {
      // Reads tracking off the quote row, not the request body. An admin who
      // bought the label first (the normal order of operations) then clicked
      // Fulfill with no tracking in the body used to send a shipped email
      // with no tracking number in it at all. Also deduped, so the label
      // purchase and this click don't both email.
      shippedEmail = await notifyShipped('quote', quote.id)
        .catch((err) => ({ sent: false, reason: `error: ${err.message}` }));
    } else {
      sendQuoteStatusUpdate(quote, 'completed').catch(() => {});
      smsStatusUpdateToCustomer(quote, 'completed').catch(() => {});
    }

    if (!quote.review_request_sent_at) {
      (async () => {
        try {
          await Promise.all([
            sendReviewRequestEmail(quote).catch(() => {}),
            smsReviewRequest(quote).catch(() => {}),
          ]);
          await pool.query('UPDATE quotes SET review_request_sent_at = NOW() WHERE id = $1', [quote.id]);
        } catch (err) {
          console.error('[fulfill] review request failed:', err.message);
        }
      })();
    }

    res.json({ ...quote, shipped_email: shippedEmail });
  } catch (err) {
    next(err);
  }
});

// POST /admin/:id/unfulfill — undo a fulfill (or a 'completed' picked from
// the status dropdown) that was a mistake. Clears the pickup/ship stamps and
// the method so the order page stops saying "picked up"; the status itself is
// changed separately through PATCH /:id so the caller decides which stage the
// job is really at. Tracking numbers are kept: a label that was bought is
// still a label. Nothing is emailed or texted — the customer should not hear
// about an admin correction.
router.post('/admin/:id/unfulfill', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE quotes
          SET picked_up_at = NULL,
              shipped_at = NULL,
              fulfillment_method = NULL
        WHERE id = $1 RETURNING *`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// POST /admin/notify-update — email the customer the new total after the
// admin edited the line items. Informational only — doesn't ask for
// payment now; balance is collected when the order's ready to ship.
router.post('/admin/notify-update', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { quoteId, message } = req.body || {};
    if (!quoteId) return res.status(400).json({ error: 'quoteId is required' });

    const result = await pool.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    const quote = result.rows[0];

    const { total, collected: depositPaid, due: balanceDue } = await loadOrderMoney(quote);

    await sendQuoteUpdatedToCustomer(quote, {
      total,
      depositPaid,
      balanceDue,
      adminNote: typeof message === 'string' && message.trim() ? message.trim() : null,
    });

    res.json({ success: true, total, depositPaid, balanceDue });
  } catch (err) {
    next(err);
  }
});

// POST /admin/calculate-price - Tie quote pricing to gang-sheet placement
//
// Body:
//   product_id        number  quote's product id (uses products.base_price)
//   quantity          number  number of shirts / items in quote
//   graphic_width_in  number  width of the graphic in inches
//   graphic_height_in number  height of the graphic in inches
//   pricing_tier      string  'standard' | 'rush' | 'hotRush' (default standard)
//   setup_fee         number  one-time setup charge (default 0)
//   design_fee        number  graphic design / artwork charge (default 0)
//   shipping          number  shipping charge (default 0; NOT taxed)
//   tax_rate          number  percent applied to taxable subtotal (default 0)
//
// Returns: { breakdown: {...}, total }
router.post('/admin/calculate-price', authenticate, adminOnly, async (req, res, next) => {
  try {
    const {
      product_id,
      quantity,
      graphic_width_in,
      graphic_height_in,
      pricing_tier = 'standard',
      setup_fee = 0,
      design_fee = 0,
      shipping = 0,
      tax_rate = 0,
    } = req.body;

    const qty = Math.max(1, parseInt(quantity, 10) || 0);
    const gw = Math.max(0.5, parseFloat(graphic_width_in) || 0);
    const gh = Math.max(0.5, parseFloat(graphic_height_in) || 0);

    if (!product_id) return res.status(400).json({ error: 'product_id is required' });
    if (!qty) return res.status(400).json({ error: 'quantity must be >= 1' });
    if (!gw || !gh) return res.status(400).json({ error: 'graphic_width_in and graphic_height_in are required' });

    // Product base cost
    const productResult = await pool.query('SELECT id, name, base_price, price_breaks FROM products WHERE id = $1', [product_id]);
    if (productResult.rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    const product = productResult.rows[0];

    // Tiered product pricing: price_breaks is an array of { min_qty, price }.
    // Pick the lowest price whose min_qty the order meets; fall back to base_price.
    let unitPrice = parseFloat(product.base_price || 0);
    const breaks = Array.isArray(product.price_breaks) ? product.price_breaks : [];
    for (const b of breaks) {
      const minQty = parseInt(b.min_qty || b.minQty || b.min || 0, 10);
      const price = parseFloat(b.price || b.unit_price || 0);
      if (minQty && price && qty >= minQty && price < unitPrice) {
        unitPrice = price;
      }
    }
    const productSubtotal = +(unitPrice * qty).toFixed(2);

    // Gang-sheet cost: how many copies of the graphic (+ spacing) fit per foot
    // of a 22" sheet, then feet needed = ceil(qty / perFoot).
    // Mirrors logic in client/src/lib/gangsheet/binPacking.ts.
    const SHEET_WIDTH_IN = 22;
    const SPACING_IN = 0.1;
    const EDGE_PADDING_IN = 0.25;
    const INCHES_PER_FOOT = 12;

    const usableWidthIn = SHEET_WIDTH_IN - 2 * EDGE_PADDING_IN;
    const across = Math.max(1, Math.floor((usableWidthIn + SPACING_IN) / (gw + SPACING_IN)));
    const rowsPerFoot = Math.max(1, Math.floor((INCHES_PER_FOOT + SPACING_IN) / (gh + SPACING_IN)));
    const perFoot = across * rowsPerFoot;
    const feetNeeded = Math.max(1, Math.ceil(qty / perFoot));

    const PRICING = {
      standard: 6.0,
      rush: 8.0,
      hotRush: 12.0,
    };
    const rate = PRICING[pricing_tier] ?? PRICING.standard;
    const gangSheetCost = +(feetNeeded * rate).toFixed(2);
    const isRush = pricing_tier !== 'standard';

    const setupFee = +(Math.max(0, parseFloat(setup_fee) || 0)).toFixed(2);
    const designFee = +(Math.max(0, parseFloat(design_fee) || 0)).toFixed(2);
    const shippingCost = +(Math.max(0, parseFloat(shipping) || 0)).toFixed(2);
    const taxRate = Math.max(0, parseFloat(tax_rate) || 0);

    // Taxable = product + gang-sheet + setup + design.
    // Shipping is NOT taxed (standard practice in most states).
    const taxable = +(productSubtotal + gangSheetCost + setupFee + designFee).toFixed(2);
    const tax = +(taxable * (taxRate / 100)).toFixed(2);

    const total = +(taxable + shippingCost + tax).toFixed(2);

    res.json({
      breakdown: {
        product: {
          name: product.name,
          unit_price: unitPrice,
          quantity: qty,
          subtotal: productSubtotal,
        },
        gang_sheet: {
          graphic_width_in: gw,
          graphic_height_in: gh,
          copies_across: across,
          rows_per_foot: rowsPerFoot,
          copies_per_foot: perFoot,
          feet_needed: feetNeeded,
          pricing_tier,
          is_rush: isRush,
          rate_per_foot: rate,
          subtotal: gangSheetCost,
        },
        setup_fee: setupFee,
        design_fee: designFee,
        shipping: shippingCost,
        taxable_subtotal: taxable,
        tax_rate: taxRate,
        tax,
      },
      total,
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /:id - Delete a quote (admin only)
router.delete('/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM quotes WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ─── Non-responsive archive ────────────────────────────────────────────────
// Quotes expire 14 days after the customer goes quiet (see the scheduler's
// archiveNonResponsiveQuotes). These endpoints manage the archive and expose
// the non-buying-customer data it collects for marketing / geo analysis.

// Manually archive a quote as non-responsive without waiting for expiry.
router.post('/admin/:id/archive', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE quotes SET archived_at = NOW(), archive_reason = $2
        WHERE id = $1 AND archived_at IS NULL RETURNING *`,
      [req.params.id, String(req.body?.reason || 'non-responsive').slice(0, 60)],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found or already archived' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// Pull a quote back out of the archive (customer resurfaced).
router.post('/admin/:id/unarchive', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE quotes SET archived_at = NULL, archive_reason = NULL WHERE id = $1 RETURNING *`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Quote not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// The non-buying customer list the archive job builds.
router.get('/admin/non-buying', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM non_buying_customers ORDER BY last_quote_at DESC NULLS LAST LIMIT 500`,
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Site-analysis rollup: archive totals, monthly trend, and geo breakdown
// (state/city from each quote's shipping address when one was given).
router.get('/admin/archive-analytics', authenticate, adminOnly, async (req, res, next) => {
  try {
    const [totals, monthly, byState, byCity] = await Promise.all([
      pool.query(`
        SELECT COUNT(*)::int AS archived_quotes,
               COALESCE(SUM(COALESCE(calculated_price, estimated_price, 0)), 0)::numeric(12,2) AS lost_quote_value,
               COUNT(DISTINCT LOWER(customer_email))::int AS unique_customers
          FROM quotes WHERE archived_at IS NOT NULL
      `),
      pool.query(`
        SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS count
          FROM quotes WHERE archived_at IS NOT NULL
         GROUP BY 1 ORDER BY 1 DESC LIMIT 12
      `),
      pool.query(`
        SELECT shipping_address->>'state' AS state, COUNT(*)::int AS count
          FROM quotes WHERE archived_at IS NOT NULL AND shipping_address->>'state' IS NOT NULL
         GROUP BY 1 ORDER BY 2 DESC LIMIT 25
      `),
      pool.query(`
        SELECT shipping_address->>'city' AS city, shipping_address->>'state' AS state, COUNT(*)::int AS count
          FROM quotes WHERE archived_at IS NOT NULL AND shipping_address->>'city' IS NOT NULL
         GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 25
      `),
    ]);
    res.json({
      totals: totals.rows[0],
      monthly: monthly.rows,
      by_state: byState.rows,
      by_city: byCity.rows,
      non_buying_customers: (await pool.query('SELECT COUNT(*)::int AS n FROM non_buying_customers')).rows[0].n,
    });
  } catch (err) { next(err); }
});

export default router;
