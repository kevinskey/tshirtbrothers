// Christmas gift signups — public collection form + admin review.
//
// Doc mails a physical Christmas gift to customers; this is how we get a
// shippable address out of them. Two routers:
//
//   publicRouter  → mounted at /api/gift-signup  (no auth, rate limited)
//   router        → mounted at /api/admin/gift-signups (admin JWT)
//
// Addresses land in christmas_gift_signups (the mailing list of record) and,
// when the email matches a real account, are copied onto that users row so
// the customers database carries the address too. Guests have no users row
// (users.password_hash is NOT NULL — we don't fabricate accounts), so the
// admin customers list overlays their gift address instead.

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import pool from '../db.js';
import { authenticate, adminOnly } from '../middleware/auth.js';

export const publicRouter = Router();
const router = Router();

// A household submits once, maybe twice if they fix a typo. Eight per hour
// per network is generous for a family on one IP and useless for a script.
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many submissions from this network — try again later.' },
});

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const str = (v, max) =>
  typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null;

// "PO Box 221", "P.O.B. 4", "Post Office Box 19" — all of them mean we can
// ship USPS only, which Doc needs to know before buying a label.
const PO_BOX_RE = /\b(p\.?\s*o\.?\s*box|post\s*office\s*box|p\.?\s*o\.?\s*b\b)/i;

/* ── Public: submit the form ──────────────────────────────────────────── */

publicRouter.post('/', signupLimiter, async (req, res) => {
  try {
    const b = req.body || {};

    // Honeypot — hidden field the real form never fills. Same play as
    // /api/auth/register: respond ok and insert nothing, so a bot gets no
    // signal that it was caught.
    if (typeof b.company_website === 'string' && b.company_website.trim() !== '') {
      console.warn(`[gift-signup] honeypot swallowed: ${b.email} from ${req.ip}`);
      return res.json({ ok: true });
    }

    const name = str(b.name, 255);
    const email = str(b.email, 255);
    const address_line1 = str(b.address_line1, 255);
    const city = str(b.city, 255);
    const state = str(b.state, 50);
    const zip = str(b.zip, 20);

    const missing = [];
    if (!name) missing.push('name');
    if (!email || !EMAIL_RE.test(email)) missing.push('email');
    if (!address_line1) missing.push('address_line1');
    if (!city) missing.push('city');
    if (!state) missing.push('state');
    if (!zip) missing.push('zip');
    if (missing.length) {
      return res.status(400).json({
        error: 'Please fill in your name, email, and full mailing address.',
        missing,
      });
    }

    const cleanEmail = email.toLowerCase();
    const address_line2 = str(b.address_line2, 255);
    const phone = str(b.phone, 50);
    const shirt_size = str(b.shirt_size, 20);
    const notes = str(b.notes, 2000);
    const country = str(b.country, 100) || 'US';
    const isPoBox = PO_BOX_RE.test(`${address_line1} ${address_line2 || ''}`);

    // Upsert: a resubmit corrects the address instead of printing a second
    // label for the same household. Fulfillment fields (status/shipped_at/
    // tracking) are deliberately left alone — a late edit must not un-ship
    // a gift Doc already mailed.
    const { rows } = await pool.query(
      `INSERT INTO christmas_gift_signups
         (name, email, phone, address_line1, address_line2, city, state, zip,
          country, is_po_box, shirt_size, notes, source, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (LOWER(email)) DO UPDATE SET
         name          = EXCLUDED.name,
         phone         = COALESCE(EXCLUDED.phone, christmas_gift_signups.phone),
         address_line1 = EXCLUDED.address_line1,
         address_line2 = EXCLUDED.address_line2,
         city          = EXCLUDED.city,
         state         = EXCLUDED.state,
         zip           = EXCLUDED.zip,
         country       = EXCLUDED.country,
         is_po_box     = EXCLUDED.is_po_box,
         shirt_size    = COALESCE(EXCLUDED.shirt_size, christmas_gift_signups.shirt_size),
         notes         = COALESCE(EXCLUDED.notes, christmas_gift_signups.notes),
         updated_at    = NOW()
       RETURNING id`,
      [
        name, cleanEmail, phone, address_line1, address_line2, city, state, zip,
        country, isPoBox, shirt_size, notes,
        str(b.source, 100) || 'christmas-gift-page',
        req.ip || null, (req.get('user-agent') || '').slice(0, 1000) || null,
      ],
    );

    // Push the address onto the customer record when they have an account.
    // Name/phone only fill blanks (their account name is theirs to set);
    // the address is authoritative here because they just typed it.
    await pool.query(
      `UPDATE users SET
         name           = COALESCE(NULLIF(TRIM(name), ''), $1),
         phone          = COALESCE(NULLIF(TRIM(phone), ''), $2),
         address_street = $3,
         address_city   = $4,
         address_state  = $5,
         address_zip    = $6
       WHERE LOWER(email) = $7 AND role = 'customer'`,
      [
        name, phone,
        address_line2 ? `${address_line1}, ${address_line2}` : address_line1,
        city, state, zip, cleanEmail,
      ],
    );

    res.json({ ok: true, id: rows[0].id, po_box: isPoBox });
  } catch (err) {
    console.error('[gift-signup] submit failed:', err.message);
    res.status(500).json({ error: 'Could not save your address right now. Please try again.' });
  }
});

