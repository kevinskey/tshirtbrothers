/**
 * 3D-printed keychain page (/admin/keychain-printer).
 *
 * The printers (a Creality K1 Max at the shop, a Creality K2 on the jtown
 * network) are on networks this server cannot reach — and not on the same one
 * as each other. So there are two halves:
 *
 *   adminRouter  /api/admin/keychain-printer  — the page: preview the QR,
 *                queue a print, see the queue, link a helper.
 *   helperRouter /api/keychain-helper         — the helper beside each
 *                printer (~/3dprints/keychain-agent/agent.py). It checks in every few
 *                seconds, takes the next queued job, builds + slices the
 *                model, sends it to the printer and reports back.
 *
 * One agent instance per printer, each paired separately: the key it sends is
 * what identifies which printer it is reporting on, so an agent never has to
 * name a printer in a request. An agent written before there were two keeps
 * working unchanged — it resolves to its own row and takes any job that is
 * either aimed at it or aimed at no printer in particular.
 *
 * Starting a print moves a real machine, so:
 *   - a job is only queued with `confirmed: true` (bed clear, black loaded),
 *     and only while the helper is checking in and the printer is free;
 *   - a queued job nobody picked up within QUEUE_TTL_MIN expires rather than
 *     starting hours later on a bed that is no longer clear.
 */
import express, { Router } from 'express';
import crypto from 'node:crypto';
import { authenticate, adminOnly } from '../middleware/auth.js';
import pool from '../db.js';
import { keychainQr, keychainName, keychainColors, keychainStyle } from '../lib/keychainQr.js';

export const adminRouter = Router();
export const helperRouter = Router();

const QUEUE_TTL_MIN = 10;
const HELPER_ONLINE_SEC = 45;
const ACTIVE = ['queued', 'building', 'printing'];
const KEEP_FILES = 20; // newest jobs whose zip is kept for download
const JOB_COLS = `id, name, qr_text, colors, mode, style, status, detail, progress, printer_slug,
                  created_at, updated_at, finished_at, (file_zip IS NOT NULL) AS has_file`;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function expireStale() {
  await pool.query(
    `UPDATE keychain_print_jobs
        SET status = 'expired', detail = 'No helper picked this up in time. Nothing was printed.',
            updated_at = NOW(), finished_at = NOW()
      WHERE status = 'queued' AND created_at < NOW() - ($1 || ' minutes')::interval`,
    [QUEUE_TTL_MIN],
  );
}

// Every printer, with the state of the Mac paired to it. One row per printer
// since keychain_multi_printer.sql; before that the table was a single row
// with CHECK (id = 1).
async function printerStates() {
  const { rows } = await pool.query(
    `SELECT id, slug, label, key_hash IS NOT NULL AS linked, last_seen_at, printer,
            (last_seen_at IS NOT NULL AND last_seen_at > NOW() - ($1 || ' seconds')::interval) AS online
       FROM keychain_printer_link ORDER BY id`,
    [HELPER_ONLINE_SEC],
  );
  return rows.map((r) => ({
    slug: r.slug,
    label: r.label,
    linked: !!r.linked,
    online: !!r.online,
    lastSeenAt: r.last_seen_at ?? null,
    printer: r.printer ?? null,
  }));
}

async function printerState(slug) {
  return (await printerStates()).find((p) => p.slug === slug) ?? null;
}

