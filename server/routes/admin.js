import express, { Router } from 'express';
import crypto from 'crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { fetchProducts, fetchAllStylePrices, fetchAllStyleSkuData } from '../services/ssActivewear.js';
import pool from '../db.js';
import { resolveOrderMoney } from '../lib/orderMoney.js';

const router = Router();

// Everything below this point is admin-only.
//
// Two "temporary" public diagnostics used to sit ABOVE this line:
// /debug-fetchsizes-public/:styleId and /debug-sizes-public/:styleId. Both
// were unauthenticated and unthrottled, and the second echoed the request
// URL, confirmed whether SS_ACCOUNT_NUMBER / SS_API_KEY were set, and
// proxied live S&S calls on our credentials for any style id a stranger
// cared to supply. Nothing in the client ever called either one.
router.use(authenticate, adminOnly);

// POST /sync-products - Sync products from S&S Activewear
// POST /backfill-prices — fill wholesale for the whole S&S catalog from ONE
// bulk call, no full re-sync. Fast path for "why are prices missing?":
// updates base_price for every product the bulk map covers, never nulling.
router.post('/backfill-prices', async (req, res, next) => {
  try {
    const prices = await fetchAllStylePrices();
    let updated = 0;
    for (const [styleId, price] of prices) {
      const r = await pool.query(
        `UPDATE products
            SET base_price = $2, last_synced = NOW()
          WHERE ss_id = $1
            AND (base_price IS NULL OR base_price <> $2)`,
        [styleId, price],
      );
      updated += r.rowCount;
    }
    res.json({ styles_priced: prices.size, products_updated: updated });
  } catch (err) { next(err); }
});

