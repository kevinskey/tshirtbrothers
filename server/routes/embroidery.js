import { attachCheckout, retireCheckout } from '../lib/embroideryCheckout.js';
import express, { Router } from 'express';
import crypto from 'crypto';
import Stripe from 'stripe';
import pool from '../db.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { priceShopEmbroidery, embroiderySpeeds } from '../lib/shopEmbroidery.js';
import { loadPricing } from '../services/shopPricing.js';
import { parseEmbroideryWorksheet, reconcileStitchCount } from '../lib/embroideryWorksheet.js';
import { getShopClosure } from '../lib/shopStatus.js';

const router = Router();

// ── S3 client (DO Spaces) ────────────────────────────────────────────────────

function getS3() {
  const key = process.env.SPACES_KEY;
  const secret = process.env.SPACES_SECRET;
  if (!key || !secret) throw new Error('DO Spaces credentials not configured');
  const region = process.env.SPACES_REGION || 'atl1';
  return new S3Client({
    endpoint: `https://${region}.digitaloceanspaces.com`,
    region,
    credentials: { accessKeyId: key, secretAccessKey: secret },
  });
}

async function uploadToSpaces(buffer, keyPath, contentType) {
  const s3 = getS3();
  const bucket = process.env.SPACES_BUCKET || 'tshirtbrothers';
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: keyPath,
    Body: buffer,
    ContentType: contentType,
    ACL: 'public-read',
  }));
  const region = process.env.SPACES_REGION || 'atl1';
  return `https://${bucket}.${region}.cdn.digitaloceanspaces.com/${keyPath}`;
}

// ── Routes ───────────────────────────────────────────────────────────────────

