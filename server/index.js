import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readdir, readFile } from 'fs/promises';
import pool from './db.js';

import { storeOgHandler } from './lib/storeOg.js';
import { isSpaRoute } from './lib/spaRoutes.js';
import cspReportRouter from './routes/cspReport.js';
import productsRouter from './routes/products.js';
import categoriesRouter from './routes/categories.js';
import quotesRouter from './routes/quotes.js';
import shopStatusRouter from './routes/shopStatus.js';
import authRouter from './routes/auth.js';
import eventsRouter from './routes/events.js';
import adminRouter from './routes/admin.js';
import adminUploadsRouter from './routes/adminUploads.js';
import designRouter from './routes/design.js';
import designsRouter from './routes/designs.js';
import paymentsRouter from './routes/payments.js';
import shippingRouter, { getClient as getShippingClient } from './routes/shipping.js';
import {createPostageRoute} from './routes/dahomeyPostage.js';
import invoicesRouter from './routes/invoices.js';
import blogRouter from './routes/blog.js';
import deepseekRouter from './routes/deepseek.js';
import gangsheetRouter from './routes/gangsheet.js';
import gangsheetStoreRouter from './routes/gangsheetStore.js';
import embroideryRouter from './routes/embroidery.js';
import { embroideryIntakeJson } from './lib/embroideryIntake.js';
import stitchEstimatorRouter from './routes/stitchEstimator.js';
import mockupsRouter from './routes/mockups.js';
import storesRouter from './routes/stores.js';
import storeShopRouter from './routes/storeShop.js';
import adminStorePayoutsRouter from './routes/adminStorePayouts.js';
import adminStoreOrdersRouter from './routes/adminStoreOrders.js';
import postOfficeRouter from './routes/postOffice.js';
import groupStoreAdminRouter from './routes/groupStoreAdmin.js';
import adminGroupStoresRouter from './routes/adminGroupStores.js';
import proRouter from './routes/pro.js';
import gleeworldProvisioningRouter from './routes/gleeworldProvisioning.js';
import localBusinessesRouter from './routes/localBusinesses.js';
import clientErrorsRouter from './routes/clientErrors.js';
import { adminRouter as customFontsAdminRouter, publicRouter as customFontsPublicRouter } from './routes/customFonts.js';
import campaignsRouter, { publicRouter as emailPublicRouter } from './routes/campaigns.js';
import giftSignupsAdminRouter, { publicRouter as giftSignupPublicRouter } from './routes/giftSignups.js';
import newslettersRouter from './routes/newsletters.js';
import shopPricingRouter, { adminRouter as shopPricingAdmin } from './routes/shopPricing.js';
import instantQuoteRouter, { adminRouter as instantQuotePricingAdminRouter } from './routes/instantQuote.js';
import favoritesRouter from './routes/favorites.js';
import heroSlidesRouter, { adminRouter as heroSlidesAdminRouter } from './routes/heroSlides.js';
import { adminRouter as prospectsAdminRouter } from './routes/prospects.js';
import reviewsRouter from './routes/reviews.js';
import addressRouter from './routes/address.js';
import newsletterRouter from './routes/newsletter.js';
import purchasingRouter from './routes/purchasing.js';
import jdsRouter from './routes/jds.js';
import jdsStoreRouter from './routes/jdsStore.js';
import cgcRouter from './routes/cgc.js';
import { backfillCgcCategories, backfillCgcSports } from './services/cgcCatalog.js';
import apcRouter from './routes/apc.js';
import rhinestoneRouter from './routes/rhinestone.js';
import lhtRouter from './routes/lht.js';
import shelfStockRouter from './routes/shelfStock.js';
import { seedApcDemoCatalog } from './services/apcCatalog.js';
import mailRouter, { inboundRouter as mailInboundRouter } from './routes/mail.js';
import quoteAgentRouter from './routes/quoteAgent.js';
import smsRouter, { publicRouter as smsInboundRouter } from './routes/sms.js';
import orderDetailRouter from './routes/orderDetail.js';
import pushRouter from './routes/push.js';
import keychainStoreRouter, { adminRouter as keychainOrdersAdminRouter } from './routes/keychainStore.js';
import { adminRouter as keychainPrinterAdminRouter, helperRouter as keychainHelperRouter } from './routes/keychainPrinter.js';
import { startMailSync } from './services/mailbox.js';
import sitemapRouter from './routes/sitemap.js';
import { startScheduler } from './services/scheduler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
//
// Two proxies sit in front of node, not one: Cloudflare (DNS moved there
// 2026-10-25) and then nginx, whose `proxy_set_header X-Forwarded-For
// $proxy_add_x_forwarded_for` APPENDS rather than replaces. So the chain
// Express walks is [socket 127.0.0.1, cloudflare-PoP, real client] and
// `trust proxy 1` handed back the Cloudflare PoP as req.ip — which means
// every per-IP rate limiter in this app was bucketing unrelated visitors
// together: simultaneously bypassable (rotate PoPs) and self-DoS-prone (one
// busy PoP exhausts the bucket for everyone behind it).
//
// If Cloudflare is ever taken out of the path, or nginx is changed to set
// X-Forwarded-For instead of appending to it, this has to come back to 1.
app.set('trust proxy', 2);
app.use(cors());

