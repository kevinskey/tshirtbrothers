/**
 * 3D-printed keychain page (/admin/keychain-printer).
 *
 * The printer (a Creality K1 Max) is on the shop Wi-Fi, which this server
 * cannot reach. So there are two halves:
 *
 *   adminRouter  /api/admin/keychain-printer  — the page: preview the QR,
 *                queue a print, see the queue, link the shop Mac.
 *   helperRouter /api/keychain-helper         — the helper on the shop Mac
 *                (~/3dprints/keychain-agent/agent.py). It checks in every few
 *                seconds, takes the next queued job, builds + slices the
 *                model, sends it to the printer and reports back.
 *
 * Starting a print moves a real machine, so:
 *   - a job is only queued with `confirmed: true` (bed clear, black loaded),
 *     and only while the helper is checking in and the printer is free;
 *   - a queued job nobody picked up within QUEUE_TTL_MIN expires rather than
 *     starting hours later on a bed that is no longer clear.
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import { authenticate, adminOnly } from '../middleware/auth.js';
import pool from '../db.js';
import { keychainQr, keychainName, keychainColors } from '../lib/keychainQr.js';

export const adminRouter = Router();
export const helperRouter = Router();

const QUEUE_TTL_MIN = 10;
const HELPER_ONLINE_SEC = 45;
const ACTIVE = ['queued', 'building', 'printing'];

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function expireStale() {
  await pool.query(
    `UPDATE keychain_print_jobs
        SET status = 'expired', detail = 'The shop Mac did not pick this up in time. Nothing was printed.',
            updated_at = NOW(), finished_at = NOW()
      WHERE status = 'queued' AND created_at < NOW() - ($1 || ' minutes')::interval`,
    [QUEUE_TTL_MIN],
  );
}

async function linkState() {
  const { rows } = await pool.query(
    `SELECT key_hash IS NOT NULL AS linked, last_seen_at, printer,
            (last_seen_at IS NOT NULL AND last_seen_at > NOW() - ($1 || ' seconds')::interval) AS online
       FROM keychain_printer_link WHERE id = 1`,
    [HELPER_ONLINE_SEC],
  );
  const r = rows[0] ?? {};
  return { linked: !!r.linked, online: !!r.online, lastSeenAt: r.last_seen_at ?? null, printer: r.printer ?? null };
}

// ─── Admin ───────────────────────────────────────────────────────────────
adminRouter.use(authenticate, adminOnly);

adminRouter.get('/qr', (req, res) => {
  try {
    res.json(keychainQr(req.query.text));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

adminRouter.get('/', async (req, res, next) => {
  try {
    await expireStale();
    const { rows } = await pool.query(
      `SELECT id, name, qr_text, colors, status, detail, progress, created_at, updated_at, finished_at
         FROM keychain_print_jobs ORDER BY id DESC LIMIT 20`,
    );
    res.json({ link: await linkState(), jobs: rows, queueTtlMinutes: QUEUE_TTL_MIN });
  } catch (err) { next(err); }
});

adminRouter.post('/jobs', async (req, res, next) => {
  try {
    let name; let qr; let colors;
    try {
      name = keychainName(req.body?.name);
      colors = keychainColors(req.body?.colors);
      qr = keychainQr(req.body?.qrText);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    if (req.body?.confirmed !== true) {
      return res.status(400).json({ error: `Confirm the bed is clear and ${colors.back} filament is loaded first.` });
    }
    await expireStale();
    const link = await linkState();
    if (!link.online) {
      return res.status(409).json({ error: 'The shop Mac is not connected, so nothing can be sent to the printer right now.' });
    }
    if (!link.printer?.reachable) {
      return res.status(409).json({ error: 'The shop Mac cannot reach the printer. Check that the printer is on.' });
    }
    if (link.printer?.busy) {
      return res.status(409).json({ error: 'The printer is busy with another print.' });
    }
    const { rows: active } = await pool.query(
      'SELECT id FROM keychain_print_jobs WHERE status = ANY($1) LIMIT 1', [ACTIVE],
    );
    if (active.length) {
      return res.status(409).json({ error: 'A keychain is already on its way to the printer. Wait for it to finish.' });
    }
    const { rows } = await pool.query(
      `INSERT INTO keychain_print_jobs (name, qr_text, qr_rows, colors, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, qr_text, colors, status, detail, progress, created_at, updated_at, finished_at`,
      [name, qr.text, JSON.stringify(qr.rows), JSON.stringify(colors), req.user.id ?? null],
    );
    res.status(201).json({ job: rows[0] });
  } catch (err) { next(err); }
});

// Only a job still waiting can be called off from here. Once the printer has
// it, stop it at the printer.
adminRouter.post('/jobs/:id/cancel', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE keychain_print_jobs
          SET status = 'cancelled', detail = 'Cancelled before it reached the printer.', updated_at = NOW(), finished_at = NOW()
        WHERE id = $1 AND status = 'queued' RETURNING id`,
      [Number(req.params.id) || 0],
    );
    if (!rows.length) return res.status(409).json({ error: 'That print has already left the queue. Stop it at the printer.' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Link the shop Mac. The helper makes its own key and shows a pairing code
// (the key's SHA-256); pasting that here is what lets that Mac take jobs.
adminRouter.post('/link', async (req, res, next) => {
  try {
    const code = String(req.body?.pairingCode ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(code)) {
      return res.status(400).json({ error: 'That is not a pairing code. Run the helper with "pair" on the shop Mac and paste what it prints.' });
    }
    await pool.query(
      'UPDATE keychain_printer_link SET key_hash = $1, last_seen_at = NULL, printer = NULL WHERE id = 1', [code],
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ─── Helper on the shop Mac ──────────────────────────────────────────────
helperRouter.use(async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const key = header.startsWith('Bearer ') ? header.slice(7) : '';
    const { rows } = await pool.query('SELECT key_hash FROM keychain_printer_link WHERE id = 1');
    const want = rows[0]?.key_hash;
    const got = sha256(key);
    if (!key || !want || want.length !== got.length
        || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) {
      return res.status(401).json({ error: 'This helper is not linked.' });
    }
    next();
  } catch (err) { next(err); }
});

// Heartbeat + "anything for me?". Hands out one job at a time, and only when
// the helper says the printer is reachable and free.
helperRouter.post('/checkin', async (req, res, next) => {
  try {
    const p = req.body?.printer ?? {};
    const printer = {
      reachable: p.reachable === true,
      busy: p.busy === true,
      state: Number.isFinite(p.state) ? p.state : null,
      progress: Number.isFinite(p.progress) ? p.progress : null,
      file: typeof p.file === 'string' ? p.file.slice(0, 200) : null,
    };
    await pool.query(
      'UPDATE keychain_printer_link SET last_seen_at = NOW(), printer = $1 WHERE id = 1', [JSON.stringify(printer)],
    );
    await expireStale();
    if (!printer.reachable || printer.busy || req.body?.ready !== true) return res.json({ job: null });
    const { rows } = await pool.query(
      `UPDATE keychain_print_jobs
          SET status = 'building', detail = 'Building the model on the shop Mac…', updated_at = NOW()
        WHERE id = (SELECT id FROM keychain_print_jobs WHERE status = 'queued'
                     ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
          AND NOT EXISTS (SELECT 1 FROM keychain_print_jobs WHERE status IN ('building', 'printing'))
        RETURNING id, name, qr_text, qr_rows, colors`,
    );
    res.json({ job: rows[0] ?? null });
  } catch (err) { next(err); }
});

helperRouter.post('/jobs/:id', async (req, res, next) => {
  try {
    const status = String(req.body?.status ?? '');
    if (!['building', 'printing', 'done', 'failed'].includes(status)) {
      return res.status(400).json({ error: 'Unknown status' });
    }
    const detail = req.body?.detail == null ? null : String(req.body.detail).slice(0, 500);
    const progress = Number.isFinite(req.body?.progress) ? Math.max(0, Math.min(100, Math.round(req.body.progress))) : null;
    const finished = status === 'done' || status === 'failed';
    const { rows } = await pool.query(
      `UPDATE keychain_print_jobs
          SET status = $2, detail = $3, progress = COALESCE($4, progress), updated_at = NOW(),
              finished_at = CASE WHEN $5 THEN NOW() ELSE finished_at END
        WHERE id = $1 AND status IN ('building', 'printing') RETURNING id`,
      [Number(req.params.id) || 0, status, detail, progress, finished],
    );
    if (!rows.length) return res.status(409).json({ error: 'That job is not in progress.' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});