// GET /embroidery-jobs - list all jobs (admin)
router.get('/embroidery-jobs', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { status, search } = req.query;
    const clauses = [];
    const params = [];
    if (status && status !== 'all') {
      params.push(status);
      clauses.push(`j.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      clauses.push(`(j.name ILIKE $${params.length} OR j.notes ILIKE $${params.length})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT j.*, u.name AS customer_name, u.email AS customer_email
       FROM embroidery_jobs j
       LEFT JOIN users u ON u.id = j.customer_id
       ${where}
       ORDER BY j.created_at DESC
       LIMIT 500`,
      params
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// GET /embroidery-jobs/:id - single job
router.get('/embroidery-jobs/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT j.*, u.name AS customer_name, u.email AS customer_email
       FROM embroidery_jobs j
       LEFT JOIN users u ON u.id = j.customer_id
       WHERE j.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// POST /embroidery-jobs - create a new job (upload source image)
// Body: { name, notes?, imageBase64, filename?, quote_id?, customer_id?, colors? }
router.post('/embroidery-jobs', authenticate, adminOnly, express.json({ limit: '25mb' }), async (req, res, next) => {
  try {
    const { name, notes, imageBase64, filename, quote_id, customer_id, colors } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 is required' });

    // Strip data URL prefix if present
    const base64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const buf = Buffer.from(base64, 'base64');
    const safeName = (filename || 'artwork.png').replace(/[^a-zA-Z0-9.\-]/g, '-');
    const rand = crypto.randomBytes(4).toString('hex');
    const key = `embroidery/${Date.now()}-${rand}-${safeName}`;
    const url = await uploadToSpaces(buf, key, 'image/png');

    const { rows } = await pool.query(
      `INSERT INTO embroidery_jobs (name, notes, source_image_url, quote_id, customer_id, colors)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [name, notes || null, url, quote_id || null, customer_id || null, colors || null]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// PATCH /embroidery-jobs/:id - update fields (status, notes, digitizer, cost)
router.patch('/embroidery-jobs/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { name, notes, status, digitizer, cost, colors, quote_id, customer_id } = req.body;
    const { rows } = await pool.query(
      `UPDATE embroidery_jobs SET
         name        = COALESCE($1, name),
         notes       = COALESCE($2, notes),
         status      = COALESCE($3, status),
         digitizer   = COALESCE($4, digitizer),
         cost        = COALESCE($5, cost),
         colors      = COALESCE($6, colors),
         quote_id    = COALESCE($7, quote_id),
         customer_id = COALESCE($8, customer_id),
         updated_at  = NOW()
       WHERE id = $9
       RETURNING *`,
      [name, notes, status, digitizer, cost, colors, quote_id, customer_id, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// POST /embroidery-jobs/:id/dst - attach the digitized DST file
// Body: { dstBase64, filename? }
router.post('/embroidery-jobs/:id/dst', authenticate, adminOnly, express.json({ limit: '15mb' }), async (req, res, next) => {
  try {
    const { dstBase64, filename } = req.body;
    if (!dstBase64) return res.status(400).json({ error: 'dstBase64 is required' });
    const base64 = dstBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(base64, 'base64');
    const safeName = (filename || 'design.dst').replace(/[^a-zA-Z0-9.\-]/g, '-');
    const key = `embroidery/dst/${Date.now()}-${safeName}`;
    const url = await uploadToSpaces(buf, key, 'application/octet-stream');
    const { rows } = await pool.query(
      `UPDATE embroidery_jobs
       SET dst_file_url = $1, status = 'dst_ready', updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [url, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// POST /embroidery-jobs/:id/vectorize - trace the source image and save SVG
router.post('/embroidery-jobs/:id/vectorize', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM embroidery_jobs WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const job = rows[0];
    if (!job.source_image_url) return res.status(400).json({ error: 'Job has no source image' });

    // Delegate to the existing /api/design/vectorize endpoint (internal call).
    // That endpoint returns { svg: string } which we save to Spaces so we can
    // render it without always re-tracing.
    const base = process.env.INTERNAL_BASE_URL || 'http://localhost:' + (process.env.PORT || 3001);
    const authHeader = req.headers.authorization || '';
    const vectorResp = await fetch(`${base}/api/design/vectorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({ imageUrl: job.source_image_url, colors: req.body.colors || 1 }),
    });
    if (!vectorResp.ok) {
      const errText = await vectorResp.text();
      return res.status(500).json({ error: `Vectorize failed: ${errText}` });
    }
    const { svg } = await vectorResp.json();
    if (!svg) return res.status(500).json({ error: 'Vectorize returned empty SVG' });

    const key = `embroidery/svg/${Date.now()}-job-${job.id}.svg`;
    const svgUrl = await uploadToSpaces(Buffer.from(svg, 'utf-8'), key, 'image/svg+xml');
    const updated = await pool.query(
      'UPDATE embroidery_jobs SET vector_svg_url = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [svgUrl, job.id]
    );
    res.json(updated.rows[0]);
  } catch (err) { next(err); }
});

// DELETE /embroidery-jobs/:id
router.delete('/embroidery-jobs/:id', authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM embroidery_jobs WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});


// ── Customer-facing quote requests ──────────────────────────────────────────
//
// The public path (Kevin, 2026-10-03): upload artwork, say the size and
// placement, pick a garment from us or bring your own — and then the gate:
// we cannot quote embroidery until the art is digitized, and digitization is
// a $25 fee. After payment the shop digitizes, learns the stitch count, and
// replies with the quote: stitches x rate + the garment.

const PLACEMENTS = new Set(['left_chest', 'right_chest', 'full_back', 'hat_front', 'sleeve', 'other']);

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY not configured');
  return new Stripe(key);
}

// Tajima .DST headers carry the design's stitch count as "ST:nnnnnnn"
// in the 512-byte text header — parse it so an uploaded stitch file can
// prefill the quote's stitch count without waiting on anyone. Best effort:
// other formats (PES/EMB/EXP/JEF) return null and the admin types it.
function dstStitchCount(buf) {
  try {
    const header = buf.slice(0, 512).toString('latin1');
    const m = header.match(/ST:\s*(\d{1,7})/);
    return m ? parseInt(m[1], 10) : null;
  } catch { return null; }
}

const STITCH_FILE_EXTS = /\.(dst|pes|emb|exp|jef|vp3|xxx|hus)$/i;

// POST /embroidery/requests — public. Two front doors:
//   • artwork that needs digitizing → Stripe Checkout for the $25 fee;
//     nothing is quoted until that payment lands (webhook in payments.js).
//   • an ALREADY-digitized stitch file (stitchFileBase64) → no fee, no
//     Stripe; the request lands ready_to_quote immediately and the admin
//     is emailed. For .dst files the stitch count is parsed from the
//     header and prefilled.
router.post('/embroidery/requests', express.json({ limit: '25mb' }), async (req, res, next) => {
  try {
    const {
      name, email, phone,
      imageBase64, filename,
      desiredSize, placement, placementNote,
      garmentMode, garmentChoice, notes, quantity,
      items: rawItems,
      stitchFileBase64, stitchFileName,
      designs: rawDesigns,
    } = req.body;

    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
    const emailNorm = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailNorm)) return res.status(400).json({ error: 'a valid email is required' });
    const hasStitchFile = !!stitchFileBase64;
    // designs[] = one entry per distinct design (each is its own $25 charge).
    // Legacy single imageBase64 = one design.
    const designInputs = Array.isArray(rawDesigns) && rawDesigns.length > 0
      ? rawDesigns
      : (imageBase64 ? [{ imageBase64, filename }] : []);
    if (designInputs.length > 6) return res.status(400).json({ error: 'six designs max per request — call us for more' });
    if (designInputs.length === 0 && !hasStitchFile) return res.status(400).json({ error: 'artwork or a stitch file is required' });
    if (hasStitchFile && !STITCH_FILE_EXTS.test(String(stitchFileName || ''))) {
      return res.status(400).json({ error: 'stitch file must be .dst, .pes, .emb, .exp, .jef, .vp3, .xxx or .hus' });
    }
    // Same guard as /quotes/upload-design: a URL here decodes to a garbage
    // blob stored as a broken "image".
    if (/^https?:\/\//i.test(String(imageBase64).trim())) {
      return res.status(400).json({ error: 'send the file contents, not a URL' });
    }
    if (garmentMode !== 'tsb' && garmentMode !== 'own') return res.status(400).json({ error: 'garmentMode must be tsb or own' });
    const hasItems = Array.isArray(rawItems) && rawItems.length > 0;
    if (!hasItems) {
      if (!desiredSize || !String(desiredSize).trim()) return res.status(400).json({ error: 'desiredSize is required' });
      if (!PLACEMENTS.has(placement)) return res.status(400).json({ error: 'placement is invalid' });
      if (placement === 'other' && !String(placementNote || '').trim()) {
        return res.status(400).json({ error: 'describe the placement' });
      }
      if (garmentMode === 'tsb' && !String(garmentChoice || '').trim()) {
        return res.status(400).json({ error: 'tell us which garment you want' });
      }
    }
    // Multi-garment: items[] is authoritative when present (one design,
    // several products, each with its own placement/size/qty). The legacy
    // single-value fields are mirrored from the first item so older
    // readers (emails, admin list) keep working.
    let items = null;
    if (Array.isArray(rawItems) && rawItems.length > 0) {
      if (rawItems.length > 10) return res.status(400).json({ error: 'ten different products max per request — call us for more' });
      items = [];
      for (const it of rawItems) {
        const iq = parseInt(it.quantity, 10);
        if (!Number.isInteger(iq) || iq < 1 || iq > 999) {
          return res.status(400).json({ error: 'each item quantity must be between 1 and 999' });
        }
        if (!PLACEMENTS.has(it.placement)) return res.status(400).json({ error: 'item placement is invalid' });
        if (it.placement === 'other' && !String(it.placementNote || '').trim()) {
          return res.status(400).json({ error: 'describe the placement for each "somewhere else" item' });
        }
        if (!String(it.desiredSize || '').trim()) return res.status(400).json({ error: 'each item needs a stitch size' });
        if (garmentMode === 'tsb' && !String(it.productName || '').trim()) {
          return res.status(400).json({ error: 'each item needs a product' });
        }
        // Garment color + per-size counts (both optional — not every catalog
        // product exposes them, and own-garment items have neither).
        let sizes = null;
        if (it.sizes && typeof it.sizes === 'object' && !Array.isArray(it.sizes)) {
          sizes = {};
          let sum = 0;
          for (const [k, v] of Object.entries(it.sizes)) {
            const n = parseInt(v, 10);
            if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: 'size counts must be non-negative integers' });
            if (n > 0) { sizes[String(k).slice(0, 12)] = n; sum += n; }
          }
          if (sum > 0 && sum !== iq) {
            return res.status(400).json({ error: 'size counts must add up to the item quantity' });
          }
          if (sum === 0) sizes = null;
        }
        items.push({
          product_id: it.productId ?? null,
          product_name: String(it.productName || '').trim() || null,
          style_number: String(it.styleNumber || '').trim() || null,
          image_url: String(it.imageUrl || '').trim() || null,
          placement: it.placement,
          placement_note: String(it.placementNote || '').trim() || null,
          desired_size: String(it.desiredSize).trim(),
          color: String(it.color || '').trim() || null,
          sizes,
          quantity: iq,
        });
      }
    }

    const qty = items
      ? items.reduce((s2, it) => s2 + it.quantity, 0)
      : parseInt(quantity, 10);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
      return res.status(400).json({ error: 'total quantity must be between 1 and 999 (call us for more)' });
    }

    const first = items ? items[0] : null;
    const effSize = first ? first.desired_size : String(desiredSize || '').trim();
    const effPlacement = first ? first.placement : placement;
    const effPlacementNote = first ? first.placement_note : (placementNote || null);
    const effGarmentChoice = items && garmentMode === 'tsb'
      ? items.map((it) => `${it.product_name}${it.style_number ? ' (' + it.style_number + ')' : ''}${it.color ? ', ' + it.color : ''} × ${it.quantity}`).join('; ')
      : (garmentChoice || null);

    const rand = crypto.randomBytes(4).toString('hex');
    const artworkUrls = [];
    for (let di = 0; di < designInputs.length; di++) {
      const dIn = designInputs[di];
      if (!dIn?.imageBase64) return res.status(400).json({ error: `design ${di + 1} is missing its image` });
      if (/^https?:\/\//i.test(String(dIn.imageBase64).trim())) {
        return res.status(400).json({ error: 'send the file contents, not a URL' });
      }
      const buf = Buffer.from(String(dIn.imageBase64).replace(/^data:image\/\w+;base64,/, ''), 'base64');
      if (buf.length < 100) return res.status(400).json({ error: `design ${di + 1} looks empty` });
      const safeName = (dIn.filename || `design-${di + 1}.png`).replace(/[^a-zA-Z0-9.\-]/g, '-');
      const key = `embroidery/requests/${Date.now()}-${rand}-${di}-${safeName}`;
      artworkUrls.push(await uploadToSpaces(buf, key, 'image/png'));
    }
    const artworkUrl = artworkUrls[0] ?? null;
    const designCount = hasStitchFile ? Math.max(designInputs.length, 1) : designInputs.length;

    let stitchFileUrl = null;
    let parsedStitches = null;
    let safeStitchName = null;
    if (hasStitchFile) {
      if (/^https?:\/\//i.test(String(stitchFileBase64).trim())) {
        return res.status(400).json({ error: 'send the stitch file contents, not a URL' });
      }
      const sBuf = Buffer.from(String(stitchFileBase64).replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (sBuf.length < 100) return res.status(400).json({ error: 'stitch file looks empty' });
      if (sBuf.length > 10 * 1024 * 1024) return res.status(400).json({ error: 'stitch file is over 10 MB' });
      safeStitchName = String(stitchFileName).replace(/[^a-zA-Z0-9.\-]/g, '-');
      const sKey = `embroidery/requests/stitch/${Date.now()}-${rand}-${safeStitchName}`;
      stitchFileUrl = await uploadToSpaces(sBuf, sKey, 'application/octet-stream');
      if (/\.dst$/i.test(safeStitchName)) parsedStitches = dstStitchCount(sBuf);
    }

    const accessToken = crypto.randomBytes(24).toString('hex');
    const { rows } = await pool.query(
      `INSERT INTO embroidery_requests
         (customer_name, customer_email, customer_phone, artwork_url,
          desired_size, placement, placement_note,
          garment_mode, garment_choice, notes, quantity, items,
          stitch_file_url, stitch_file_name, needs_digitizing, stitch_count,
          artwork_urls, design_count,
          status, access_token)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING *`,
      [String(name).trim(), emailNorm, phone || null, artworkUrl,
       effSize, effPlacement, effPlacementNote,
       garmentMode, effGarmentChoice, notes || null, qty,
       items ? JSON.stringify(items) : null,
       stitchFileUrl, safeStitchName, !hasStitchFile, parsedStitches,
       artworkUrls.length > 0 ? JSON.stringify(artworkUrls) : null, designCount,
       'ready_to_quote', accessToken]
    );
    const request = rows[0];

    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';

    // Option B intake (Kevin 2026-10-06): NO money collected here. Every
    // request lands ready_to_quote; the admin sends an estimate-based quote
    // and the customer's deposit (digitizing in full + 50% of the work) is
    // the first payment — digitizing starts only after it clears. The $25
    // intake checkout this used to create is gone; the admin payment-link
    // endpoint still exists for digitizing-only collections.
    import('../services/email.js')
      .then(({ sendEmbroideryPaidToAdmin }) => sendEmbroideryPaidToAdmin({
        request, stitchFileProvided: hasStitchFile, unpaidIntake: !hasStitchFile,
      }))
      .catch((e) => console.error('[embroidery] intake admin email failed:', e.message));

    res.json({
      id: request.id,
      token: accessToken,
      checkoutUrl: null,
      statusUrl: `${domain}/embroidery/thanks/${request.id}?t=${accessToken}`,
    });
  } catch (err) { next(err); }
});