/* ── Admin ────────────────────────────────────────────────────────────── */

router.use(authenticate, adminOnly);

// GET / — every signup, newest first, with whether they're a known customer
// and whether they've ever actually paid us (handy when the gift list is
// bigger than the gift budget).
router.get('/', async (req, res, next) => {
  try {
    const { status, search } = req.query;
    const params = [];
    let where = 'WHERE 1=1';
    if (status && ['new', 'shipped', 'skipped'].includes(String(status))) {
      params.push(String(status));
      where += ` AND g.status = $${params.length}`;
    }
    if (search) {
      params.push(`%${String(search)}%`);
      where += ` AND (g.name ILIKE $${params.length} OR g.email ILIKE $${params.length}
                   OR g.city ILIKE $${params.length} OR g.zip ILIKE $${params.length})`;
    }
    const { rows } = await pool.query(
      `SELECT g.*,
              (u.id IS NOT NULL) AS has_account,
              COALESCE(p.paid_orders, 0)::int AS paid_orders
         FROM christmas_gift_signups g
         LEFT JOIN users u ON LOWER(u.email) = LOWER(g.email) AND u.role = 'customer'
         LEFT JOIN (
           SELECT LOWER(customer_email) AS email, COUNT(*)::int AS paid_orders
             FROM invoices
            WHERE amount_paid > 0 AND customer_email IS NOT NULL AND customer_email <> ''
            GROUP BY 1
         ) p ON p.email = LOWER(g.email)
         ${where}
         ORDER BY g.created_at DESC`,
      params,
    );
    const counts = await pool.query(
      `SELECT status, COUNT(*)::int AS n FROM christmas_gift_signups GROUP BY status`,
    );
    res.json({
      signups: rows,
      counts: counts.rows.reduce((acc, r) => ({ ...acc, [r.status]: r.n }), {}),
    });
  } catch (err) { next(err); }
});

// GET /export.csv — the mailing list, ready for labels or a mail-merge.
router.get('/export.csv', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT name, email, phone, address_line1, address_line2, city, state, zip,
              country, is_po_box, shirt_size, notes, status, tracking_code, created_at
         FROM christmas_gift_signups
        ORDER BY created_at ASC`,
    );
    const cols = [
      'name', 'email', 'phone', 'address_line1', 'address_line2', 'city', 'state',
      'zip', 'country', 'is_po_box', 'shirt_size', 'notes', 'status',
      'tracking_code', 'created_at',
    ];
    // Prefix a cell that starts with =, +, - or @ with a quote so Excel
    // doesn't evaluate a pasted note as a formula.
    const cell = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [
      cols.join(','),
      ...rows.map((r) => cols.map((c) => cell(r[c])).join(',')),
    ].join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="christmas-gift-list.csv"');
    res.send(csv);
  } catch (err) { next(err); }
});

// PATCH /:id — fulfillment: mark shipped (with optional tracking) or skipped.
router.patch('/:id(\\d+)', async (req, res, next) => {
  try {
    const { status, tracking_code, notes } = req.body || {};
    if (status && !['new', 'shipped', 'skipped'].includes(String(status))) {
      return res.status(400).json({ error: 'status must be new, shipped or skipped' });
    }
    const { rows } = await pool.query(
      `UPDATE christmas_gift_signups SET
         status        = COALESCE($1, status),
         tracking_code = COALESCE($2, tracking_code),
         notes         = COALESCE($3, notes),
         shipped_at    = CASE WHEN $1 = 'shipped' THEN COALESCE(shipped_at, NOW())
                              WHEN $1 IS NOT NULL THEN NULL
                              ELSE shipped_at END,
         updated_at    = NOW()
       WHERE id = $4
       RETURNING *`,
      [status || null, tracking_code || null, notes || null, req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete('/:id(\\d+)', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM christmas_gift_signups WHERE id = $1', [req.params.id],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