router.post('/sync-products', async (req, res, next) => {
  try {
    const result = await fetchProducts({ limit: 10000 });
    const products = result.products || [];
    console.log(`Syncing ${products.length} products...`);

    // Colors, sizes and wholesale price for the WHOLE catalog in ONE call.
    //
    // This replaces a per-style loop over ~6200 styles at 3 in flight. S&S
    // answered most of those with 429 (19624 in a single log), which filled
    // only ~230/6191 prices and left colors and sizes blank on ~96% of the
    // table. One unfiltered /products/ call returns the same information as
    // ~150k SKU rows in ~37MB and takes about 35 seconds.
    //
    // Deliberately NOT also calling fetchAllStylePrices: it hits the same
    // unfiltered endpoint, which S&S throttles to roughly one call per hour,
    // so a second bulk call in the same sync would simply 503. The sku-data
    // response already carries customerPrice, making the price call redundant.
    let bulkSku = new Map();
    let bulkError = null;
    try {
      bulkSku = await fetchAllStyleSkuData();
      console.log(`[sync] bulk sku data for ${bulkSku.size} styles`);
    } catch (err) {
      bulkError = err.message;
      // No per-style fallback on purpose — that is the 6200-request path this
      // replaced. The upsert below keeps existing colors/sizes when the
      // incoming arrays are empty, so a failed fetch costs this sync's
      // freshness and nothing already stored.
      console.error(`[sync] bulk sku fetch failed, keeping stored colors/sizes: ${err.message}`);
    }

    let sizesFilled = 0;
    let colorsFilled = 0;
    let pricesFilled = 0;
    let notInFeed = 0;
    for (const p of products) {
      const sku = bulkSku.get(String(p.ss_id));
      // Absent from the feed means the style has no active SKUs — unknown,
      // not empty. Leave it entirely alone.
      if (!sku) { notInFeed++; continue; }

      if (sku.sizes.length > 0) {
        p.sizes = sku.sizes;
        sizesFilled++;
      }
      // Only when /styles/ gave us nothing: its styleColors shape is
      // {name,hex,image} against the SKU feed's richer {name,hex,swatch,image},
      // and overwriting a populated list would churn rows for no gain.
      if (sku.colors.length > 0 && !(p.colors || []).length) {
        p.colors = sku.colors;
        colorsFilled++;
      }
      if (sku.customer_price != null && sku.customer_price > 0 && p.base_price == null) {
        p.base_price = sku.customer_price;
        pricesFilled++;
      }
    }
    console.log(
      `[sync] from bulk feed: sizes=${sizesFilled} colors=${colorsFilled} ` +
      `prices=${pricesFilled} of ${products.length} (not in feed: ${notInFeed})`
    );

    let upserted = 0;
    for (const product of products) {
      await pool.query(
        `INSERT INTO products (ss_id, name, brand, category, style_number, base_price, colors, sizes, image_url, back_image_url, specifications, price_breaks, last_synced)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
         ON CONFLICT (ss_id) DO UPDATE SET
           name = EXCLUDED.name,
           brand = EXCLUDED.brand,
           category = EXCLUDED.category,
           style_number = EXCLUDED.style_number,
           base_price = COALESCE(EXCLUDED.base_price, products.base_price),
           -- An empty array here means S&S told us nothing about this style,
           -- not that the style lost its colors/sizes: /styles/ returns
           -- neither, so a throttled or failed SKU fetch leaves them empty
           -- and this upsert used to persist that over good data — which is
           -- what wiped sizes on ~96% of the catalog. Keep what we have.
           -- Still load-bearing now that the fetch is bulk: one failed call
           -- would otherwise blank every style at once instead of a few.
           colors = CASE WHEN EXCLUDED.colors::text = '[]' THEN products.colors ELSE EXCLUDED.colors END,
           sizes  = CASE WHEN EXCLUDED.sizes::text  = '[]' THEN products.sizes  ELSE EXCLUDED.sizes  END,
           image_url = EXCLUDED.image_url,
           back_image_url = EXCLUDED.back_image_url,
           specifications = EXCLUDED.specifications,
           price_breaks = EXCLUDED.price_breaks,
           last_synced = NOW()`,
        [
          product.ss_id,
          product.name,
          product.brand,
          product.category,
          product.style_number || null,
          product.base_price,
          JSON.stringify(product.colors || []),
          JSON.stringify(product.sizes || []),
          product.image_url,
          product.back_image_url,
          JSON.stringify(product.specifications || {}),
          JSON.stringify(product.price_breaks || []),
        ]
      );
      upserted++;
    }

    res.json({
      message: 'Product sync complete',
      upserted,
      sizesFilled,
      colorsFilled,
      pricesFilled,
      notInFeed,
      // Surfaced so a throttled sync is visible to whoever clicked Sync,
      // rather than looking like a success that filled nothing.
      ...(bulkError ? { bulkFetchError: bulkError } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// GET /debug-sizes/:styleId — diagnostic for the size-backfill sync.
// Returns the raw S&S response so we can verify field names and data
// shape on prod without SSH access.
router.get('/debug-sizes/:styleId', async (req, res, next) => {
  try {
    const accountNumber = process.env.SS_ACCOUNT_NUMBER;
    const apiKey = process.env.SS_API_KEY;
    if (!accountNumber || !apiKey) {
      return res.json({ error: 'S&S credentials not configured', accountSet: !!accountNumber, keySet: !!apiKey });
    }
    const credentials = Buffer.from(`${accountNumber}:${apiKey}`).toString('base64');
    const url = `https://api.ssactivewear.com/v2/products/?styleid=${req.params.styleId}&fields=sizeName,colorName`;
    const r = await fetch(url, {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
    });
    const text = await r.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    const sample = Array.isArray(parsed) ? parsed.slice(0, 3) : null;
    return res.json({
      url,
      status: r.status,
      ok: r.ok,
      isArray: Array.isArray(parsed),
      itemCount: Array.isArray(parsed) ? parsed.length : null,
      sample,
      rawFirst300: text.slice(0, 300),
    });
  } catch (err) {
    next(err);
  }
});

// POST /upload-url - Generate presigned upload URL for DO Spaces
router.post('/upload-url', async (req, res, next) => {
  try {
    const { filename, contentType } = req.body;

    if (!filename || !contentType) {
      return res.status(400).json({ error: 'filename and contentType are required' });
    }

    const { getSpacesClient, publicUrl, SPACES_BUCKET } = await import('../services/spaces.js');

    const key = `uploads/${Date.now()}-${filename}`;

    const command = new PutObjectCommand({
      Bucket: SPACES_BUCKET,
      Key: key,
      ContentType: contentType,
      ACL: 'public-read',
    });

    const uploadUrl = await getSignedUrl(getSpacesClient(), command, { expiresIn: 3600 });
    const fileUrl = publicUrl(key);

    res.json({ uploadUrl, fileUrl });
  } catch (err) {
    next(err);
  }
});

// GET /customers - List all registered customers with design/quote counts
// POST /customers - Create a new customer
router.post('/customers', async (req, res, next) => {
  try {
    const { name, email, phone } = req.body;
    if (!name || !email) return res.status(400).json({ error: 'name and email required' });

    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) return res.status(409).json({ error: 'Email already exists' });

    const bcrypt = (await import('bcryptjs')).default;
    const hash = await bcrypt.hash(Math.random().toString(36).slice(2) + Date.now(), 10);

    const result = await pool.query(
      'INSERT INTO users (name, email, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, email, phone, created_at',
      [name, email, phone || null, hash, 'customer']
    );

    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// POST /customers/bulk-import - Create many customers at once from a CSV upload
// Body: { rows: [{ name, email, phone? }, ...], update_existing?: boolean }
// If update_existing is true, existing emails have their name/phone updated
// (empty fields in the CSV leave the existing value alone). Otherwise they're
// skipped. Returns per-row status so the UI can show a preview.
router.post('/customers/bulk-import', async (req, res, next) => {
  try {
    const { rows, update_existing = false } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'rows must be a non-empty array' });
    }
    if (rows.length > 5000) {
      return res.status(400).json({ error: 'Too many rows (max 5000 per import)' });
    }

    const bcrypt = (await import('bcryptjs')).default;
    const results = [];
    let created = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] || {};
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      const email = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
      const phoneValue = typeof row.phone === 'string' && row.phone.trim() ? row.phone.trim() : null;

      if (!name || !email) {
        failed++;
        results.push({ row: i + 1, email, status: 'error', message: 'name and email are required' });
        continue;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        failed++;
        results.push({ row: i + 1, email, status: 'error', message: 'invalid email' });
        continue;
      }

      try {
        const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
        if (existing.rows.length > 0) {
          if (update_existing) {
            await pool.query(
              'UPDATE users SET name = COALESCE(NULLIF($1, \'\'), name), phone = COALESCE($2, phone) WHERE id = $3',
              [name, phoneValue, existing.rows[0].id]
            );
            updated++;
            results.push({ row: i + 1, email, status: 'updated' });
          } else {
            skipped++;
            results.push({ row: i + 1, email, status: 'skipped', message: 'email already exists' });
          }
          continue;
        }
        const hash = await bcrypt.hash(Math.random().toString(36).slice(2) + Date.now(), 10);
        await pool.query(
          'INSERT INTO users (name, email, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
          [name, email, phoneValue, hash, 'customer']
        );
        created++;
        results.push({ row: i + 1, email, status: 'created' });
      } catch (innerErr) {
        failed++;
        results.push({ row: i + 1, email, status: 'error', message: innerErr.message || 'insert failed' });
      }
    }

    res.json({ created, updated, skipped, failed, total: rows.length, results });
  } catch (err) {
    next(err);
  }
});

// DELETE /customers/:id - Delete a customer
router.delete('/customers/:id', async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM users WHERE id = $1 AND role = $2 RETURNING id', [req.params.id, 'customer']);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// POST /customers/bulk-delete - Delete several customers at once (bot
// cleanup). Account rows only — guests (id "guest:<email>") have no users
// row to delete. Same scope as the single delete: role='customer' only,
// so an admin account can never be swept up.
router.post('/customers/bulk-delete', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids)
      ? [...new Set(req.body.ids.map(Number).filter(Number.isInteger))].slice(0, 500)
      : [];
    if (ids.length === 0) return res.status(400).json({ error: 'ids required' });
    const result = await pool.query(
      `DELETE FROM users WHERE id = ANY($1::int[]) AND role = 'customer' RETURNING id`,
      [ids],
    );
    res.json({ deleted: result.rows.length });
  } catch (err) {
    next(err);
  }
});

// PUT /customers/:id - Update customer contact info
router.put('/customers/:id', async (req, res, next) => {
  try {
    const {
      name,
      phone,
      address_street,
      address_city,
      address_state,
      address_zip,
    } = req.body || {};
    // Emails arrive pasted from mail clients as "mailto:x@y.com" — strip it.
    const email = req.body?.email ? String(req.body.email).replace(/^mailto:/i, '').trim() : req.body?.email;

    // Guest customers (no account) live only on their quotes/invoices/DTF orders; their
    // list id is "guest:<email>". Update those records directly.
    if (String(req.params.id).startsWith('guest:')) {
      const gEmail = String(req.params.id).slice(6).toLowerCase();
      await pool.query(
        `UPDATE quotes SET customer_name = COALESCE($1, customer_name),
           customer_phone = COALESCE($2, customer_phone),
           customer_email = COALESCE($3, customer_email)
         WHERE LOWER(customer_email) = $4`,
        [name || null, phone || null, email || null, gEmail],
      );
      await pool.query(
        `UPDATE invoices SET customer_name = COALESCE($1, customer_name),
           customer_phone = COALESCE($2, customer_phone),
           customer_email = COALESCE($3, customer_email)
         WHERE LOWER(customer_email) = $4`,
        [name || null, phone || null, email || null, gEmail],
      );
      await pool.query(
        `UPDATE gang_sheet_orders SET customer_name = COALESCE($1, customer_name),
           customer_phone = COALESCE($2, customer_phone),
           customer_email = COALESCE($3, customer_email)
         WHERE LOWER(customer_email) = $4`,
        [name || null, phone || null, email || null, gEmail],
      );
      return res.json({
        id: `guest:${(email || gEmail).toLowerCase()}`,
        name: name || null, email: email || gEmail, phone: phone || null, guest: true,
      });
    }

    // If email is being changed, ensure it's not already in use
    if (email) {
      const dup = await pool.query(
        'SELECT id FROM users WHERE email = $1 AND id <> $2',
        [email, req.params.id],
      );
      if (dup.rows.length > 0) return res.status(409).json({ error: 'Email already in use' });
    }

    const { rows } = await pool.query(
      `UPDATE users SET
         name           = COALESCE($1, name),
         email          = COALESCE($2, email),
         phone          = COALESCE($3, phone),
         address_street = COALESCE($4, address_street),
         address_city   = COALESCE($5, address_city),
         address_state  = COALESCE($6, address_state),
         address_zip    = COALESCE($7, address_zip)
       WHERE id = $8 AND role = 'customer'
       RETURNING id, name, email, phone, address_street, address_city, address_state, address_zip, created_at`,
      [
        name || null,
        email || null,
        phone || null,
        address_street || null,
        address_city || null,
        address_state || null,
        address_zip || null,
        req.params.id,
      ],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

router.get('/customers', async (req, res, next) => {
  try {
    const { search } = req.query;
    let whereClause = "WHERE u.role = 'customer'";
    const params = [];

    if (search) {
      params.push(`%${search}%`);
      whereClause += ` AND (u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`;
    }

    const { rows } = await pool.query(
      `SELECT
         u.id, u.email, u.name, u.phone,
         u.address_street, u.address_city, u.address_state, u.address_zip,
         u.created_at,
         COALESCE(d.design_count, 0)::int AS design_count,
         COALESCE(q.quote_count, 0)::int AS quote_count
       FROM users u
       LEFT JOIN (
         SELECT user_id, COUNT(*) AS design_count FROM saved_designs GROUP BY user_id
       ) d ON d.user_id = u.id
       LEFT JOIN (
         SELECT
           COALESCE(qu.user_id, eu.id) AS user_id,
           COUNT(DISTINCT qu.id) AS quote_count
         FROM quotes qu
         LEFT JOIN users eu ON LOWER(eu.email) = LOWER(qu.customer_email)
         WHERE qu.user_id IS NOT NULL OR eu.id IS NOT NULL
         GROUP BY COALESCE(qu.user_id, eu.id)
       ) q ON q.user_id = u.id
       ${whereClause}
       ORDER BY u.created_at DESC`,
      params
    );

    // Guest customers: people invoiced, quoted or buying DTF without an account. They
    // live only in quotes/invoices, so an accounts-only search hid them
    // from the invoice picker. Deduped by email, newest record wins.
    const guestParams = [];
    let guestFilter = '';
    if (search) {
      guestParams.push(`%${search}%`);
      guestFilter = ` AND (g.name ILIKE $${guestParams.length} OR g.email ILIKE $${guestParams.length})`;
    }
    const guests = await pool.query(
      `SELECT DISTINCT ON (lower(g.email))
              'guest:' || lower(g.email) AS id,
              g.email, g.name, g.phone,
              g.address AS address_street,
              NULL::text AS address_city, NULL::text AS address_state, NULL::text AS address_zip,
              g.created_at,
              0::int AS design_count, 0::int AS quote_count
         FROM (
           SELECT customer_name AS name, customer_email AS email,
                  customer_phone AS phone,
                  -- customer_address became JSONB with the invoice editor:
                  -- {"address": "<freeform>"} or a structured object. The
                  -- bare column here made the UNION jsonb-vs-text and 500'd
                  -- the whole customers list (and every customer picker).
                  COALESCE(customer_address->>'address',
                           customer_address->>'line1',
                           customer_address #>> '{}') AS address,
                  created_at
             FROM invoices
            WHERE customer_email IS NOT NULL AND customer_email <> ''
           UNION ALL
           SELECT customer_name, customer_email, customer_phone, NULL, created_at
             FROM quotes
            WHERE customer_email IS NOT NULL AND customer_email <> ''
           UNION ALL
           -- DTF buyers from before checkout created accounts for them.
           SELECT customer_name, customer_email, customer_phone, ship_address->>'line1', created_at
             FROM gang_sheet_orders
            WHERE paid_at IS NOT NULL AND customer_email IS NOT NULL AND customer_email <> ''
         ) g
        WHERE lower(g.email) NOT IN (SELECT lower(email) FROM users WHERE email IS NOT NULL)
          ${guestFilter}
        ORDER BY lower(g.email), g.created_at DESC`,
      guestParams,
    );

    // Enrich every row (accounts + guests) with buying status and
    // first-party activity, keyed by lowercased email. "Buying" = money has
    // actually moved: a paid/partial invoice or a paid gang-sheet order.
    const spend = await pool.query(
      `SELECT lower(email) AS email,
              SUM(cents)::bigint AS paid_cents,
              COUNT(*)::int AS paid_orders
         FROM (
           SELECT customer_email AS email, ROUND(amount_paid * 100)::bigint AS cents
             FROM invoices
            WHERE amount_paid > 0 AND customer_email IS NOT NULL AND customer_email <> ''
           UNION ALL
           SELECT customer_email, (price_cents + COALESCE(shipping_cents, 0))::bigint
             FROM gang_sheet_orders
            WHERE paid_at IS NOT NULL AND customer_email IS NOT NULL AND customer_email <> ''
         ) p
        GROUP BY 1`,
    );
    const activity = await pool.query(
      `SELECT lower(email) AS email, event, COUNT(*)::int AS n, MAX(created_at) AS last_at
         FROM activity_events
        WHERE email IS NOT NULL
        GROUP BY 1, 2`,
    );
    // Mailing addresses collected by the Christmas gift form (/christmas-gift).
    // Guests have no users row to store an address on, so their address lives
    // only in christmas_gift_signups — overlay it here (and onto accounts whose
    // address fields are still blank) so the customers list shows one truth.
    const giftAddresses = await pool.query(
      `SELECT LOWER(email) AS email,
              CASE WHEN address_line2 IS NOT NULL AND address_line2 <> ''
                   THEN address_line1 || ', ' || address_line2
                   ELSE address_line1 END AS address_street,
              city AS address_city, state AS address_state, zip AS address_zip
         FROM christmas_gift_signups`,
    );
    const giftByEmail = new Map(giftAddresses.rows.map((r) => [r.email, r]));

    const spendByEmail = new Map(spend.rows.map((r) => [r.email, r]));
    const activityByEmail = new Map();
    for (const r of activity.rows) {
      const cur = activityByEmail.get(r.email) || { events: {}, last_active: null };
      cur.events[r.event] = r.n;
      if (!cur.last_active || r.last_at > cur.last_active) cur.last_active = r.last_at;
      activityByEmail.set(r.email, cur);
    }
    const enrich = (row) => {
      const key = (row.email || '').toLowerCase();
      const s = spendByEmail.get(key);
      const a = activityByEmail.get(key);
      const gift = giftByEmail.get(key);
      const blank = (v) => v === null || v === undefined || String(v).trim() === '';
      return {
        ...row,
        ...(gift && blank(row.address_street)
          ? {
            address_street: gift.address_street,
            address_city: gift.address_city,
            address_state: gift.address_state,
            address_zip: gift.address_zip,
            address_source: 'christmas-gift',
          }
          : {}),
        buying: !!s,
        paid_orders: s ? s.paid_orders : 0,
        paid_cents: s ? Number(s.paid_cents) : 0,
        activity: a ? a.events : {},
        last_active: a ? a.last_active : null,
      };
    };

    res.json([...rows.map(enrich), ...guests.rows.map(enrich)]);
  } catch (err) {
    next(err);
  }
});

// GET /customers/:id - Get single customer with their designs and quotes
router.get('/customers/:id', async (req, res, next) => {
  try {
    const { id } = req.params;

    // Guest customers (no users row) are addressed as "guest:<email>" in the
    // list; the integer lookups below would 500 on that, which blanked the
    // whole detail page. Synthesize the customer from their latest quote /
    // invoice contact info and run the email-keyed queries only.
    const isGuest = String(id).startsWith('guest:');
    let customer;
    let designsResult = { rows: [] };
    let quotesResult;
    let notesResult = { rows: [] };

    if (isGuest) {
      const gEmail = String(id).slice('guest:'.length).toLowerCase();
      if (!gEmail) return res.status(404).json({ error: 'Customer not found' });
      const contact = await pool.query(
        `SELECT customer_name AS name, customer_phone AS phone, created_at
           FROM (
             SELECT customer_name, customer_phone, created_at FROM quotes WHERE LOWER(customer_email) = $1
             UNION ALL
             SELECT customer_name, customer_phone, created_at FROM invoices WHERE LOWER(customer_email) = $1
           ) c ORDER BY created_at DESC LIMIT 1`,
        [gEmail]
      );
      if (contact.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
      customer = {
        id, guest: true, email: gEmail,
        name: contact.rows[0].name, phone: contact.rows[0].phone,
        address_street: null, address_city: null, address_state: null, address_zip: null,
        created_at: contact.rows[0].created_at,
      };
      quotesResult = await pool.query(
        `SELECT id, product_name, quantity, status, estimated_price, created_at
         FROM quotes WHERE LOWER(customer_email) = $1 ORDER BY created_at DESC`,
        [gEmail]
      );
    } else {
      const userResult = await pool.query(
        "SELECT id, email, name, phone, address_street, address_city, address_state, address_zip, created_at FROM users WHERE id = $1 AND role = 'customer'",
        [id]
      );

      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'Customer not found' });
      }

      customer = userResult.rows[0];

      designsResult = await pool.query(
        `SELECT id, name, product_name, mockup_url, print_url, created_at
         FROM saved_designs WHERE user_id = $1 ORDER BY created_at DESC`,
        [id]
      );

      quotesResult = await pool.query(
        `SELECT id, product_name, quantity, status, estimated_price, created_at
         FROM quotes WHERE user_id = $1 OR LOWER(customer_email) = LOWER($2) ORDER BY created_at DESC`,
        [id, customer.email]
      );
    }

    // Customer 360°: also pull invoices for this customer's email so the
    // detail modal shows the full revenue picture, not just open quotes.
    // Invoices link by email (no FK to users), so we match on the lowered email.
    const invoicesResult = await pool.query(
      `SELECT id, invoice_number, total, amount_paid, amount_due, status, payments,
              created_at, due_date, sent_at, quote_id
       FROM invoices WHERE LOWER(customer_email) = LOWER($1) ORDER BY created_at DESC`,
      [customer.email]
    );

    // Lifetime revenue summary (paid only) + outstanding balance.
    const totalsRow = await pool.query(
      `SELECT
         COALESCE(SUM(amount_paid), 0)::numeric AS lifetime_paid,
         COALESCE(SUM(amount_due), 0)::numeric AS outstanding_balance,
         COUNT(*) FILTER (WHERE status = 'paid') AS paid_invoice_count
       FROM invoices WHERE LOWER(customer_email) = LOWER($1)`,
      [customer.email]
    );
    const totals = totalsRow.rows[0] || { lifetime_paid: 0, outstanding_balance: 0, paid_invoice_count: 0 };

    // DTF gang sheet purchases link by email like invoices do.
    const gangSheetsResult = await pool.query(
      `SELECT id, length_ft, tier, price_cents, shipping_cents, delivery, status, paid_at, created_at
       FROM gang_sheet_orders
       WHERE LOWER(customer_email) = LOWER($1) AND status NOT IN ('pending_payment', 'canceled')
       ORDER BY created_at DESC`,
      [customer.email]
    );

    // Running admin notes log (customer page). Guests have no users row to
    // hang notes on — return an empty log rather than 500ing.
    if (!isGuest) {
      notesResult = await pool.query(
        `SELECT n.id, n.body, n.created_at, u.name AS author
         FROM customer_notes n LEFT JOIN users u ON u.id = n.created_by
         WHERE n.customer_id = $1 ORDER BY n.created_at DESC`,
        [id]
      );
    }

    res.json({
      ...customer,
      designs: designsResult.rows,
      quotes: quotesResult.rows,
      invoices: invoicesResult.rows,
      gang_sheet_orders: gangSheetsResult.rows,
      notes: notesResult.rows,
      totals: {
        lifetime_paid: Number(totals.lifetime_paid),
        outstanding_balance: Number(totals.outstanding_balance),
        paid_invoice_count: Number(totals.paid_invoice_count),
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /customers/:id/notes — append to the customer's notes log.
router.post('/customers/:id/notes', async (req, res, next) => {
  try {
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Note is empty' });
    const { rows } = await pool.query(
      `INSERT INTO customer_notes (customer_id, body, created_by)
       VALUES ($1, $2, $3) RETURNING id, body, created_at`,
      [req.params.id, body.slice(0, 5000), req.user?.id || null]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// DELETE /customers/notes/:noteId
router.delete('/customers/notes/:noteId', async (req, res, next) => {
  try {
    const { rows } = await pool.query('DELETE FROM customer_notes WHERE id = $1 RETURNING id', [req.params.noteId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Note not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// GET /customer-designs — list real customer artwork only:
//   1. Saved studio designs that actually have elements (skip blanks where the
//      customer opened the studio, picked a product, and saved without doing
//      anything — those rows show up as the customer's name with no design).
//   2. Quote uploads (`design_url` / `mockup_image_url`) — artwork the customer
//      attached when requesting a quote.
// Each row carries a `source` of 'design' | 'quote' so the admin UI can
// render the right action set.
router.get('/customer-designs', async (req, res, next) => {
  try {
    const { search } = req.query;
    const designSearch = [];
    const quoteSearch = [];
    const mockupSearch = [];
    const designParams = [];
    const quoteParams = [];
    const mockupParams = [];

    if (search) {
      designParams.push(`%${search}%`);
      designSearch.push(`(sd.name ILIKE $${designParams.length} OR u.name ILIKE $${designParams.length} OR u.email ILIKE $${designParams.length})`);
      quoteParams.push(`%${search}%`);
      quoteSearch.push(`(q.product_name ILIKE $${quoteParams.length} OR q.customer_name ILIKE $${quoteParams.length} OR q.customer_email ILIKE $${quoteParams.length})`);
      mockupParams.push(`%${search}%`);
      mockupSearch.push(`(m.name ILIKE $${mockupParams.length} OR m.customer_name ILIKE $${mockupParams.length} OR m.customer_email ILIKE $${mockupParams.length})`);
    }

    // Studio designs — only rows where the customer actually placed at least
    // one element with real content (text string or image data). Earlier
    // jsonb_array_length > 0 still let through rows like `[{}]` or rows with
    // placeholder elements where `content` was empty, which rendered as blank
    // tiles titled with the customer's name.
    const designsQ = await pool.query(
      `SELECT
         sd.id, sd.name, sd.product_name, sd.product_ss_id, sd.product_image, sd.color_index,
         sd.elements, sd.canvas_inches, sd.canvas_inches_h, sd.mockup_url, sd.print_url, sd.thumbnail, sd.created_at,
         u.name AS user_name, u.email AS user_email
       FROM saved_designs sd
       JOIN users u ON u.id = sd.user_id
       WHERE sd.elements IS NOT NULL
         AND jsonb_typeof((sd.elements)::jsonb) = 'array'
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements((sd.elements)::jsonb) e
           WHERE COALESCE(e ->> 'content', '') <> ''
         )
         ${designSearch.length ? 'AND ' + designSearch.join(' AND ') : ''}
       ORDER BY sd.created_at DESC`,
      designParams,
    );

    // Quote uploads — anything where the customer attached artwork.
    const quotesQ = await pool.query(
      `SELECT
         q.id, q.product_name, q.design_url, q.mockup_image_url, q.created_at,
         q.customer_name, q.customer_email, q.status
       FROM quotes q
       WHERE (q.design_url IS NOT NULL OR q.mockup_image_url IS NOT NULL)
         ${quoteSearch.length ? 'AND ' + quoteSearch.join(' AND ') : ''}
       ORDER BY q.created_at DESC`,
      quoteParams,
    );

    // Customer Designs — pass through every studio design with non-empty
    // elements. Thumbnail uses print_url (bare graphic) only; fall back to
    // null and let the frontend render the elements client-side onto a
    // transparent canvas. Don't use the canvas-snapshot thumbnail because
    // it includes the product backdrop (= mockup).
    const designRows = designsQ.rows.map((d) => ({
      ...d,
      id: `design-${d.id}`,
      source: 'design',
      source_id: d.id,
      thumbnail: d.print_url || null,
      product_image: null,
      mockup_url: null,
    }));

    const quoteRows = quotesQ.rows
      .filter((q) => !!q.design_url)
      .map((q) => ({
        id: `quote-${q.id}`,
        source: 'quote',
        source_id: q.id,
        name: q.product_name || 'Quote artwork',
        product_name: q.product_name || null,
        product_ss_id: null,
        product_image: null,
        color_index: null,
        elements: [],
        mockup_url: null,
        print_url: q.design_url,
        thumbnail: q.design_url,
        created_at: q.created_at,
        user_name: q.customer_name || null,
        user_email: q.customer_email || null,
        quote_status: q.status,
      }));

    // Mockups table — pre-existing customer artwork rows. Surface their
    // bare graphic (graphic_url), no product image.
    const mockupsQ = await pool.query(
      `SELECT m.id, m.name, m.graphic_url, m.customer_name, m.customer_email,
              m.created_at, m.status
       FROM mockups m
       WHERE m.graphic_url IS NOT NULL
         ${mockupSearch.length ? 'AND ' + mockupSearch.join(' AND ') : ''}
       ORDER BY m.created_at DESC`,
      mockupParams,
    );

    const mockupRows = mockupsQ.rows.map((m) => ({
      id: `mockup-${m.id}`,
      source: 'mockup',
      source_id: m.id,
      name: m.name || 'Mockup graphic',
      product_name: null,
      product_ss_id: null,
      product_image: null,
      color_index: null,
      elements: [],
      mockup_url: null,
      print_url: m.graphic_url,
      thumbnail: m.graphic_url,
      created_at: m.created_at,
      user_name: m.customer_name || null,
      user_email: m.customer_email || null,
      mockup_status: m.status,
    }));

    const merged = [...designRows, ...quoteRows, ...mockupRows].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );

    res.json(merged);
  } catch (err) {
    next(err);
  }
});

// PATCH /customer-designs/:id/owner — reassign a saved design to a different
// customer (matched by email). Used when a design saved on a shared account
// or wrong login needs its ownership corrected.
router.patch('/customer-designs/:id/owner', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { email } = req.body;
    if (!email || typeof email !== 'string') {
      return res.status(400).json({ error: 'email required' });
    }
    const userResult = await pool.query(
      "SELECT id, name, email FROM users WHERE LOWER(email) = LOWER($1) AND role = 'customer'",
      [email.trim()],
    );
    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'No customer with that email' });
    }
    const user = userResult.rows[0];
    const updated = await pool.query(
      'UPDATE saved_designs SET user_id = $1 WHERE id = $2 RETURNING id, user_id',
      [user.id, id],
    );
    if (updated.rows.length === 0) return res.status(404).json({ error: 'Design not found' });
    res.json({ id: updated.rows[0].id, new_owner: { id: user.id, email: user.email, name: user.name } });
  } catch (err) {
    next(err);
  }
});

// GET /studio-mockups — every product+graphic mockup ever generated by a
// customer save in the design studio. Surfaced on the Mockups admin page
// alongside the manual approval-workflow mockups so admins have a single
// place to see "what shirt+graphic combos exist."
router.get('/studio-mockups', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         sd.id, sd.name, sd.product_name, sd.product_ss_id, sd.product_image,
         sd.color_index, sd.elements, sd.mockup_url, sd.thumbnail, sd.created_at,
         u.name AS customer_name, u.email AS customer_email
       FROM saved_designs sd
       JOIN users u ON u.id = sd.user_id
       WHERE sd.mockup_url IS NOT NULL OR sd.thumbnail IS NOT NULL
       ORDER BY sd.created_at DESC
       LIMIT 500`,
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// GET /orders - Only quotes with money actually collected.
// A quote is not an order until a deposit or the full balance is paid, so
// status alone is never enough: admins hand-advance quotes, and an invoice
// written by hand opens its row before the customer has paid anything.
// accepted_at / balance_paid_at are stamped only by the payment paths
// (Stripe webhook, success-page verify, admin offline payment).
router.get('/orders', async (req, res, next) => {
  try {
    const { status, search, sort } = req.query;
    const params = [];
    let whereClause = "WHERE q.status IN ('accepted', 'completed')"
      + ' AND (q.accepted_at IS NOT NULL OR q.balance_paid_at IS NOT NULL)';

    if (status && status !== 'all') {
      params.push(status);
      whereClause += ` AND q.status = $${params.length}`;
    }

    if (search) {
      params.push(`%${search}%`);
      whereClause += ` AND (q.customer_name ILIKE $${params.length} OR q.customer_email ILIKE $${params.length} OR q.product_name ILIKE $${params.length})`;
    }

    let orderClause = 'ORDER BY q.accepted_at DESC NULLS LAST';
    if (sort === 'date_needed') {
      orderClause = 'ORDER BY q.date_needed ASC NULLS LAST, q.accepted_at DESC';
    } else if (sort === 'newest') {
      orderClause = 'ORDER BY q.created_at DESC';
    }

    // Every invoice on the order rides along so the Collected / Balance
    // Due columns can be resolved the same way the quotes list and the
    // order page resolve them (lib/orderMoney.js: the invoice wins). Read
    // from deposit_amount alone, the list said "$336 due" on orders whose
    // invoice was paid in full.
    const { rows } = await pool.query(
      `SELECT
         q.id, q.product_name, q.quantity, q.status, q.estimated_price, q.deposit_amount, q.accepted_at,
         q.balance_paid_at,
         q.created_at, q.date_needed, q.notes, q.admin_notes, q.shipping_method,
         q.customer_name, q.customer_email, q.customer_phone,
         COALESCE((
           SELECT json_agg(json_build_object(
             'id', i.id, 'status', i.status, 'total', i.total,
             'amount_paid', i.amount_paid, 'amount_due', i.amount_due
           ) ORDER BY i.id)
           FROM invoices i WHERE i.quote_id = q.id AND i.archived_at IS NULL
         ), '[]'::json) AS invoice_rows
       FROM quotes q
       ${whereClause}
       ${orderClause}`,
      params
    );

    res.json(rows.map(({ invoice_rows: invoiceRows, ...row }) => ({
      ...row,
      money: resolveOrderMoney(row, invoiceRows || []),
    })));
  } catch (err) {
    next(err);
  }
});

// GET /stats - Dashboard stats including pending quote count
router.get('/stats/counts', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_quotes,
        COUNT(*) FILTER (WHERE status IN ('pending','reviewed','quoted')) AS active_quotes,
        COUNT(*) FILTER (WHERE status = 'accepted' AND (accepted_at IS NOT NULL OR balance_paid_at IS NOT NULL)) AS active_orders
       FROM quotes`
    );
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /designs/:id - Delete a saved design
router.delete('/designs/:id', async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM saved_designs WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Design not found' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ─── Fabric port — admin restore-legacy + audit log ─────────────────────
//
// These endpoints exist because the Fabric (?canvas=fabric) renderer can
// silently overwrite a customer's saved v1 design with a v2 payload, and
// when the soak window catches a hydrator bug we need a way to roll back
// without losing the v2 attempt (it might be partially correct, or there
// might be other admin actions interleaved we'd miss otherwise).
//
//   GET  /admin/designs/:id/legacy-snapshot   — read elements_legacy
//   GET  /admin/designs/:id/audit-log         — read design_audit_log rows
//   POST /admin/designs/:id/restore-legacy    — swap elements ← elements_legacy,
//                                               write before/after to audit log

// GET /designs/:id/legacy-snapshot - Read the archived v1 payload, if any
router.get('/designs/:id/legacy-snapshot', async (req, res, next) => {
  try {
    const designId = parseInt(req.params.id, 10);
    if (isNaN(designId)) return res.status(400).json({ error: 'Invalid design ID' });
    const result = await pool.query(
      `SELECT id, elements_legacy, legacy_archived_at, schema_version
       FROM saved_designs WHERE id = $1`,
      [designId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Design not found' });
    const row = result.rows[0];
    if (!row.elements_legacy) return res.status(404).json({ error: 'No legacy snapshot exists for this design' });
    res.json({
      design_id: row.id,
      legacy_archived_at: row.legacy_archived_at,
      current_schema_version: row.schema_version,
      elements_legacy: row.elements_legacy,
    });
  } catch (err) {
    next(err);
  }
});

// GET /designs/:id/audit-log - Read the audit trail for a design
router.get('/designs/:id/audit-log', async (req, res, next) => {
  try {
    const designId = parseInt(req.params.id, 10);
    if (isNaN(designId)) return res.status(400).json({ error: 'Invalid design ID' });
    const result = await pool.query(
      `SELECT id, design_id, admin_user_id, action, before_payload, after_payload, notes, created_at
       FROM design_audit_log
       WHERE design_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      [designId]
    );
    res.json(result.rows);
  } catch (err) {
    next(err);
  }
});

// POST /designs/:id/restore-legacy - Roll a design back to its archived v1 payload.
// Writes an audit row with before_payload = the v2 we're throwing away,
// after_payload = the v1 we're restoring. The before_payload is the
// critical piece: it's the state we lose visibility into otherwise.
router.post('/designs/:id/restore-legacy', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const designId = parseInt(req.params.id, 10);
    if (isNaN(designId)) return res.status(400).json({ error: 'Invalid design ID' });
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 1000) : null;

    await client.query('BEGIN');

    const cur = await client.query(
      `SELECT id, elements, elements_legacy, schema_version
       FROM saved_designs WHERE id = $1 FOR UPDATE`,
      [designId]
    );
    if (cur.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Design not found' });
    }
    const row = cur.rows[0];
    if (!row.elements_legacy) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No legacy snapshot exists for this design' });
    }

    // The current `elements` is what we're about to throw away. Capture it
    // in before_payload before the UPDATE so we don't lose it forever.
    await client.query(
      `INSERT INTO design_audit_log
        (design_id, admin_user_id, action, before_payload, after_payload, notes)
       VALUES ($1, $2, 'restore-legacy', $3, $4, $5)`,
      [
        designId,
        req.user?.id ?? null,
        JSON.stringify(row.elements),
        JSON.stringify(row.elements_legacy),
        notes,
      ]
    );

    // Restore. Note: we deliberately leave elements_legacy in place — the
    // 90-day cleanup job is what removes it. A re-restore is therefore
    // idempotent (same legacy payload restored a second time) and audit
    // history accumulates one row per restore call.
    const updated = await client.query(
      `UPDATE saved_designs SET
        elements = $1,
        schema_version = 1,
        updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, schema_version, updated_at`,
      [JSON.stringify(row.elements_legacy), designId]
    );

    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// PUT /products/:id/pricing - Update product pricing
router.put('/products/:id/pricing', async (req, res, next) => {
  try {
    const { custom_price, price_visible } = req.body;
    const result = await pool.query(
      `UPDATE products SET
        custom_price = $1,
        price_visible = COALESCE($2, price_visible)
      WHERE id = $3 RETURNING id, name, base_price, custom_price, price_visible`,
      [custom_price !== undefined ? custom_price : null, price_visible, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /products/bulk-markup - Apply markup to all products without custom prices
router.put('/products/bulk-markup', async (req, res, next) => {
  try {
    const { markupPercent } = req.body;
    if (markupPercent === undefined) return res.status(400).json({ error: 'markupPercent required' });

    // Update settings
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('defaultMarkup', $1, NOW()) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [String(markupPercent)]
    );

    // Fetch S&S pricing and apply markup to products that don't have custom prices
    // For now, just update the setting — pricing is calculated on the fly
    res.json({ success: true, markupPercent });
  } catch (err) {
    next(err);
  }
});

// --- Custom Products ---

// GET /custom-products - List all custom products
router.get('/custom-products', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM custom_products ORDER BY created_at DESC');
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /custom-products - Create custom product
router.post('/custom-products', async (req, res, next) => {
  try {
    const { name, description, category, image_url, price, price_unit, sizes, options } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });
    const result = await pool.query(
      `INSERT INTO custom_products (name, description, category, image_url, price, price_unit, sizes, options)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [name, description || null, category || 'Custom', image_url || null, price || null, price_unit || 'per item', JSON.stringify(sizes || []), JSON.stringify(options || [])]
    );
    res.json(result.rows[0]);
  } catch (err) { next(err); }
});

// PUT /custom-products/:id - Update custom product
router.put('/custom-products/:id', async (req, res, next) => {
  try {
    const { name, description, category, image_url, price, price_unit, sizes, options, is_active } = req.body;
    const result = await pool.query(
      `UPDATE custom_products SET
        name = COALESCE($1, name), description = COALESCE($2, description), category = COALESCE($3, category),
        image_url = COALESCE($4, image_url), price = COALESCE($5, price), price_unit = COALESCE($6, price_unit),
        sizes = COALESCE($7, sizes), options = COALESCE($8, options), is_active = COALESCE($9, is_active), updated_at = NOW()
       WHERE id = $10 RETURNING *`,
      [name, description, category, image_url, price, price_unit, sizes ? JSON.stringify(sizes) : null, options ? JSON.stringify(options) : null, is_active, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (err) { next(err); }
});

// DELETE /custom-products/:id - Delete custom product
router.delete('/custom-products/:id', async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM custom_products WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// GET /settings - Get all settings as key-value object
router.get('/settings', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT key, value FROM settings ORDER BY key');
    const settings = {};
    for (const row of rows) settings[row.key] = row.value;
    res.json(settings);
  } catch (err) {
    next(err);
  }
});

// PUT /settings - Upsert settings
router.put('/settings', async (req, res, next) => {
  try {
    const entries = Object.entries(req.body);
    for (const [key, value] of entries) {
      await pool.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
        [key, String(value)]
      );
    }
    res.json({ success: true, updated: entries.length });
  } catch (err) {
    next(err);
  }
});

// ── Admin Design Library ─────────────────────────────────────────────────────

router.get('/designs-library', async (req, res, next) => {
  try {
    const { category, search } = req.query;
    const conditions = [];
    const params = [];
    if (category && category !== 'all') {
      params.push(category);
      conditions.push('category = $' + params.length);
    }
    if (search) {
      params.push('%' + search + '%');
      conditions.push('(name ILIKE $' + params.length + ' OR description ILIKE $' + params.length + ')');
    }
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    const { rows } = await pool.query('SELECT * FROM admin_designs' + where + ' ORDER BY created_at DESC', params);
    res.json(rows);
  } catch (err) { next(err); }
});

router.post('/designs-library', async (req, res, next) => {
  try {
    const { name, description, image_url, thumbnail_url, tags, width, height, file_size, category } = req.body;
    if (!name || !image_url) return res.status(400).json({ error: 'name and image_url required' });
    const { rows } = await pool.query(
      'INSERT INTO admin_designs (name, description, image_url, thumbnail_url, tags, width, height, file_size, category, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
      [name, description || null, image_url, thumbnail_url || image_url, tags || [], width || null, height || null, file_size || null, category || 'general', req.user?.id || null]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.put('/designs-library/:id', async (req, res, next) => {
  try {
    const { name, description, tags, category } = req.body;
    const { rows } = await pool.query(
      'UPDATE admin_designs SET name=COALESCE($1,name), description=COALESCE($2,description), tags=COALESCE($3,tags), category=COALESCE($4,category), updated_at=NOW() WHERE id=$5 RETURNING *',
      [name, description, tags, category, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete('/designs-library/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query('DELETE FROM admin_designs WHERE id=$1 RETURNING id', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// ── Customer private asset library ───────────────────────────────────────────
// Admin-managed graphics scoped to a single customer. GET /customers/:id/assets
// and POST/DELETE are admin-only (this router already has that middleware).

function getCustomerAssetS3() {
  return new S3Client({
    endpoint: `https://${process.env.SPACES_REGION || 'atl1'}.digitaloceanspaces.com`,
    region: process.env.SPACES_REGION || 'atl1',
    credentials: {
      accessKeyId: process.env.SPACES_KEY,
      secretAccessKey: process.env.SPACES_SECRET,
    },
  });
}

// GET /customers/:id/assets - list assets for this customer
router.get('/customers/:id/assets', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM customer_assets WHERE user_id = $1 ORDER BY created_at DESC',
      [req.params.id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /customers/:id/assets - upload a graphic for this customer
// Body: { name, imageBase64, filename?, file_type?, notes? }
router.post('/customers/:id/assets', express.json({ limit: '25mb' }), async (req, res, next) => {
  try {
    const { name, imageBase64, image_url, filename, file_type, notes } = req.body;
    if (!name || (!imageBase64 && !image_url)) {
      return res.status(400).json({ error: 'name and imageBase64 (or image_url) are required' });
    }

    // Make sure customer exists
    const u = await pool.query("SELECT id FROM users WHERE id = $1 AND role = 'customer'", [req.params.id]);
    if (u.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });

    // Source bytes: inline base64, or a file already on OUR Spaces (mail
    // attachments land there) — the host restriction is the SSRF guard.
    let buf, contentType;
    if (imageBase64) {
      const base64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
      buf = Buffer.from(base64, 'base64');
      const detected = /^data:([^;]+);/.exec(imageBase64);
      contentType = (detected && detected[1]) || file_type || 'image/png';
    } else {
      let parsed;
      try { parsed = new URL(String(image_url)); } catch { return res.status(400).json({ error: 'Invalid image_url' }); }
      const okHost = /(^|\.)((cdn\.)?digitaloceanspaces\.com)$/.test(parsed.hostname) && parsed.hostname.startsWith(`${process.env.SPACES_BUCKET || 'tshirtbrothers'}.`);
      if (parsed.protocol !== 'https:' || !okHost) {
        return res.status(400).json({ error: 'image_url must point at our Spaces bucket' });
      }
      const fetched = await fetch(parsed.href);
      if (!fetched.ok) return res.status(400).json({ error: `Could not fetch source file (HTTP ${fetched.status})` });
      buf = Buffer.from(await fetched.arrayBuffer());
      if (buf.length > 25 * 1024 * 1024) return res.status(400).json({ error: 'Source file is over 25 MB' });
      contentType = fetched.headers.get('content-type') || file_type || 'image/png';
    }
    const safeName = (filename || 'asset').replace(/[^a-zA-Z0-9.\-]/g, '-');
    const rand = crypto.randomBytes(4).toString('hex');
    const key = `customer-assets/${req.params.id}/${Date.now()}-${rand}-${safeName}`;

    const s3 = getCustomerAssetS3();
    const bucket = process.env.SPACES_BUCKET || 'tshirtbrothers';
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buf,
      ContentType: contentType,
      ACL: 'public-read',
    }));
    const region = process.env.SPACES_REGION || 'atl1';
    const url = `https://${bucket}.${region}.cdn.digitaloceanspaces.com/${key}`;

    const { rows } = await pool.query(
      `INSERT INTO customer_assets (user_id, name, image_url, file_type, size_bytes, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [req.params.id, name, url, contentType, buf.length, notes || null, req.user?.id || null],
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// DELETE /customer-assets/:assetId - delete a single asset
router.delete('/customer-assets/:assetId', async (req, res, next) => {
  try {
    const r = await pool.query(
      'DELETE FROM customer_assets WHERE id = $1 RETURNING id',
      [req.params.assetId],
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'Asset not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// POST /customer-assets/:assetId/move-to-library
//   Promote a customer's private asset into the shared admin library. The
//   row is moved (deleted from customer_assets, inserted into admin_designs).
router.post('/customer-assets/:assetId/move-to-library', async (req, res, next) => {
  try {
    const { category = 'general', tags = [], description = null } = req.body || {};
    const existing = await pool.query('SELECT * FROM customer_assets WHERE id = $1', [req.params.assetId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Asset not found' });
    const a = existing.rows[0];
    const inserted = await pool.query(
      `INSERT INTO admin_designs (name, description, image_url, thumbnail_url, category, tags, width, height, file_size, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [a.name, description, a.image_url, a.image_url, category, Array.isArray(tags) ? tags : [], a.width, a.height, a.size_bytes, req.user?.id || null],
    );
    await pool.query('DELETE FROM customer_assets WHERE id = $1', [a.id]);
    res.json({ moved: true, design: inserted.rows[0] });
  } catch (err) { next(err); }
});

// POST /designs-library/:id/move-to-customer
//   Move an admin-library design into a specific customer's private library.
//   Body: { customer_id }
router.post('/designs-library/:id/move-to-customer', async (req, res, next) => {
  try {
    const { customer_id } = req.body || {};
    if (!customer_id) return res.status(400).json({ error: 'customer_id is required' });
    const u = await pool.query("SELECT id FROM users WHERE id = $1 AND role = 'customer'", [customer_id]);
    if (u.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    const existing = await pool.query('SELECT * FROM admin_designs WHERE id = $1', [req.params.id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Design not found' });
    const d = existing.rows[0];
    const inserted = await pool.query(
      `INSERT INTO customer_assets (user_id, name, image_url, file_type, width, height, size_bytes, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [customer_id, d.name, d.image_url, null, d.width, d.height, d.file_size, d.description, req.user?.id || null],
    );
    await pool.query('DELETE FROM admin_designs WHERE id = $1', [d.id]);
    res.json({ moved: true, asset: inserted.rows[0] });
  } catch (err) { next(err); }
});

// ── GET /dashboard-ops — everything the operations dashboard needs in one
// round trip (2026-09-09 command-center redesign). All aggregate queries;
// the only row-level fetch is the bounded open-jobs list for the schedule.
router.get('/dashboard-ops', async (req, res, next) => {
  try {
    const [moneyR, quoteAggR, invoiceAggR, custR, paidAggR, jobsR, gangR, depositInvoicesR, storeOrdersR, methodsR, blanksR, overdueR, digitizedR] = await Promise.all([
      // Money movement by period: invoice payment entries + gang sheet paid.
      pool.query(`
        WITH pays AS (
          SELECT (p->>'date')::timestamptz AS at, (p->>'amount')::numeric AS amt
            FROM invoices, jsonb_array_elements(COALESCE(payments, '[]'::jsonb)) p
           WHERE p->>'date' IS NOT NULL
          UNION ALL
          SELECT paid_at, (price_cents + COALESCE(shipping_cents, 0)) / 100.0
            FROM gang_sheet_orders WHERE paid_at IS NOT NULL
        )
        SELECT
          COALESCE(SUM(amt) FILTER (WHERE at::date = CURRENT_DATE), 0)::numeric(12,2) AS today,
          COALESCE(SUM(amt) FILTER (WHERE at::date = CURRENT_DATE - 1), 0)::numeric(12,2) AS yesterday,
          COALESCE(SUM(amt) FILTER (WHERE at >= date_trunc('week', now())), 0)::numeric(12,2) AS this_week,
          COALESCE(SUM(amt) FILTER (WHERE at >= date_trunc('month', now())), 0)::numeric(12,2) AS this_month,
          COALESCE(SUM(amt) FILTER (WHERE at >= date_trunc('month', now()) - interval '1 month'
                                      AND at <  date_trunc('month', now())), 0)::numeric(12,2) AS last_month
        FROM pays`),
      // Every live-state metric excludes archived quotes — the archive is
      // exactly where expired/dead quotes go to leave these numbers, and
      // before this filter the dashboard kept counting them (7 phantom
      // pending, $27k "awaiting response"). Intake counts (new_today /
      // new_yesterday) stay unfiltered: a quote received then archived was
      // still received. Archived non-won quotes count as lost so the
      // conversion rate has a real denominator.
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'pending')::int AS pending,
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'pending' AND created_at < now() - interval '24 hours')::int AS pending_over_24h,
          COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE)::int AS new_today,
          COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE - 1)::int AS new_yesterday,
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'quoted')::int AS quoted,
          COALESCE(SUM(estimated_price) FILTER (WHERE archived_at IS NULL AND status = 'quoted'), 0)::numeric(12,2) AS quoted_value,
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'quoted' AND created_at < now() - interval '3 days')::int AS quotes_need_follow_up,
          -- 14 days could never match: archiveNonResponsiveQuotes sweeps
          -- 'quoted' at QUOTE_EXPIRY_DAYS = 7, so this tile also read 0
          -- forever. Count the ones actually archived unanswered instead,
          -- which is the number worth looking at.
          COUNT(*) FILTER (WHERE archived_at IS NOT NULL AND archive_reason = 'non-responsive'
            AND archived_at > now() - interval '90 days')::int AS abandoned_quotes,
          COUNT(*) FILTER (WHERE status IN ('accepted', 'completed'))::int AS won,
          COUNT(*) FILTER (WHERE status IN ('accepted', 'completed', 'rejected')
            OR (archived_at IS NOT NULL AND status NOT IN ('accepted', 'completed')))::int AS decided,
          COALESCE(SUM(estimated_price) FILTER (WHERE archived_at IS NULL AND status = 'accepted' AND deposit_amount IS NULL), 0)::numeric(12,2) AS approved_unpaid,
          -- Only jobs with no bill yet: once an invoice exists it is the
          -- record (lib/orderMoney.js), and the invoices query below already
          -- counts its balance. Summing both showed "Unpaid $666" for orders
          -- whose invoice was paid in full.
          COALESCE(SUM(GREATEST(estimated_price - COALESCE(deposit_amount, 0), 0))
            FILTER (WHERE archived_at IS NULL AND status = 'accepted' AND balance_paid_at IS NULL AND deposit_amount IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.quote_id = quotes.id AND i.archived_at IS NULL
                                AND i.status NOT IN ('draft', 'cancelled'))), 0)::numeric(12,2) AS balances_outstanding,
          -- status must be 'awaiting_approval', not 'accepted': mockups.js
          -- sets BOTH in the same UPDATE that stamps mockup_sent_at, so the
          -- old filter was mutually exclusive and this tile read 0 forever
          -- while real proofs sat unanswered.
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'awaiting_approval'
            AND mockup_sent_at IS NOT NULL
            AND mockup_approved_at IS NULL AND mockup_rejected_at IS NULL AND in_production_at IS NULL)::int AS awaiting_approval,
          -- The subset that has been waiting long enough to chase.
          COUNT(*) FILTER (WHERE archived_at IS NULL AND status = 'awaiting_approval'
            AND mockup_sent_at < now() - interval '48 hours'
            AND mockup_approved_at IS NULL AND mockup_rejected_at IS NULL AND in_production_at IS NULL)::int AS proofs_stale_48h
        FROM quotes`),
      pool.query(`
        SELECT
          COALESCE(SUM(amount_due) FILTER (WHERE status IN ('sent', 'partial', 'overdue')), 0)::numeric(12,2) AS unpaid_balance,
          COUNT(*) FILTER (WHERE status IN ('sent', 'partial', 'overdue'))::int AS awaiting_payment
        FROM invoices`),
      pool.query(`
        SELECT COUNT(*)::int AS new_this_month
          FROM users WHERE role = 'customer' AND created_at >= date_trunc('month', now())`),
      pool.query(`
        WITH paid AS (
          SELECT lower(customer_email) AS e, created_at AS at
            FROM invoices WHERE amount_paid > 0 AND customer_email IS NOT NULL AND customer_email <> ''
          UNION ALL
          SELECT lower(customer_email), paid_at
            FROM gang_sheet_orders WHERE paid_at IS NOT NULL AND customer_email IS NOT NULL AND customer_email <> ''
        ), agg AS (
          SELECT e, COUNT(*) AS n, MAX(at) AS last_at FROM paid GROUP BY e
        )
        SELECT
          COUNT(*) FILTER (WHERE n >= 2)::int AS repeat_customers,
          COUNT(*) FILTER (WHERE last_at < now() - interval '90 days')::int AS inactive_90,
          COUNT(*) FILTER (WHERE last_at < now() - interval '180 days')::int AS inactive_180,
          COUNT(*) FILTER (WHERE n = 1 AND last_at < now() - interval '60 days')::int AS not_reordered,
          COUNT(*) FILTER (WHERE last_at >= now() - interval '13 months' AND last_at < now() - interval '11 months')::int AS annual_window
        FROM agg`),
      // Open quote jobs — bounded; the schedule + pipeline slice this.
      // Every post-deposit working status counts: this predicate predates the
      // wired status ladder, and 'accepted'-only made jobs vanish from the
      // pipeline the moment they advanced.
      //
      // 'paid' belongs here too and was missing: 17 live quotes sit at that
      // status, money collected and work outstanding, and none of them
      // appeared in Open Orders. 'completed' and 'rejected' stay out — those
      // are finished, not open.
      //
      // Open status is necessary but not sufficient: a quote is not an order
      // until money lands. Admins advance quotes by hand, and an invoice is
      // just a hand-written quote, so both can reach an open status with
      // nothing collected. accepted_at / balance_paid_at are the only
      // payment evidence — matching the invoice lane's amount_paid > 0 gate
      // below, which has always enforced this.
      pool.query(`
        SELECT id, customer_name, customer_email, product_name, quantity, status,
               date_needed, estimated_price, created_at, order_stages, production_steps,
               mockup_image_url, mockup_sent_at, mockup_approved_at, mockup_rejected_at,
               in_production_at, ready_at, deposit_amount, balance_paid_at,
               inputs_json->'items'->0->'inputs'->>'methodName' AS method
          FROM quotes
         WHERE archived_at IS NULL
           AND status IN ('accepted', 'awaiting_approval', 'approved', 'paid', 'in_production', 'ready')
           AND (accepted_at IS NOT NULL OR balance_paid_at IS NOT NULL)
         ORDER BY date_needed ASC NULLS LAST, accepted_at ASC
         LIMIT 100`),
      pool.query(`
        SELECT id, customer_name, length_ft, tier, status, paid_at
          FROM gang_sheet_orders
         WHERE status IN ('paid', 'in_production', 'ready')
         ORDER BY paid_at ASC LIMIT 50`),
      // Invoices whose deposit has landed are open orders: money is in and
      // the work is outstanding. Most are already on the board through their
      // quote, so anything whose quote is in the open set above is left to
      // that row rather than listed twice — what this picks up is the cases
      // the quote list structurally cannot show: an invoice with no quote at
      // all (mail-to-invoice makes those), one whose quote was archived, and
      // one whose quote sits in a status outside the open set.
      // A finished quote means the work is done and only money may be
      // outstanding, which the overdue-invoices card already covers.
      pool.query(`
        SELECT i.id, i.invoice_number, i.customer_name, i.customer_email, i.quote_id,
               i.total, i.amount_paid, i.amount_due, i.status, i.due_date, i.created_at,
               q.status AS quote_status,
               (SELECT COALESCE(SUM((it->>'quantity')::int), 0)
                  FROM jsonb_array_elements(COALESCE(i.items, '[]'::jsonb)) it) AS qty,
               (SELECT it->>'description'
                  FROM jsonb_array_elements(COALESCE(i.items, '[]'::jsonb)) it LIMIT 1) AS job
          FROM invoices i
          LEFT JOIN quotes q ON q.id = i.quote_id
         WHERE i.amount_paid > 0
           AND i.status NOT IN ('draft', 'void', 'cancelled')
           AND (q.status IS NULL OR q.status NOT IN ('completed', 'rejected'))
           AND (
             i.quote_id IS NULL
             OR q.id IS NULL
             OR q.archived_at IS NOT NULL
             OR q.status NOT IN ('accepted', 'awaiting_approval', 'approved', 'paid', 'in_production', 'ready')
           )
         ORDER BY i.due_date ASC NULLS LAST, i.created_at ASC
         LIMIT 50`),
      // Storefront sales. Captured into store_orders by the Stripe webhook
      // and, until 2026-10-02, shown nowhere in the shop's working views —
      // paid shirts with no production trail.
      pool.query(`
        SELECT o.id, s.name AS store_name, o.buyer_email, o.status,
               o.fulfillment_type, o.created_at, o.gross_total_cents,
               COALESCE((SELECT SUM((l->>'qty')::int)
                           FROM jsonb_array_elements(COALESCE(o.split_snapshot_json->'lines','[]'::jsonb)) l), 0) AS qty,
               (SELECT string_agg(sp.title, ' + ')
                  FROM jsonb_array_elements(COALESCE(o.split_snapshot_json->'lines','[]'::jsonb)) l
                  JOIN store_products sp ON sp.id = (l->>'store_product_id')::int) AS job
          FROM store_orders o
          JOIN stores s ON s.id = o.store_id
         WHERE o.status IN ('paid', 'printing')
         ORDER BY o.created_at ASC LIMIT 50`),
      pool.query(`
        SELECT COALESCE(inputs_json->'items'->0->'inputs'->>'methodName', 'Other') AS method, COUNT(*)::int AS n
          FROM quotes WHERE archived_at IS NULL
           AND status IN ('accepted', 'awaiting_approval', 'approved', 'in_production', 'ready')
         GROUP BY 1`),
      // Active blanks POs — incoming shipments and will-call pickups.
      pool.query(`
        SELECT po.id, po.po_number, po.status, po.shipping_method, po.total,
               po.expected_delivery, po.created_at, po.quote_id,
               COALESCE(q.customer_name, i.customer_name) AS for_customer
          FROM purchase_orders po
          LEFT JOIN quotes q ON q.id = po.quote_id
          LEFT JOIN invoices i ON i.id = po.invoice_id
         WHERE po.is_test = FALSE AND po.status IN ('submitted', 'in_progress', 'shipped')
         ORDER BY po.expected_delivery ASC NULLS LAST, po.created_at DESC
         LIMIT 12`),
      // Invoices past their due date with money still owed.
      pool.query(`
        SELECT id, invoice_number, customer_name, customer_email, amount_due, due_date
          FROM invoices
         WHERE amount_due > 0 AND status <> 'paid'
           AND due_date IS NOT NULL AND due_date < CURRENT_DATE
         ORDER BY due_date ASC
         LIMIT 10`),
      // Which quotes already have a stitch file. An embroidery job cannot be
      // pressed — or even scheduled — until the art is digitized, and that
      // fact lives nowhere on the quote row, so the work board has to join
      // it in or it would tell the shop to order blanks for a job it can't
      // sew yet.
      pool.query(`
        SELECT quote_id, bool_or(dst_file_url IS NOT NULL AND dst_file_url <> '') AS digitized
          FROM embroidery_jobs WHERE quote_id IS NOT NULL GROUP BY quote_id`),
    ]);

    const money = moneyR.rows[0];
    const qa = quoteAggR.rows[0];
    const inv = invoiceAggR.rows[0];
    const jobs = jobsR.rows;
    const gang = gangR.rows;
    const storeOrders = storeOrdersR.rows;
    const depositInvoices = depositInvoicesR.rows;

    // Quote sub-state → pipeline stage. Finishing = the shop-floor 'pressed'
    // checkpoint is ticked but the job hasn't been marked ready yet.
    // 'pressed' is read from BOTH stage systems — order_stages (Order
    // Detail circles) and production_steps (the quotes-list Production
    // checklist, 2026-09-28) — which the toggle endpoints keep in sync.
    const stageOf = (j) => {
      if (j.ready_at) return 'pickup';
      const pressed = (j.order_stages && j.order_stages.pressed)
        || (j.production_steps && j.production_steps.pressed);
      if (j.in_production_at) {
        return pressed ? 'finishing' : 'printing';
      }
      if (j.mockup_sent_at && !j.mockup_approved_at && !j.mockup_rejected_at) return 'awaiting_approval';
      if (j.mockup_approved_at) return 'ready_to_produce';
      return 'artwork';
    };
    // ── Next action per job — the work board (Doc, 2026-11-17).
    //
    // The pipeline above answers "where is this job"; this answers "what do I
    // pick up and do right now", which is a different question: a job sitting
    // in 'ready_to_produce' might be waiting on blanks that were never
    // ordered, on a gang sheet that hasn't been sent, or on nothing at all
    // but a press. One key per job, first unmet step in the order the shop
    // actually works it, so every open job lands in exactly one lane.
    const digitized = new Set(
      digitizedR.rows.filter((r) => r.digitized).map((r) => r.quote_id),
    );
    const actionOf = (j) => {
      if (j.ready_at || j.status === 'ready') return 'handoff';
      const ps = j.production_steps || {};
      const os = j.order_stages || {};
      // methodName is free text off the quote wizard ('Embroidery', '3D
      // Puff Embroidery'), so match loosely rather than on equality.
      const isEmb = /embroid/i.test(j.method || '');
      if (isEmb && !digitized.has(j.id)) return 'digitize';
      // The proof is settled once the customer approved it OR the job went on
      // the press anyway — the shop regularly skips the formal send, and
      // without this every in-production job would be parked under "make a
      // mockup" for a mockup it is already printing (18 of 21 live jobs,
      // which is what made the first cut of this board useless).
      const proofSettled = j.mockup_approved_at || j.in_production_at || j.status === 'in_production';
      if (!proofSettled) {
        // A rejected proof goes back to the art table, same as never having one.
        if (j.mockup_rejected_at || !j.mockup_image_url) return 'mockup';
        if (!j.mockup_sent_at) return 'send_proof';
        return 'awaiting_approval';
      }
      if (!ps.blanks_ordered) return 'order_blanks';
      // Embroidery sews straight off the DST — there is no gang sheet to buy.
      if (!isEmb && !ps.print_ordered) return 'order_prints';
      if (!ps.blanks_received || (!isEmb && !ps.prints_received)) return 'waiting_goods';
      if (!(ps.pressed || os.pressed)) return 'press';
      return 'ready';
    };

    const pipeline = { quotes: qa.pending, artwork: 0, awaiting_approval: 0, ready_to_produce: 0, printing: 0, finishing: 0, pickup: 0 };
    for (const j of jobs) pipeline[stageOf(j)] += 1;
    for (const g of gang) {
      if (g.status === 'paid') pipeline.ready_to_produce += 1;
      else if (g.status === 'in_production') pipeline.printing += 1;
      else if (g.status === 'ready') pipeline.pickup += 1;
    }
    // A deposit-paid invoice is bought-and-unmade work, same as a paid
    // storefront sale, so it counts in the same tile the schedule row uses.
    for (const _inv of depositInvoices) pipeline.ready_to_produce += 1;
    // Store orders ride the same three stages — a storefront sale arrives
    // already paid and already designed, so it starts at ready_to_produce.
    for (const o of storeOrders) {
      if (o.status === 'paid') pipeline.ready_to_produce += 1;
      else if (o.status === 'printing') pipeline.printing += 1;
    }

    const methods = { DTF: 0, Embroidery: 0, HTV: 0, 'Screen Print': 0, Other: 0 };
    for (const r of methodsR.rows) {
      const key = methods[r.method] !== undefined ? r.method : 'Other';
      methods[key] += r.n;
    }
    methods.DTF += gang.length;
    methods.DTF += storeOrders.length;   // storefront shirts print DTF

    // Due / at-risk from date_needed (quotes) + tier deadline (gang sheets).
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const in7 = new Date(today); in7.setDate(in7.getDate() + 7);
    const TIER_DAYS = { standard: 2, rush: 1, hot_rush: 0 };
    // A storefront order has no customer-entered deadline, so its clock is
    // the standard print turnaround from the day it was paid.
    const STORE_ORDER_TURNAROUND_DAYS = 10;
    const dueDateOf = (row) => {
      if (row.date_needed) { const d = new Date(row.date_needed); return isNaN(d) ? null : d; }
      if (row.tier && row.paid_at) {
        const d = new Date(row.paid_at); d.setDate(d.getDate() + (TIER_DAYS[row.tier] ?? 2)); return d;
      }
      if (row.store_name && row.created_at) {
        const d = new Date(row.created_at);
        d.setDate(d.getDate() + STORE_ORDER_TURNAROUND_DAYS);
        return d;
      }
      // Invoices carry their own due date; without this every deposit-paid
      // invoice would show an em dash where the date belongs.
      if (row.invoice_number !== undefined && row.due_date) {
        const d = new Date(row.due_date);
        return isNaN(d) ? null : d;
      }
      return null;
    };
    let dueToday = 0, dueWeek = 0, atRisk = 0;
    const schedule = [];
    for (const row of [...jobs, ...gang, ...depositInvoices, ...storeOrders]) {
      const done = row.ready_at || row.status === 'ready';
      const due = dueDateOf(row);
      const isGang = row.tier !== undefined;
      const isStore = row.store_name !== undefined;
      // invoice_number is the only field unique to this source; quotes and
      // gang sheets never carry one.
      const isInvoice = row.invoice_number !== undefined;
      if (due) {
        if (!done && due < today) atRisk += 1;
        if (due >= today && due < new Date(today.getTime() + 86400000)) dueToday += 1;
        if (due >= today && due <= in7) dueWeek += 1;
      }
      const storeStage = (st) => (st === 'paid' ? 'ready_to_produce' : st === 'printing' ? 'printing' : 'pickup');
      schedule.push({
        kind: isStore ? 'storeorder' : isGang ? 'gangsheet' : isInvoice ? 'invoice' : 'quote',
        id: row.id,
        invoice_number: isInvoice ? row.invoice_number : undefined,
        customer: isStore ? (row.buyer_email || '(store buyer)') : (row.customer_name || '(no name)'),
        email: isStore ? row.buyer_email : (row.customer_email || null),
        store: isStore ? row.store_name : undefined,
        job: isStore
          ? (row.job || `${row.store_name} order`)
          : isGang ? `DTF Gang Sheet ${row.length_ft} ft`
          : isInvoice ? (row.job || `Invoice ${row.invoice_number || row.id}`)
          : (row.product_name || 'Custom order'),
        qty: isStore ? (Number(row.qty) || 0) : isGang ? 1 : isInvoice ? (Number(row.qty) || 0) : (row.quantity || 0),
        price: isStore ? (Number(row.gross_total_cents) || 0) / 100
          : isGang ? null
          : isInvoice ? (Number(row.total) || null)
          : (Number(row.estimated_price) || null),
        days_open: row.created_at ? Math.floor((Date.now() - new Date(row.created_at).getTime()) / 86400000) : null,
        method: isStore ? 'DTF' : isGang ? 'DTF' : isInvoice ? 'Invoice' : (row.method || 'Other'),
        stage: isStore
          ? storeStage(row.status)
          : isGang
          ? (row.status === 'paid' ? 'ready_to_produce' : row.status === 'in_production' ? 'printing' : 'pickup')
          // Money is in and the garments are not made, which is exactly what
          // ready_to_produce means. Deliberately NOT a new 'deposit_paid'
          // stage: the pipeline tiles index a fixed set of stage keys, so an
          // extra one would be counted nowhere and silently vanish.
          : isInvoice
          ? 'ready_to_produce'
          : stageOf(row),
        due: due ? due.toISOString().slice(0, 10) : null,
        overdue: !!(due && !done && due < today),
        // What to do next. Only quotes carry a production checklist; a gang
        // sheet, a storefront sale and a deposit-paid invoice are all
        // bought-and-unmade work with no steps of their own, so they sit in
        // the press lane (or the hand-off lane once they're made) and their
        // row offers 'open' rather than a tick.
        action: isStore
          ? (row.status === 'paid' || row.status === 'printing' ? 'press' : 'handoff')
          : isGang
          ? (row.status === 'ready' ? 'handoff' : 'press')
          : isInvoice
          ? 'press'
          : actionOf(row),
        // Drives the row's tick buttons — the work board needs to know which
        // half of 'waiting on goods' is still outstanding.
        steps: isStore || isGang || isInvoice ? null : {
          blanks_ordered: !!(row.production_steps || {}).blanks_ordered,
          blanks_received: !!(row.production_steps || {}).blanks_received,
          print_ordered: !!(row.production_steps || {}).print_ordered,
          prints_received: !!(row.production_steps || {}).prints_received,
          pressed: !!((row.production_steps || {}).pressed || (row.order_stages || {}).pressed),
          in_production: !!row.in_production_at,
        },
      });
    }
    schedule.sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (!a.due) return 1;
      if (!b.due) return -1;
      return a.due.localeCompare(b.due);
    });

    res.json({
      revenue: {
        today: Number(money.today), yesterday: Number(money.yesterday),
        this_week: Number(money.this_week), this_month: Number(money.this_month), last_month: Number(money.last_month),
      },
      kpis: {
        orders_due_today: dueToday,
        orders_due_week: dueWeek,
        new_quotes_today: qa.new_today,
        new_quotes_yesterday: qa.new_yesterday,
        unpaid_balance: Number(inv.unpaid_balance) + Number(qa.balances_outstanding),
        jobs_at_risk: atRisk,
      },
      pipeline,
      methods,
      // The whole open list — the dashboard card scrolls, so the previous
      // 12-row cut-off just hid orders. The source queries are bounded above.
      schedule,
      blanks: blanksR.rows.map((b) => ({
        id: b.id,
        po_number: b.po_number,
        status: b.status,
        will_call: b.shipping_method === '6',
        total: Number(b.total) || null,
        expected: b.expected_delivery,
        for_customer: b.for_customer || null,
        quote_id: b.quote_id,
      })),
      overdue_invoices: overdueR.rows.map((r) => ({
        id: r.id,
        invoice_number: r.invoice_number,
        customer_name: r.customer_name,
        customer_email: r.customer_email,
        amount_due: Number(r.amount_due) || 0,
        due_date: r.due_date,
      })),
      attention: {
        proofs_waiting: qa.awaiting_approval,
        proofs_stale_48h: qa.proofs_stale_48h,
        quotes_unanswered_24h: qa.pending_over_24h,
        orders_overdue: atRisk,
        awaiting_payment: inv.awaiting_payment,
        ready_for_pickup: pipeline.pickup,
      },
      sales: {
        conversion_pct: qa.decided > 0 ? Math.round((qa.won / qa.decided) * 1000) / 10 : null,
        quotes_awaiting_response: Number(qa.quoted_value),
        approved_but_unpaid: Number(qa.approved_unpaid),
      },
      customers: {
        new_this_month: custR.rows[0].new_this_month,
        repeat_customers: paidAggR.rows[0].repeat_customers,
        inactive_90: paidAggR.rows[0].inactive_90,
        abandoned_quotes: qa.abandoned_quotes,
        not_reordered: paidAggR.rows[0].not_reordered,
        follow_up_quotes: qa.quotes_need_follow_up,
        annual_window: paidAggR.rows[0].annual_window,
        inactive_180: paidAggR.rows[0].inactive_180,
      },
      inventory: { tracked: false },
    });
  } catch (err) { next(err); }
});

export default router;