// GET /embroidery/requests/:id/status — public, token-gated. Powers the
// thanks/status page; exposes only what the customer already knows plus
// where their request stands.
router.get('/embroidery/requests/:id/status', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM embroidery_requests WHERE id = $1',
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const r = rows[0];
    // timingSafeEqual needs equal lengths; length mismatch is just a miss.
    const supplied = String(req.query.t || '');
    const ok = supplied.length === r.access_token.length
      && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(r.access_token));
    if (!ok) return res.status(404).json({ error: 'Not found' });
    res.json({
      id: r.id,
      status: r.status,
      placement: r.placement,
      desired_size: r.desired_size,
      garment_mode: r.garment_mode,
      garment_choice: r.garment_choice,
      digitization_paid_at: r.digitization_paid_at,
      stitch_count: r.stitch_count,
      quote_cents: r.quote_cents,
      quoted_at: r.quoted_at,
    });
  } catch (err) { next(err); }
});

// GET /embroidery/requests — admin list.
router.get('/embroidery/requests', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { status } = req.query;
    const params = [];
    let where = '';
    if (status === 'paid') {
      // One work queue: paid-and-awaiting-digitizing AND walked-in-with-a-
      // stitch-file both mean "the shop owes this person a quote".
      where = "WHERE status IN ('paid', 'ready_to_quote')";
    } else if (status && status !== 'all') { params.push(status); where = 'WHERE status = $1'; }
    const { rows } = await pool.query(
      `SELECT * FROM embroidery_requests ${where} ORDER BY created_at DESC LIMIT 500`,
      params
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// GET /embroidery/requests/by-quote/:quoteId — admin. The Quotes workflow
// embeds the embroidery form in the quote drawer; this is its lookup.
// Degrades to [] while the quote_id column migration hasn't been applied
// (it needs table-owner privileges, so it's run by hand).
router.get('/embroidery/requests/by-quote/:quoteId', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM embroidery_requests
       WHERE quote_id = $1 AND status <> 'superseded'
       ORDER BY created_at DESC`,
      [req.params.quoteId]
    );
    res.json(rows);
  } catch (err) {
    if (err.code === '42703') return res.json([]); // undefined_column — migration pending
    next(err);
  }
});

// GET /embroidery/requests/:id/accept — PUBLIC, token-gated. The "Accept &
// pay deposit" link in the quote email. Creates a Stripe checkout for 50%
// of the quoted total and 303s the customer straight into it; the webhook
// (metadata.embroideryDeposit) marks the request accepted, which is what
// green-lights digitizing (Kevin 2026-10-06: customer pays BEFORE any
// digitizing work; estimates are trued up and upcharges communicated).
router.get('/embroidery/requests/:id/accept', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT *, xmin::text AS row_version FROM embroidery_requests WHERE id = $1', [req.params.id]);
    const r = rows[0];
    if (!r || String(req.query.t || '') !== r.access_token) return res.status(404).send('Not found');
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    if (r.deposit_paid_at) return res.redirect(`${domain}/embroidery/thanks/${r.id}?t=${r.access_token}`);
    if (!r.quote_cents || !['quoted', 'paid'].includes(r.status)) {
      return res.status(409).send('This quote is not ready for payment — reply to your quote email and we will sort it out.');
    }
    // Closed shop: no quote deposits (Kevin 2026-12-10).
    const closure = await getShopClosure();
    if (closure.closed) {
      return res.status(503).send(`${closure.message} Your quote is saved, and you can pay it as soon as we reopen.`);
    }
    // No deposit ON digitizing (Kevin 2026-10-06): digitizing is paid in
    // FULL up front — half a digitizing fee wouldn't cover the work that
    // starts immediately. Deposit = 100% digitizing + 50% of the rest.
    const breakdown = Array.isArray(r.price_breakdown)
      ? r.price_breakdown
      : JSON.parse(r.price_breakdown || '[]');
    const digiDueCents = breakdown
      .filter((l) => l.key === 'digitizing' || l.key === 'digitizing_deposit')
      .reduce((t, l) => t + Number(l.retailCents || 0), 0);
    const depositCents = Math.max(0, digiDueCents)
      + Math.round(Math.max(0, Number(r.quote_cents) - Math.max(0, digiDueCents)) / 2);
    const stripe = getStripe();
    if (r.stripe_session_id) {
      const previous = await stripe.checkout.sessions.retrieve(r.stripe_session_id);
      if (previous.status === 'open' && previous.metadata?.embroideryDeposit === '1'
          && previous.amount_total === depositCents && previous.url) {
        return res.redirect(303, previous.url);
      }
      if (previous.status !== 'expired' &&
          !(previous.status === 'complete' && r.digitization_paid_at && previous.metadata?.embroideryDeposit !== '1')) {
        return res.status(409).send('This payment is being reviewed. Please refresh your quote before paying.');
      }
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_email: r.customer_email,
      submit_type: 'pay',
      line_items: [{
        price_data: {
          currency: 'usd',
          unit_amount: depositCents,
          product_data: {
            name: `Embroidery deposit — Request #${r.id}`,
            description: `Deposit on your $${(Number(r.quote_cents) / 100).toFixed(2)} embroidery quote: digitizing in full plus 50% of the work. Balance due at pickup/delivery.`,
          },
        },
        quantity: 1,
      }],
      payment_intent_data: {
        description: `TShirt Brothers — embroidery deposit, Request #${r.id}`,
      },
      metadata: { embroideryRequestId: String(r.id), embroideryDeposit: '1' },
      success_url: `${domain}/embroidery/thanks/${r.id}?t=${r.access_token}`,
      cancel_url: `${domain}/embroidery`,
    });
    if (!await attachCheckout(pool, stripe.checkout.sessions, r, session, depositCents))
      return res.status(409).send('Your quote changed. Please reopen your quote before paying.');
    res.redirect(303, session.url);
  } catch (err) { next(err); }
});

