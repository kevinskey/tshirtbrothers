// Admin API for the Quote Agent queue.
//
// The approval step is the whole point of this file: triage writes rows, and
// a customer hears nothing until someone presses Approve here. Approve
// builds a real invoice from the drafted numbers and sends it through
// sendInvoiceEmail() — the same path as every other quote — so what lands in
// the customer's inbox is the branded document, not model prose.

import { Router } from 'express';
import pool from '../db.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { generateInvoiceNumber, sendInvoiceEmail } from './invoices.js';
import { runQuoteAgentTriage } from '../services/quoteAgent.js';
import { runCompetitorBenchmarkRun, marketPositionSummary } from '../services/competitorBenchmarks.js';

const router = Router();
router.use(authenticate, adminOnly);

const STATUSES = ['pending', 'approved', 'declined', 'skipped'];

/* ── queue ──────────────────────────────────────────────────────────────── */

// GET / — the queue. Defaults to what needs Doc: pending, newest first.
router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'pending';
    const limit = Math.min(200, parseInt(req.query.limit, 10) || 50);
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { rows } = await pool.query(
      `SELECT r.*, m.body_text, m.snippet, m.attachments, m.msg_date
         FROM quote_agent_requests r
         LEFT JOIN mail_messages m ON m.id = r.mail_id
        WHERE ($1 = 'all' OR r.status = $1)
        ORDER BY r.triaged_at DESC
        LIMIT $2 OFFSET $3`,
      [req.query.status === 'all' ? 'all' : status, limit, offset],
    );
    const { rows: counts } = await pool.query(
      `SELECT status, COUNT(*)::int AS n FROM quote_agent_requests GROUP BY status`,
    );
    // An empty queue has two very different causes — nothing came in, or
    // nothing is REACHING us. The panel must be able to tell them apart,
    // otherwise a dead IMAP sync reads as a quiet week.
    //
    // Measured on created_at (when WE synced the row), never msg_date: the
    // Date header belongs to the sender. A spam message in this mailbox is
    // dated 2063, and MAX(msg_date) over it reported the sync as healthy
    // with "-13203 days stale" while it had in fact been dead for 25 days.
    const { rows: mail } = await pool.query(
      `SELECT MAX(created_at) AS newest FROM mail_messages WHERE NOT outgoing`,
    );
    const newest = mail[0]?.newest || null;
    const staleHours = newest ? (Date.now() - new Date(newest).getTime()) / 3_600_000 : null;
    res.json({
      requests: rows,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      mailbox: {
        newest_inbound_at: newest,
        stale: staleHours == null || staleHours > 48,
        stale_days: staleHours == null ? null : Math.floor(staleHours / 24),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/settings', async (_req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM quote_agent_settings WHERE id = 1');
    res.json(rows[0] || {});
  } catch (err) {
    next(err);
  }
});

