import { Router } from 'express';
import pool from '../db.js';
import { authenticate, adminOnly } from '../middleware/auth.js';
import { getSpacesClient, SPACES_BUCKET, uploadObject, publicUrl } from '../services/spaces.js';
import { ListObjectsV2Command, DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  heroUploadPlan, cleanHeroSettings, cleanMediaUrl, cleanLinkUrl, cleanMediaType, HERO_DEFAULTS,
} from '../lib/heroMedia.js';

const router = Router();

// The one settings row (master switch, where it shows, timer, shape).
async function loadSettings() {
  const { rows } = await pool.query(
    'SELECT enabled, show_on, interval_sec, shape FROM hero_settings WHERE id = 1'
  );
  return rows[0] || { ...HERO_DEFAULTS };
}

// PUBLIC — homepage HeroSection reads this. Active slides in order, but
// only while the hero is switched on: off means "the homepage as it was",
// so no slides are sent at all.
router.get('/', async (_req, res, next) => {
  try {
    const settings = await loadSettings();
    res.set('Cache-Control', 'public, max-age=60');
    if (!settings.enabled) return res.json({ enabled: false, settings, slides: [] });
    const { rows } = await pool.query(
      `SELECT id, image_url, media_type, poster_url, label, link_url, sort_order
         FROM hero_slides WHERE active = TRUE
         ORDER BY sort_order ASC, id ASC`
    );
    res.json({ enabled: true, settings, slides: rows });
  } catch (err) { next(err); }
});

export default router;

// ADMIN sub-router — mounted at /api/admin/hero-slides.
export const adminRouter = Router();
adminRouter.use(authenticate, adminOnly);