// POST /embroidery/requests/:id/payment-link — admin. Mints a FRESH Stripe
// checkout for the digitization fee. The intake session expires after 24h
// (Stripe's default), which used to strand unpaid requests with no way to
// collect — and the quote email stays gated until digitization is paid.
// Same line items and webhook metadata as intake, so payments.js marks
// digitization_paid_at exactly the same way.
router.post('/embroidery/requests/:id/payment-link', authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT *, xmin::text AS row_version FROM embroidery_requests WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const r = rows[0];
    if (r.digitization_paid_at) return res.status(409).json({ error: 'Digitization is already paid' });
    if (r.stitch_file_url) return res.status(409).json({ error: 'Customer supplied a stitch file — nothing to collect' });

    if (!['ready_to_quote','awaiting_payment'].includes(r.status) || r.needs_digitizing === false)
      return res.status(409).json({error:'Use the deposit link in the quote for this request.'});
    const fee = Math.round((await loadPricing()).rules.digitize * 100);
    const designCount = Math.max(Number(r.design_count) || 1, 1);
    const domain = process.env.DOMAIN || 'https://tshirtbrothers.com';
    const stripe = getStripe();
    if (!await retireCheckout(stripe.checkout.sessions, r))
      return res.status(409).json({error:'Payment is being processed. Reload the request.'});
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_email: r.customer_email,
      submit_type: 'pay',
      line_items: [{
        price_data: {
          currency: 'usd',
          unit_amount: fee,
          product_data: {
            name: designCount > 1 ? `Embroidery Digitization × ${designCount} designs` : 'Embroidery Digitization',
            description: `Request #${r.id} · One-time setup per design: we convert your artwork into stitch files. Your quote follows once they're done.`,
            ...(r.artwork_url ? { images: [r.artwork_url] } : {}),
          },
        },
        quantity: designCount,
      }],
      payment_intent_data: {
        description: `TShirt Brothers — embroidery digitization, Request #${r.id}`,
      },
      metadata: { embroideryRequestId: String(r.id) },
      success_url: `${domain}/embroidery/thanks/${r.id}?t=${r.access_token}`,
      cancel_url: `${domain}/embroidery`,
    });
    if (!await attachCheckout(pool, stripe.checkout.sessions, r, session))
      return res.status(409).json({error:'This request changed. Reload before creating another payment link.'});
    res.json({ url: session.url, amountCents: fee * designCount });
  } catch (err) { next(err); }
});