router.put('/settings', async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows } = await pool.query(
      `UPDATE quote_agent_settings SET
         enabled = COALESCE($1, enabled),
         auto_send_enabled = COALESCE($2, auto_send_enabled),
         auto_send_max_total = COALESCE($3, auto_send_max_total),
         auto_acknowledge = COALESCE($4, auto_acknowledge),
         digest_hour_utc = COALESCE($5, digest_hour_utc),
         digest_to = COALESCE($6, digest_to),
         comparison_in_customer_email = COALESCE($7, comparison_in_customer_email),
         updated_at = NOW()
       WHERE id = 1 RETURNING *`,
      [
        typeof b.enabled === 'boolean' ? b.enabled : null,
        typeof b.auto_send_enabled === 'boolean' ? b.auto_send_enabled : null,
        b.auto_send_max_total != null ? Number(b.auto_send_max_total) : null,
        typeof b.auto_acknowledge === 'boolean' ? b.auto_acknowledge : null,
        b.digest_hour_utc != null ? Math.max(0, Math.min(23, parseInt(b.digest_hour_utc, 10))) : null,
        b.digest_to != null ? String(b.digest_to).slice(0, 255) : null,
        typeof b.comparison_in_customer_email === 'boolean' ? b.comparison_in_customer_email : null,
      ],
    );
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// POST /run — "check the mailbox now", rather than waiting for the cron.
// body: { lookbackDays?, limit? } — both optional and bounded in the
// service. The wide window is for sweeping a backlog after a mailbox
// outage, when everything older than the normal window would be skipped.
router.post('/run', async (req, res, next) => {
  try {
    res.json(await runQuoteAgentTriage({
      lookbackDays: req.body?.lookbackDays,
      limit: req.body?.limit,
    }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.*, m.body_text, m.body_html, m.attachments, m.msg_date, m.subject AS mail_subject
         FROM quote_agent_requests r
         LEFT JOIN mail_messages m ON m.id = r.mail_id
        WHERE r.id = $1`,
      [req.params.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Request not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /:id — edit the draft before approving: the reply text, whether the
// comparison rides along, and any corrections to the drafted lines.
router.put('/:id(\\d+)', async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows } = await pool.query(
      `UPDATE quote_agent_requests SET
         draft_reply = COALESCE($2, draft_reply),
         include_comparison = COALESCE($3, include_comparison),
         draft_quote = COALESCE($4, draft_quote),
         customer_name = COALESCE($5, customer_name),
         customer_phone = COALESCE($6, customer_phone),
         updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        req.params.id,
        b.draft_reply != null ? String(b.draft_reply).slice(0, 20_000) : null,
        typeof b.include_comparison === 'boolean' ? b.include_comparison : null,
        b.draft_quote ? JSON.stringify(b.draft_quote) : null,
        b.customer_name != null ? String(b.customer_name).slice(0, 255) : null,
        b.customer_phone != null ? String(b.customer_phone).slice(0, 40) : null,
      ],
    );
    if (!rows.length) return res.status(404).json({ error: 'Request not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

/* ── decisions ──────────────────────────────────────────────────────────── */

router.post('/:id(\\d+)/decline', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE quote_agent_requests
          SET status = 'declined', decided_at = NOW(), decided_by = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING id, status`,
      [req.params.id, req.user?.id || null],
    );
    if (!rows.length) return res.status(409).json({ error: 'Request is not pending' });
    // Declining is a filing action only — the customer is not emailed. If
    // Doc wants to let them down gently he replies from the Mail tab, which
    // keeps that wording his.
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

/**
 * Customer-facing note. ONLY things the customer should read: invoice
 * notes render in both the emailed quote and the PDF, so the agent's
 * internal reasoning (fit verdict, market position) must never land here.
 */
function customerNotes(request) {
  const q = request.draft_quote || {};
  const parts = [];
  if (Array.isArray(q.assumptions) && q.assumptions.length) {
    // The customer genuinely needs these — "we priced this at one ink
    // colour" is the difference between this quote and the real one.
    parts.push(
      'This quote is based on the following, from your email — tell us if any of it is off and we will requote:',
      ...q.assumptions.map((a) => `• ${a.replace(/^Assumed /, '').replace(/^Priced /, '')}`),
    );
  }
  if (request.include_comparison && request.competitor?.available) {
    const c = request.competitor;
    const lines = c.entries
      .filter((e) => !e.stale)
      .map((e) => `• ${e.competitor}: $${e.their_unit.toFixed(2)} each`
        + (e.same_quantity ? '' : ` (their published price at ${e.their_quantity})`));
    if (lines.length) {
      parts.push(
        '',
        `For comparison — publicly listed prices as of ${new Date(c.entries[0].captured_at).toLocaleDateString('en-US')}:`,
        ...lines,
        `Our price: $${c.tsb_unit.toFixed(2)} each.`,
      );
    }
  }
  return parts.length ? parts.join('\n') : null;
}

// POST /:id/approve — turn the draft into a real invoice and (by default)
// email it. body: { send?: boolean, items?: [...] }
router.post('/:id(\\d+)/approve', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      'SELECT * FROM quote_agent_requests WHERE id = $1',
      [req.params.id],
    );
    const request = rows[0];
    if (!request) return res.status(404).json({ error: 'Request not found' });
    if (request.status !== 'pending') {
      return res.status(409).json({ error: `Request is already ${request.status}` });
    }
    if (!request.customer_email) {
      return res.status(400).json({ error: 'No customer email on this request' });
    }

    // Line items: the admin's edited list wins; otherwise the priced lines
    // from the draft. An approve with nothing priced is refused rather than
    // creating a $0 invoice — that was how a blank quote could reach a
    // customer.
    const drafted = (request.draft_quote?.lines || [])
      .filter((l) => l.priced)
      .map((l) => ({
        quantity: l.quantity,
        description: [l.description, l.garment && `${l.quality_tier} ${l.garment}`, l.method]
          .filter(Boolean).join(' — ').slice(0, 500),
        unit_price: l.per_shirt,
        total: l.total,
      }));
    const items = Array.isArray(req.body?.items) && req.body.items.length
      ? req.body.items.slice(0, 50).map((it) => ({
        quantity: Math.max(1, parseInt(it.quantity, 10) || 1),
        description: String(it.description || '').slice(0, 500),
        unit_price: Number(it.unit_price) || 0,
        total: Number(it.total) || (Number(it.unit_price) || 0) * (parseInt(it.quantity, 10) || 1),
      }))
      : drafted;

    if (!items.length || items.every((it) => it.total <= 0)) {
      return res.status(400).json({
        error: 'Nothing priced to approve — price the lines first, or reply by hand from the Mail tab.',
      });
    }

    const subtotal = Number(items.reduce((n, it) => n + it.total, 0).toFixed(2));

    await client.query('BEGIN');
    const invoiceNumber = await generateInvoiceNumber();
    const ins = await client.query(
      `INSERT INTO invoices
         (invoice_number, customer_name, customer_email, customer_phone,
          items, subtotal, tax, shipping, discount, total, amount_paid, amount_due,
          notes, status, deposit_percent)
       VALUES ($1,$2,$3,$4,$5,$6,0,0,0,$6,0,$6,$7,'draft',50)
       RETURNING *`,
      [
        invoiceNumber,
        request.customer_name || request.customer_email,
        request.customer_email,
        request.customer_phone,
        JSON.stringify(items),
        subtotal,
        customerNotes(request),
      ],
    );
    const invoice = ins.rows[0];

    await client.query(
      `UPDATE quote_agent_requests
          SET status = 'approved', invoice_id = $2, decided_at = NOW(), decided_by = $3,
              updated_at = NOW()
        WHERE id = $1`,
      [request.id, invoice.id, req.user?.id || null],
    );
    await client.query('COMMIT');

    // Outside the transaction: an order row and an email are both things we
    // don't want to roll the approval back over.
    try {
      const { ensureOrderForInvoice } = await import('../lib/orderFromInvoice.js');
      invoice.quote_id = await ensureOrderForInvoice(invoice);
    } catch (err) {
      console.error(`[quote-agent] could not open an order for ${invoice.invoice_number}:`, err.message);
    }

    const shouldSend = req.body?.send !== false;
    if (!shouldSend) {
      return res.status(201).json({ invoice_id: invoice.id, invoice_number: invoice.invoice_number, sent: false });
    }

    const sent = await sendInvoiceEmail(invoice.id);
    if (sent.error) {
      // The invoice exists and the request is approved; only the email
      // failed. Say exactly that, so nobody re-approves and double-invoices.
      return res.status(sent.status || 502).json({
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        sent: false,
        error: `${sent.error} The invoice was created — send it from the Invoices tab.`,
      });
    }

    await pool.query(
      'UPDATE quote_agent_requests SET sent_at = NOW(), updated_at = NOW() WHERE id = $1',
      [request.id],
    );
    res.status(201).json({
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number,
      sent: true,
      to: request.customer_email,
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already closed */ }
    next(err);
  } finally {
    client.release();
  }
});

/* ── benchmarks ─────────────────────────────────────────────────────────── */

// GET /benchmarks — market position, independent of any one quote.
router.get('/benchmarks', async (_req, res, next) => {
  try {
    res.json({
      rows: await marketPositionSummary(),
      live_collection_enabled: !!process.env.FIRECRAWL_API_KEY,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/benchmarks/run', async (_req, res, next) => {
  try {
    res.json(await runCompetitorBenchmarkRun());
  } catch (err) {
    next(err);
  }
});

export default router;