// Jobs queued before multi-printer support, and any a pre-slug agent queues,
// carry no target. They stay claimable by whoever asks — which is how the
// page behaved when there was only ever one printer.
const DEFAULT_PRINTER = 'k1max';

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
      `SELECT ${JOB_COLS} FROM keychain_print_jobs ORDER BY id DESC LIMIT 20`,
    );
    const printers = await printerStates();
    res.json({
      printers,
      // `link` is the pre-multi-printer shape. Kept so a browser still running
      // the previously deployed bundle does not break between deploy and
      // refresh; the page reads `printers`.
      link: printers.find((p) => p.slug === DEFAULT_PRINTER) ?? printers[0] ?? null,
      jobs: rows,
      queueTtlMinutes: QUEUE_TTL_MIN,
    });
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
    // 'file' only builds the files for download; nothing is sent to the printer,
    // so it needs that printer's helper but not a clear bed or a free printer.
    const mode = req.body?.mode === 'file' ? 'file' : 'print';
    const style = keychainStyle(req.body?.style);
    // The thin tags print in their face colour from the first layer; the 2027 tag starts with its back.
    const startColor = style === '2027' ? colors.back : colors.face;
    if (mode === 'print' && req.body?.confirmed !== true) {
      return res.status(400).json({ error: `Confirm the bed is clear and ${startColor} filament is loaded first.` });
    }
    await expireStale();
    // Which printer this is for. Omitted means the K1 Max, so a browser on the
    // previously deployed bundle keeps doing exactly what it did before.
    const slug = req.body?.printer == null ? DEFAULT_PRINTER : String(req.body.printer);
    const link = await printerState(slug);
    if (!link) {
      return res.status(400).json({ error: `There is no printer called "${slug}".` });
    }
    if (!link.linked) {
      return res.status(409).json({ error: `No Mac is paired with the ${link.label} yet.` });
    }
    if (!link.online) {
      return res.status(409).json({
        error: mode === 'file'
          ? `The Mac for the ${link.label} is not connected, and it is the one that builds the file.`
          : `The Mac for the ${link.label} is not connected, so nothing can be sent to it right now.`,
      });
    }
    if (mode === 'print') {
      if (!link.printer?.reachable) {
        return res.status(409).json({ error: `That Mac cannot reach the ${link.label}. Check that the printer is on.` });
      }
      if (link.printer?.busy) {
        return res.status(409).json({ error: `The ${link.label} is busy with another print.` });
      }
      // Per printer now: a print on the K1 Max must not block the K2. An
      // unclaimed job (printer_slug NULL) could still land on either, so it
      // blocks both until an agent takes it and stamps itself on it.
      const { rows: active } = await pool.query(
        `SELECT id FROM keychain_print_jobs
          WHERE mode = 'print' AND status = ANY($1)
            AND (printer_slug IS NULL OR printer_slug = $2) LIMIT 1`,
        [ACTIVE, slug],
      );
      if (active.length) {
        return res.status(409).json({ error: 'A keychain is already on its way to a printer. Wait for it to finish.' });
      }
    }
    const { rows } = await pool.query(
      `INSERT INTO keychain_print_jobs (name, qr_text, qr_rows, colors, mode, style, created_by, printer_slug)
       VALUES ($1, $2, $3, $4, $5, $7, $6, $8)
       RETURNING ${JOB_COLS}`,
      [name, qr.text, JSON.stringify(qr.rows), JSON.stringify(colors), mode, req.user.id ?? null, style, slug],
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

// The zip the helper built for a job (print-ready file, colour 3MF, STLs).
adminRouter.get('/jobs/:id/file', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT file_zip, file_name FROM keychain_print_jobs WHERE id = $1', [Number(req.params.id) || 0],
    );
    if (!rows[0]?.file_zip) return res.status(404).json({ error: 'That file is no longer kept. Save it again to rebuild it.' });
    const safe = String(rows[0].file_name || 'keychain.zip').replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"`);
    res.send(rows[0].file_zip);
  } catch (err) { next(err); }
});

// Link a printer's helper. It makes its own key and shows a pairing code
// (the key's SHA-256); pasting that here is what lets that Mac take jobs.
adminRouter.post('/link', async (req, res, next) => {
  try {
    const code = String(req.body?.pairingCode ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(code)) {
      return res.status(400).json({ error: 'That is not a pairing code. Run the helper with "pair" on the machine next to that printer and paste what it prints.' });
    }
    const slug = req.body?.printer == null ? DEFAULT_PRINTER : String(req.body.printer);
    // One key per printer: the same Mac may drive both, but it pairs once per
    // printer so check-ins can say which one they are reporting on.
    const { rows: dup } = await pool.query(
      'SELECT label FROM keychain_printer_link WHERE key_hash = $1 AND slug <> $2', [code, slug],
    );
    if (dup.length) {
      return res.status(409).json({
        error: `That pairing code is already used by the ${dup[0].label}. Each printer needs a helper with its own key — delete this one's key file and run "pair" again to get a separate code.`,
      });
    }
    const { rows } = await pool.query(
      `UPDATE keychain_printer_link SET key_hash = $1, last_seen_at = NULL, printer = NULL
        WHERE slug = $2 RETURNING label`,
      [code, slug],
    );
    if (!rows.length) return res.status(400).json({ error: `There is no printer called "${slug}".` });
    res.json({ ok: true, printer: rows[0].label });
  } catch (err) { next(err); }
});