// Dedicated machine-to-machine route. Verify the signed bytes before parsing.
const dahomeyPostage = createPostageRoute(pool, { getShippingClient });
app.post('/api/dahomey/postage/v1', express.raw({ type: 'application/json', limit: '8kb', inflate: false }), dahomeyPostage.handle);

// Stripe webhook needs raw body - must come before json parser
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

// Same for the Resend inbound-email webhook: its Svix signature is computed
// over the raw bytes, so parsing and re-stringifying the JSON would break
// verification and reject every delivery.
app.use('/api/mail/inbound/resend', express.raw({ type: '*/*', limit: '5mb' }), mailInboundRouter);

/**
 * Mockup saves are far bigger than any other request and must be parsed
 * before the 10mb default below (body-parser marks the body parsed, so the
 * first matching parser wins).
 *
 * A Design Studio save carries base64 artwork inside design_elements —
 * measured at 7.5MB on real rows — plus a full base64 composite per printed
 * side. Front + back + two sleeves cleared 10mb and the studio reported only
 * "mockup save failed", with PayloadTooLargeError visible nowhere but the
 * server log. nginx already allows 250M on this vhost, so Express was the
 * only ceiling.
 */
app.use(['/api/admin/mockups', '/api/mockups'], express.json({ limit: '64mb' }));

// Parse embroidery attachments before the smaller default JSON parser.
app.post(['/api/embroidery/requests', '/api/admin/embroidery/requests'], embroideryIntakeJson);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Static files
app.use('/uploads', express.static(join(__dirname, 'uploads')));

// API routes
// Must be mounted before the global express.json(): CSP reports arrive as
// application/csp-report, which the default parser ignores.
app.use('/api/csp-report', cspReportRouter);