// List ALL slides (incl. inactive) for the admin grid.
adminRouter.get('/', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, image_url, media_type, poster_url, label, link_url, sort_order, active, created_at, updated_at
         FROM hero_slides ORDER BY sort_order ASC, id ASC`
    );
    res.json({ slides: rows, settings: await loadSettings() });
  } catch (err) { next(err); }
});

// Save the switch and display settings. Anything not sent, or not a value
// the hero understands, keeps what is already saved.
adminRouter.put('/settings', async (req, res, next) => {
  try {
    const s = cleanHeroSettings(req.body || {}, await loadSettings());
    const { rows } = await pool.query(
      `INSERT INTO hero_settings (id, enabled, show_on, interval_sec, shape, updated_at)
       VALUES (1, $1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO UPDATE
         SET enabled = $1, show_on = $2, interval_sec = $3, shape = $4, updated_at = NOW()
       RETURNING enabled, show_on, interval_sec, shape`,
      [s.enabled, s.show_on, s.interval_sec, s.shape]
    );
    res.json({ settings: rows[0] });
  } catch (err) { next(err); }
});

// Presigned PUT so the browser sends the file straight to Spaces. A video
// is far past what a base64 JSON body (the /upload route below) can carry,
// and Cloudflare caps anything sent through this server at 100 MB.
adminRouter.post('/upload-url', async (req, res, next) => {
  try {
    const plan = heroUploadPlan(req.body || {});
    if (plan.error) return res.status(400).json({ error: plan.error });
    const uploadUrl = await getSignedUrl(
      getSpacesClient(),
      new PutObjectCommand({
        Bucket: SPACES_BUCKET, Key: plan.key, ContentType: plan.contentType, ACL: 'public-read',
      }),
      { expiresIn: 3600 },
    );
    res.json({ uploadUrl, fileUrl: publicUrl(plan.key), key: plan.key, type: plan.type, contentType: plan.contentType });
  } catch (err) { next(err); }
});

// List files already in Spaces under hero-slides/v2/ so admin can pick
// from existing artwork without re-uploading.
adminRouter.get('/available', async (_req, res, next) => {
  try {
    const r = await getSpacesClient().send(new ListObjectsV2Command({
      Bucket: SPACES_BUCKET,
      Prefix: 'hero-slides/',
      MaxKeys: 200,
    }));
    const objs = (r.Contents || [])
      .filter((o) => o.Size > 0 && /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i.test(o.Key))
      .map((o) => ({
        key: o.Key, url: publicUrl(o.Key), size: o.Size,
        type: /\.(mp4|webm|mov)$/i.test(o.Key) ? 'video' : 'image',
      }));
    res.json({ files: objs });
  } catch (err) { next(err); }
});

// Upload a new slide (base64 PNG/JPEG). Returns the public URL only —
// admin still has to POST / to actually add a slide row referencing it.
adminRouter.post('/upload', async (req, res, next) => {
  try {
    const { imageBase64, filename } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 required' });
    const match = String(imageBase64).match(/^data:([^;]+);base64,/);
    const contentType = match ? match[1] : 'image/png';
    const extFromCT = contentType.split('/')[1]?.split('+')[0] || 'png';
    const safe = String(filename || `slide.${extFromCT}`).replace(/[^a-zA-Z0-9.-]/g, '-');
    const key = `hero-slides/v3/${Date.now()}-${safe}`;
    const url = await uploadObject({ key, body: imageBase64, contentType });
    res.json({ url, key });
  } catch (err) { next(err); }
});

// Create a hero_slides row.
adminRouter.post('/', async (req, res, next) => {
  try {
    const { label, sort_order, active } = req.body;
    // image_url holds the file's address for a video slide too; media_type
    // says which it is and poster_url is the still shown while it loads.
    const image_url = cleanMediaUrl(req.body.image_url);
    if (!image_url) return res.status(400).json({ error: 'image_url required (https)' });
    const { rows } = await pool.query(
      `INSERT INTO hero_slides (image_url, media_type, poster_url, label, link_url, sort_order, active)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, 0), COALESCE($7, TRUE))
       RETURNING *`,
      [image_url, cleanMediaType(req.body.media_type), cleanMediaUrl(req.body.poster_url) || null,
        label ? String(label).slice(0, 255) : null, cleanLinkUrl(req.body.link_url),
        sort_order != null && Number.isFinite(Number(sort_order)) ? Math.round(Number(sort_order)) : null,
        typeof active === 'boolean' ? active : null]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// Patch a row. Any subset of its fields can change.
adminRouter.patch('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    // Each field is cleaned the same way as on create, so a patch cannot
    // store a link or a media address that create would have refused.
    const clean = {
      image_url: (v) => cleanMediaUrl(v) || undefined,
      media_type: (v) => cleanMediaType(v),
      poster_url: (v) => cleanMediaUrl(v) || null,
      label: (v) => (v ? String(v).slice(0, 255) : null),
      link_url: (v) => cleanLinkUrl(v),
      sort_order: (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined),
      active: (v) => (typeof v === 'boolean' ? v : undefined),
    };
    const updates = [];
    const vals = [];
    for (const [k, fn] of Object.entries(clean)) {
      if (req.body[k] === undefined) continue;
      const v = fn(req.body[k]);
      if (v === undefined) return res.status(400).json({ error: `invalid ${k}` });
      vals.push(v);
      updates.push(`${k} = $${vals.length}`);
    }
    if (!updates.length) return res.status(400).json({ error: 'no updatable fields' });
    updates.push(`updated_at = NOW()`);
    vals.push(id);
    const { rows } = await pool.query(
      `UPDATE hero_slides SET ${updates.join(', ')} WHERE id = $${vals.length} RETURNING *`,
      vals
    );
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// Delete a row. Doesn't delete the underlying Spaces file — admin can
// still re-link it from /available.
adminRouter.delete('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    const { rowCount } = await pool.query('DELETE FROM hero_slides WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'not found' });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// Hard-delete the underlying Spaces file (separate action so the admin
// can't trip into this accidentally via the row-delete endpoint).
adminRouter.delete('/file/*', async (req, res, next) => {
  try {
    const key = req.params[0];
    if (!key || !key.startsWith('hero-slides/')) {
      return res.status(400).json({ error: 'key must be under hero-slides/' });
    }
    await getSpacesClient().send(new DeleteObjectCommand({ Bucket: SPACES_BUCKET, Key: key }));
    res.json({ deleted: true, key });
  } catch (err) { next(err); }
});