// ─── Helper beside the printer ───────────────────────────────────────────
// The key identifies WHICH printer's agent is calling, so every helper route
// below knows what it is talking about. An agent that predates multi-printer
// support sends the same key it always has and resolves to its own row
// unchanged — nothing about the request has to mention a printer.
helperRouter.use(async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const key = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!key) return res.status(401).json({ error: 'This helper is not linked.' });
    const got = Buffer.from(sha256(key));
    const { rows } = await pool.query(
      'SELECT id, slug, label, key_hash FROM keychain_printer_link WHERE key_hash IS NOT NULL',
    );
    let found = null;
    for (const r of rows) {
      const want = Buffer.from(r.key_hash);
      // No early break: compare against every candidate so the work done does
      // not depend on which row matches.
      if (want.length === got.length && crypto.timingSafeEqual(want, got)) found = r;
    }
    if (!found) return res.status(401).json({ error: 'This helper is not linked.' });
    req.printer = { id: found.id, slug: found.slug, label: found.label };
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
      'UPDATE keychain_printer_link SET last_seen_at = NOW(), printer = $1 WHERE id = $2',
      [JSON.stringify(printer), req.printer.id],
    );
    await expireStale();
    // `accepts` says what the helper can take right now: while it is watching a
    // print it still takes 'file' jobs. (Older helpers send ready: true.)
    const accepts = Array.isArray(req.body?.accepts)
      ? req.body.accepts.filter((m) => m === 'print' || m === 'file')
      : (req.body?.ready === true ? ['print'] : []);
    const canPrint = accepts.includes('print') && printer.reachable && !printer.busy;
    const modes = accepts.filter((m) => m === 'file' || canPrint);
    if (!modes.length) return res.json({ job: null });
    // Take a job aimed at this printer, or an untargeted one (queued before
    // multi-printer support, or by an older page). Claiming stamps this
    // printer on it, so the "already printing" checks have something to read
    // and a second agent will not also pick it up.
    const { rows } = await pool.query(
      `UPDATE keychain_print_jobs
          SET status = 'building', detail = 'Building the model on its helper…',
              printer_slug = $2, updated_at = NOW()
        WHERE id = (SELECT id FROM keychain_print_jobs j
                     WHERE j.status = 'queued' AND j.mode = ANY($1)
                       AND (j.printer_slug IS NULL OR j.printer_slug = $2)
                       AND (j.mode = 'file' OR NOT EXISTS (
                             SELECT 1 FROM keychain_print_jobs p
                              WHERE p.mode = 'print' AND p.status IN ('building', 'printing')
                                AND (p.printer_slug IS NULL OR p.printer_slug = $2)))
                     ORDER BY j.id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, name, qr_text, qr_rows, colors, mode, style, printer_slug`,
      [modes, req.printer.slug],
    );
    res.json({ job: rows[0] ?? null, printer: req.printer.slug });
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

// The helper sends back the zip it built. Raw bytes; only the newest
// KEEP_FILES zips are kept so the table does not grow without end.
helperRouter.post('/jobs/:id/file', express.raw({ type: 'application/zip', limit: '25mb' }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length < 4 || req.body.subarray(0, 2).toString() !== 'PK') {
      return res.status(400).json({ error: 'Expected a zip file.' });
    }
    const id = Number(req.params.id) || 0;
    const fileName = String(req.query.name || 'keychain.zip').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
    const { rows } = await pool.query(
      `UPDATE keychain_print_jobs SET file_zip = $2, file_name = $3, updated_at = NOW()
        WHERE id = $1 AND status IN ('building', 'printing') RETURNING id`,
      [id, req.body, fileName],
    );
    if (!rows.length) return res.status(409).json({ error: 'That job is not in progress.' });
    await pool.query(
      `UPDATE keychain_print_jobs SET file_zip = NULL
        WHERE file_zip IS NOT NULL
          AND id NOT IN (SELECT id FROM keychain_print_jobs WHERE file_zip IS NOT NULL ORDER BY id DESC LIMIT $1)`,
      [KEEP_FILES],
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
});