app.use('/api/products', productsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/quotes', quotesRouter);
app.use('/api/shop-status', shopStatusRouter); // Whole-shop closed switch (public read + admin)
app.use('/api/shop-pricing', shopPricingRouter);
app.use('/api/admin/shop-pricing', shopPricingAdmin);
app.use('/api/quote', instantQuoteRouter); // Instant Quote Calculator (singular path, distinct from /api/quotes)
app.use('/api/admin/instant-quote-pricing', instantQuotePricingAdminRouter); // Admin: edit pricing tables
app.use('/api/auth', authRouter);
app.use('/api/events', eventsRouter);
app.use('/api/admin/uploads', adminUploadsRouter); // Admin: browse/delete every file in Spaces
app.use('/api/admin', adminRouter);
app.use('/api/design', designRouter);
app.use('/api/designs', designsRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/shipping', shippingRouter);
app.use('/api/invoices', invoicesRouter);
app.use('/api/blog', blogRouter);
app.use('/api/deepseek', deepseekRouter);
app.use('/api/admin/gangsheets', gangsheetRouter);
app.use('/api/gangsheet-store', gangsheetStoreRouter);
app.use('/api/admin/stitch-estimator', stitchEstimatorRouter);
app.use('/api/admin', embroideryRouter);
// Second mount: the customer-facing embroidery quote routes
// (/embroidery/requests + status) live in the same router but must be
// reachable without the /admin prefix. The admin job routes inside carry
// their own authenticate+adminOnly guards, so the extra mount exposes
// nothing that isn't already per-route protected.
app.use('/api', embroideryRouter);
app.use('/api', mockupsRouter);
app.use('/api/stores', storesRouter);
app.use('/api/store-shop', storeShopRouter);
app.use('/api/admin/store-payouts', adminStorePayoutsRouter);
app.use('/api/admin/store-orders', adminStoreOrdersRouter);
app.use('/api/admin/post-office', postOfficeRouter);
app.use('/api/group-store-admin', groupStoreAdminRouter);
app.use('/api/admin/group-stores', adminGroupStoresRouter);
app.use('/api/pro', proRouter);
app.use('/api/gleeworld', gleeworldProvisioningRouter);
app.use('/api/local-businesses', localBusinessesRouter);
app.use('/api/reviews', reviewsRouter);
app.use('/api/address', addressRouter);
app.use('/api/newsletter', newsletterRouter);
app.use('/api/purchasing', purchasingRouter);
app.use('/api/jds', jdsRouter);
app.use('/api/jds-store', jdsStoreRouter); // JDS gifts & awards retail store (Stripe)
app.use('/api/cgc', cgcRouter); // Custom Gift Club sister-brand storefront
app.use('/api/apc', apcRouter); // All Print Club sister-brand storefront (4over)
app.use('/api/rhinestone', rhinestoneRouter); // Bling: StoneCut publish + pricing
app.use('/api/lht', lhtRouter); // Live Hard Truth sister-brand (leads + Truth Session)
app.use('/api/shelf-stock', shelfStockRouter); // What's physically on the shelf in Fairburn
app.use('/api/mail', mailRouter);
app.use('/api/admin/quote-agent', quoteAgentRouter); // daily inbound-quote triage queue
app.use('/api/sms', smsInboundRouter); // Twilio webhook (signature-checked, no JWT)
app.use('/api/sms', smsRouter);        // admin thread / inbox / send
app.use('/api/admin/order-detail', orderDetailRouter);
app.use('/api', sitemapRouter);
app.use('/api/client-errors', clientErrorsRouter);
app.use('/api/admin/custom-fonts', customFontsAdminRouter);
app.use('/api/custom-fonts', customFontsPublicRouter);
app.use('/api/admin/campaigns', campaignsRouter);
app.use('/api/admin/newsletters', newslettersRouter);
app.use('/api/email', emailPublicRouter);
app.use('/api/gift-signup', giftSignupPublicRouter);           // Christmas gift address collection (public form)
app.use('/api/admin/gift-signups', giftSignupsAdminRouter);    // Christmas gift list (admin review + CSV)
app.use('/api/favorites', favoritesRouter);
app.use('/api/hero-slides', heroSlidesRouter);
app.use('/api/admin/hero-slides', heroSlidesAdminRouter);
app.use('/api/admin/prospects', prospectsAdminRouter);
app.use('/api/push', pushRouter);
app.use('/api/admin/keychain-printer', keychainPrinterAdminRouter); // 3D-printed keychain page
app.use('/api/keychain-store', keychainStoreRouter);               // 2027 Thank You Gift keychain (store product)
app.use('/api/admin/keychain-orders', keychainOrdersAdminRouter);  // its orders
app.use('/api/keychain-helper', keychainHelperRouter);              // the shop Mac that drives the printer

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Public store pages: server-render per-store Open Graph tags so a shared
// store link previews as that store, not generic TShirt Brothers. nginx
// proxies /stores/ *document* requests here; static assets stay on nginx.
// Deeper paths (product, cart, admin) also resolve so the SPA boots over them.
app.get('/stores/:slug', storeOgHandler);
app.get('/stores/:slug/*', storeOgHandler);

// ── SPA fallback, with real 404s ──────────────────────────────────────────
//
// nginx used to end `location /` with `try_files $uri $uri/index.html
// /index.html`, so every unmatched path returned HTTP **200** and the
// prerendered homepage — canonical tag and all. Verified live: /wp-admin,
// /occasions/graduation and /shop/product/1002523 were each 200 with the same
// 268,118 bytes. That is an unbounded set of duplicate homepages for Google
// to crawl, and it also meant a typo'd link looked like a working page.
//
// nginx now falls through to Express (`try_files ... @spa`) instead, and this
// decides: a path the router can actually render gets the SPA shell at 200,
// anything else gets the prerendered 404 page at 404 with noindex. Known
// routes that ARE prerendered never reach here — nginx still serves those
// straight off disk.
const DIST = join(__dirname, '..', 'client', 'dist');

app.get('*', async (req, res, next) => {
  // Anything that looks like an API call has already missed every router
  // above, so it is a genuine 404 and should stay JSON rather than suddenly
  // returning HTML to a fetch().
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }

  const known = isSpaRoute(req.path);
  const file = join(DIST, known ? 'index.html' : '404.html');

  res.status(known ? 200 : 404);
  // The whole point is to stop these being indexed as homepage copies.
  if (!known) res.set('X-Robots-Tag', 'noindex, nofollow');
  // index.html is rebuilt with a new asset hash on every deploy, so a cached
  // shell 404s on its own script tags (the white-screen incident of
  // 2026-10-07). nginx sets this for the files it serves; set it here too.
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');

  res.sendFile(file, (err) => {
    if (!err) return;
    // A missing 404.html (an old build, or prerender having failed) must not
    // turn into a 500. Fall back to a plain-text 404.
    if (!res.headersSent) {
      res.status(known ? 200 : 404).type('text/plain')
        .send(known ? 'Loading…' : 'Not found');
    }
    console.warn(`[spa] could not send ${file}: ${err.message}`);
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);

  const statusCode = err.statusCode || 500;
  const message = process.env.NODE_ENV === 'production'
    ? 'Internal server error'
    : err.message;

  res.status(statusCode).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`T-Shirt Brothers API running on port ${PORT}`);
  runBootMigrations()
    .then(() => backfillCgcCategories()
      .catch((err) => console.error('[cgc] category backfill failed:', err)))
    .then(() => backfillCgcSports()
      .catch((err) => console.error('[cgc] sport backfill failed:', err)))
    .then(() => seedApcDemoCatalog()
      .catch((err) => console.error('[apc] demo catalog seed failed:', err)))
    .then(() => startMailSync())
    .catch((err) => {
      console.error('[migrations] fatal:', err);
    });
  setInterval(dahomeyPostage.tick, 30000).unref();
  startScheduler();
});

// Apply every SQL file in ./migrations on boot. All migrations use
// IF NOT EXISTS / ADD COLUMN IF NOT EXISTS so repeated runs are safe.
//
// We also keep a schema_migrations table so we never re-run a file that
// already succeeded (or that failed with a benign "must be owner" error
// because the schema change is already present in the DB).
async function runBootMigrations() {
  const dir = join(__dirname, 'migrations');
  let files;
  try {
    files = await readdir(dir);
  } catch {
    console.log('[migrations] no migrations directory, skipping');
    return;
  }

  // Ensure the tracking table exists. If we can't create it (no privs),
  // we just fall back to running every migration every boot.
  let haveTrackingTable = false;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    haveTrackingTable = true;
  } catch (err) {
    console.warn('[migrations] no schema_migrations table:', err.message);
  }

  let applied = new Set();
  if (haveTrackingTable) {
    try {
      const { rows } = await pool.query('SELECT filename FROM schema_migrations');
      applied = new Set(rows.map((r) => r.filename));
    } catch { /* ignore */ }
  }

  const sqlFiles = files.filter((f) => f.endsWith('.sql')).sort();
  for (const file of sqlFiles) {
    if (applied.has(file)) continue;
    try {
      const sql = await readFile(join(dir, file), 'utf-8');
      await pool.query(sql);
      console.log(`[migrations] applied ${file}`);
      if (haveTrackingTable) {
        await pool.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
          [file]
        );
      }
    } catch (err) {
      const benign = /must be owner of/i.test(err.message || '');
      console.error(`[migrations] ${file} failed:`, err.message);
      // If the error is just "not the owner" it means the schema change is
      // already present (another role applied it). Record the file so we
      // don't keep retrying and spamming logs every boot.
      if (benign && haveTrackingTable) {
        try {
          await pool.query(
            'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
            [file]
          );
        } catch { /* ignore */ }
      }
    }
  }
}

export default app;