// POST /embroidery/requests/:id/quote — preview and send use the same active price list.
router.post('/embroidery/requests/:id/quote', authenticate, adminOnly, async (req, res, next) => {
  try {
    // Compare PostgreSQL's row version on save. A payment webhook or another
    // quote can change this row while we load prices and calculate the credit.
    const { rows } = await pool.query('SELECT *, xmin::text AS row_version FROM embroidery_requests WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const r = rows[0];
    const shopService = req.body.shopService || 'stitch';
    if (r.garment_mode === 'own' && shopService !== 'stitch') return res.status(400).json({error:'Use embroidery only for customer garments.'});
    if (r.deposit_paid_at && !req.body.dryRun) return res.status(409).json({error:'This deposit has cleared. Review the existing order before requoting.'});
    const garmentPerPiece = Number(req.body.garmentCentsPerPiece ?? 0);
    if (!Number.isInteger(garmentPerPiece) || garmentPerPiece < 0) {
      return res.status(400).json({ error: 'garmentCentsPerPiece must be a non-negative integer' });
    }
    if (r.garment_mode === 'own' && garmentPerPiece !== 0) {
      return res.status(400).json({ error: 'customer is supplying their own garment; garment price must be 0' });
    }

    const garments = Array.isArray(req.body.garments) ? req.body.garments : undefined;
    if (r.garment_mode === 'own' && garments?.some((g) => Number(g.centsPerPiece) > 0)) {
      return res.status(400).json({ error: 'customer is supplying their own garments; garment prices must be 0' });
    }
    const designsIn = Array.isArray(req.body.designs) && req.body.designs.length > 0
      ? req.body.designs.map((d) => ({
          label: String(d.label || '').trim() || null,
          stitchCount: Number(d.stitchCount),
          quantity: Number(d.quantity),
          estimated: !!d.estimated,
        }))
      : undefined;
    if (!req.body.dryRun && r.garment_mode === 'tsb' && shopService === 'stitch') {
      // Incomplete previews are useful while entering costs. A final quote
      // must include the shop's actual cost for every separately priced blank.
      const positiveCents = n => Number.isSafeInteger(n) && n > 0;
      const complete = garments?.length
        ? garments.every(g => positiveCents(g?.centsPerPiece) && positiveCents(g?.costCentsPerPiece))
        : positiveCents(garmentPerPiece) && positiveCents(req.body.garmentCostCentsPerPiece);
      if (!complete) return res.status(400).json({error:'Enter a positive cost and selling price for each garment before sending.'});
      if (garments?.length && (garments.some(g => !Number.isSafeInteger(g.quantity) || g.quantity < 1) ||
          garments.reduce((sum, g) => sum + g.quantity, 0) !== Number(req.body.quantity ?? r.quantity ?? 1))) {
        return res.status(400).json({error:'The separately priced garment quantities must add up to the quote quantity.'});
      }
    }
    const priced = priceShopEmbroidery(await loadPricing(), {
      shopService,
      garmentCostCentsPerPiece: req.body.garmentCostCentsPerPiece,
      stitchCount: Number(req.body.stitchCount),
      quantity: Number(req.body.quantity ?? r.quantity ?? 1),
      designs: designsIn,
      // Only credit money that actually cleared: before payment the quote
      // shows the full digitizing charge; after, the paid credit offsets it.
      // Only pre-migration standalone payments used the old fixed fee.
      depositCents: r.digitization_paid_cents ?? (r.digitization_paid_at && !r.deposit_paid_at
        ? 2500 * Math.max(Number(r.design_count) || 1, 1) : 0),
      skipDigitizing: !!r.stitch_file_url || r.needs_digitizing === false || (req.body.repeatLogo === true && !r.digitization_paid_at),
      garments,
      garmentCentsPerPiece: garmentPerPiece,
      isCap: !!req.body.isCap,
      capBack: !!req.body.capBack,
      letteringLines: Number(req.body.letteringLines) || 0,
      personalizations: Array.isArray(req.body.personalizations) ? req.body.personalizations : [],
      extraLines: Array.isArray(req.body.extraLines) ? req.body.extraLines : [],
      rush: req.body.rush || 'standard',
    });
    if (priced.error) return res.status(400).json({ error: priced.error });

    if (req.body.dryRun) return res.json({ dryRun: true, ...priced });
    if (req.body.previewCents != null && req.body.previewCents !== priced.totalCents)
      return res.status(409).json({error:'Prices changed. Reload and check the new estimate before emailing.'});

    if (r.stripe_session_id && !await retireCheckout(getStripe().checkout.sessions, r))
      return res.status(409).json({error:'Payment is being processed. Reload before sending a revised quote.'});

    // Multiple products = multiple garment lines; sum them all.
    const garmentTotal = priced.lines.filter((l) => l.key === 'garment').reduce((t, l) => t + l.retailCents, 0);
    const updated = await pool.query(
      `UPDATE embroidery_requests SET
         stitch_count = $1, quantity = $2, garment_cents = $3, rush = $4,
         cost_cents = $5, price_breakdown = $6, quote_cents = $7,
         stripe_session_id = NULL, deposit_cents = NULL,
         status = 'quoted', quoted_at = NOW(), updated_at = NOW()
       WHERE id = $8 AND deposit_paid_at IS NULL AND xmin::text = $9
       RETURNING *`,
      [designsIn ? designsIn.reduce((t, d) => t + d.stitchCount, 0) : Number(req.body.stitchCount),
       Number(req.body.quantity ?? r.quantity ?? 1),
       garmentTotal, req.body.rush || 'standard',
       priced.costCents, JSON.stringify(priced.lines), priced.totalCents, req.params.id, r.row_version]
    );
    if (!updated.rows.length) {
      return res.status(409).json({error:'The request or its payment changed. Reload and review the quote before sending.'});
    }

    // Email is the reply channel; a failed send should not lose the saved
    // quote, so it is fire-and-logged rather than awaited into the response.
    import('../services/email.js')
      .then(({ sendEmbroideryQuoteToCustomer }) => sendEmbroideryQuoteToCustomer({ request: updated.rows[0] }))
      .catch((e) => console.error('[embroidery] quote email failed:', e.message));

    res.json(updated.rows[0]);
  } catch (err) { next(err); }
});

// POST /embroidery/requests/:id/files — admin. Attach the digitizer's
// deliverables to one design on the request: the DST stitch file and/or the
// PDF profile (stitch-out preview + color sequence). The PDF profiles ride
// the quote email to the customer.
//
// BOTH uploads are read for the stitch count, because the stitch count is the
// price (embroideryPricing.js tiers off it) and retyping it off the screen is
// the one manual step worth removing:
//   • a .dst header carries ST:nnnnnn
//   • a worksheet PDF states it in print, along with the colour count,
//     finished size, thread yardage and the per-colour stop sequence
// The parsed worksheet is stored on the design so the shop has the production
// spec on the record instead of only in a PDF nobody can query.
// Body: { designIndex, label?, pdfBase64?, pdfName?, dstBase64?, dstName? }
router.post('/embroidery/requests/:id/files', authenticate, adminOnly, express.json({ limit: '30mb' }), async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM embroidery_requests WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const r = rows[0];

    const designIndex = Number(req.body.designIndex);
    if (!Number.isInteger(designIndex) || designIndex < 0 || designIndex > 9) {
      return res.status(400).json({ error: 'designIndex must be 0–9' });
    }
    const { pdfBase64, pdfName, dstBase64, dstName, label } = req.body;
    if (!pdfBase64 && !dstBase64) return res.status(400).json({ error: 'attach a PDF profile and/or a DST file' });

    const decode = (b64, kind) => {
      if (/^https?:\/\//i.test(String(b64).trim())) throw Object.assign(new Error(`send the ${kind} file contents, not a URL`), { status: 400 });
      const buf = Buffer.from(String(b64).replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (buf.length < 100) throw Object.assign(new Error(`${kind} file looks empty`), { status: 400 });
      if (buf.length > 20 * 1024 * 1024) throw Object.assign(new Error(`${kind} file is over 20 MB`), { status: 400 });
      return buf;
    };
    const safe = (name, fallback) => String(name || fallback).replace(/[^a-zA-Z0-9.\-]/g, '-');

    const files = Array.isArray(r.design_files) ? [...r.design_files] : [];
    while (files.length <= designIndex) files.push(null);
    const entry = { ...(files[designIndex] || {}) };
    // Whatever this design already had — a DST parsed on an earlier upload,
    // or a count an admin corrected by hand. Captured before we touch entry
    // so a later worksheet upload cannot quietly overwrite it.
    const priorStitchCount = entry.stitch_count ?? null;
    if (label !== undefined) entry.label = String(label || '').trim() || null;

    const rand = crypto.randomBytes(4).toString('hex');
    let parsedStitches = null;
    let worksheet = null;

    if (pdfBase64) {
      const buf = decode(pdfBase64, 'PDF');
      if (buf.slice(0, 5).toString('latin1') !== '%PDF-') {
        return res.status(400).json({ error: 'that file is not a PDF' });
      }
      const name = safe(pdfName, `design-${designIndex + 1}-profile.pdf`);
      const key = `embroidery/requests/files/${r.id}/${Date.now()}-${rand}-${name}`;
      entry.pdf_url = await uploadToSpaces(buf, key, 'application/pdf');
      entry.pdf_name = name;
      // Read the production spec off the sheet. Best effort by contract: an
      // unreadable PDF just leaves the admin typing the count as before, so a
      // parse failure must never cost us the upload we already stored.
      worksheet = parseEmbroideryWorksheet(buf);
      if (worksheet.stitch_count || worksheet.colors || worksheet.width_in) {
        entry.worksheet = worksheet;
      }
    }
    if (dstBase64) {
      const buf = decode(dstBase64, 'stitch');
      const name = safe(dstName, `design-${designIndex + 1}.dst`);
      if (!STITCH_FILE_EXTS.test(name)) {
        return res.status(400).json({ error: 'stitch file must be .dst, .pes, .emb, .exp, .jef, .vp3, .xxx or .hus' });
      }
      const key = `embroidery/requests/files/${r.id}/${Date.now()}-${rand}-${name}`;
      entry.dst_url = await uploadToSpaces(buf, key, 'application/octet-stream');
      entry.dst_name = name;
      if (/\.dst$/i.test(name)) {
        parsedStitches = dstStitchCount(buf);
        if (parsedStitches) entry.stitch_count = parsedStitches;
      }
    }

    // Which count to bill from — see reconcileStitchCount for the ordering
    // and why a disagreement is reported rather than averaged away.
    const { stitchCount, notes: reconcileNotes } = reconcileStitchCount({
      dstCount: parsedStitches,
      priorCount: priorStitchCount,
      sheetCount: worksheet?.stitch_count ?? null,
    });
    const notes = [...(worksheet?.warnings || []), ...reconcileNotes];
    if (stitchCount !== null) entry.stitch_count = stitchCount;
    parsedStitches = stitchCount;

    files[designIndex] = entry;
    const updated = await pool.query(
      'UPDATE embroidery_requests SET design_files = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [JSON.stringify(files), r.id]
    );

    // Mirror the thread-colour count onto the shop's digitizing tracker, which
    // is the row the customer's job history hangs off (embroidery_jobs carries
    // customer_id). Only ever fills a blank — a human-entered count stands.
    if (r.embroidery_job_id && worksheet?.colors) {
      pool.query(
        'UPDATE embroidery_jobs SET colors = COALESCE(colors, $1), updated_at = NOW() WHERE id = $2',
        [worksheet.colors, r.embroidery_job_id]
      ).catch((e) => console.error('[embroidery] job colour sync failed:', e.message));
    }

    res.json({
      request: updated.rows[0],
      parsedStitchCount: parsedStitches,
      worksheet: worksheet || null,
      notes,
    });
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

// GET /embroidery/rush-levels — admin helper so the panel's dropdown and the
// server agree on exactly one list.
router.get('/embroidery/rush-levels', authenticate, adminOnly, async (_req, res, next) => {
  try { res.json(embroiderySpeeds((await loadPricing()).rules)); } catch (e) { next(e); }
});

export default router;
