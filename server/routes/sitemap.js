// Dynamic sitemap.xml. Single source of truth for every public URL the
// site exposes — static marketing pages, city +
// vertical landing pages, and the blog posts table. Replaces the
// previous hand-maintained client/public/sitemap.xml, which drifted
// (was missing /local-businesses and had no <lastmod> dates).
//
// Mounted at /api/sitemap.xml and proxied from /sitemap.xml in nginx
// so the canonical URL the search engines already know keeps working
// without a robots.txt change.

import { Router } from 'express';
import pool from '../db.js';

const router = Router();

const DOMAIN = process.env.DOMAIN || 'https://tshirtbrothers.com';

// Static page list. <changefreq> and <priority> are advisory — Google
// largely ignores them now, but Bing and other crawlers still honor
// them. <lastmod> falls back to "today" because we genuinely don't
// know when a static page was last meaningfully changed.
const STATIC_PAGES = [
  { path: '/',                  priority: '1.0', changefreq: 'weekly',  isHomepage: true },
  { path: '/es',                priority: '0.9', changefreq: 'weekly',  isHomepage: true },
  { path: '/shop',              priority: '0.9', changefreq: 'daily'  },
  { path: '/services',          priority: '0.8', changefreq: 'monthly'},
  { path: '/about',             priority: '0.7', changefreq: 'monthly'},
  { path: '/faq',               priority: '0.7', changefreq: 'monthly'},
  { path: '/privacy',           priority: '0.3', changefreq: 'yearly' },
  { path: '/terms',             priority: '0.3', changefreq: 'yearly' },
  { path: '/gifts',             priority: '0.7', changefreq: 'weekly' },
  { path: '/design',            priority: '0.8', changefreq: 'weekly' },
  { path: '/quote',             priority: '0.8', changefreq: 'monthly'},
  { path: '/pricing',            priority: '0.9', changefreq: 'weekly' },
  { path: '/dtf',               priority: '0.8', changefreq: 'weekly' },
  // Commercial-intent DTF landing page. /dtf is the ordering tool; this is
  // the page that answers "dtf transfers atlanta".
  { path: '/dtf-transfers-atlanta', priority: '0.9', changefreq: 'monthly'},
  { path: '/blog',              priority: '0.8', changefreq: 'weekly' },
  { path: '/brands',            priority: '0.7', changefreq: 'weekly' },
  { path: '/drinkware',         priority: '0.7', changefreq: 'monthly'},
  { path: '/awards',            priority: '0.7', changefreq: 'monthly'},
  { path: '/local-businesses',  priority: '0.7', changefreq: 'monthly'},
  { path: '/webstores',           priority: '0.8', changefreq: 'monthly'},
  { path: '/webstores/business',  priority: '0.8', changefreq: 'monthly'},
  { path: '/pro',                 priority: '0.8', changefreq: 'monthly'},
  { path: '/holiday-cards',       priority: '0.8', changefreq: 'monthly'},
  // Seasonal: the 2026 customer gift mail-out. Listed so the prerender
  // picks it up (prerender reads this list); retire after Christmas.
  { path: '/christmas-gift',      priority: '0.6', changefreq: 'weekly' },
  // /spiritwear renders the same page but canonicalizes to /bling, so only
  // /bling belongs in the sitemap.
  { path: '/bling',               priority: '0.8', changefreq: 'weekly' },

  // Real public pages that were never in this list, so prerender.mjs (which
  // takes its route list from here) never built them — and because nginx fell
  // back to /index.html for anything it couldn't find on disk, they were
  // served the prerendered HOMEPAGE, canonical tag included. /embroidery is a
  // money page with the $25 digitizing engine behind it; /gift-club is the
  // whole Custom Gift Club storefront.
  { path: '/embroidery',          priority: '0.8', changefreq: 'monthly'},
  { path: '/sale',                priority: '0.7', changefreq: 'weekly' },
  // sitemap: false — still listed so prerender.mjs (which scrapes paths from
  // this array) keeps building them; removing an entry outright would stop
  // the build and nginx would serve that URL the homepage. Excluded from the
  // XML because /instant-quote canonicalises to /quote, and the other two sit
  // behind the Design Studio auth gate, so their prerender captures AuthPage
  // (noindex, canonical → /auth, which robots.txt disallows).
  { path: '/instant-quote',       priority: '0.7', changefreq: 'monthly', sitemap: false },
  { path: '/gangsheets',          priority: '0.7', changefreq: 'monthly', sitemap: false },
  { path: '/stitch-estimator',    priority: '0.5', changefreq: 'monthly', sitemap: false },

  // Custom Gift Club. On this host the sub-app mounts at /gift-club/*, so its
  // pages live under that prefix — NOT at /occasions/:slug, which is where
  // they sit only on a dedicated CGC host.
  { path: '/gift-club',                           priority: '0.8', changefreq: 'weekly' },
  { path: '/gift-club/shop',                      priority: '0.8', changefreq: 'daily' },
  { path: '/gift-club/quote',                     priority: '0.6', changefreq: 'monthly'},
  { path: '/gift-club/business',                  priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/holiday',                   priority: '0.7', changefreq: 'weekly' },
  { path: '/gift-club/occasions/birthday',              priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/wedding-anniversary',   priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/graduation',            priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/retirement',            priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/awards-recognition',    priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/holiday',               priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/housewarming',          priority: '0.7', changefreq: 'monthly'},
  { path: '/gift-club/occasions/sports-fan-gifts',      priority: '0.7', changefreq: 'monthly'},
];

// Mirror of client/src/data/cityLandings.ts and verticalLandings.ts.
// Duplicated here on purpose: pulling those TS files into Node would
// pin the route generator to the client's TS toolchain. If a slug
// changes there, also change it here.
const CITY_SLUGS = [
  'atlanta', 'fairburn', 'tyrone', 'peachtree-city',
  'fayetteville', 'newnan', 'college-park', 'union-city',
];
const VERTICAL_SLUGS = [
  'churches', 'family-reunions', 'teams', 'schools',
  'businesses', 'greek-life', 'fundraisers', 'birthdays',
  // Added 2026-10-23. These must also exist in
  // client/src/data/verticalLandings.ts — a slug listed here but not
  // there renders a redirect to /, which would put a soft-404 in the
  // sitemap and get the prerenderer to bake the homepage into it.
  'rush-orders', 'hbcu-homecoming', 'embroidered-polos', 'small-orders',
];

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function urlEntry({ loc, lastmod, changefreq, priority, alternates }) {
  const lines = [`  <url>`];
  lines.push(`    <loc>${xmlEscape(loc)}</loc>`);
  if (lastmod) lines.push(`    <lastmod>${lastmod}</lastmod>`);
  if (changefreq) lines.push(`    <changefreq>${changefreq}</changefreq>`);
  if (priority) lines.push(`    <priority>${priority}</priority>`);
  if (alternates) {
    for (const a of alternates) {
      lines.push(`    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${xmlEscape(a.href)}" />`);
    }
  }
  lines.push(`  </url>`);
  return lines.join('\n');
}

async function buildSitemap() {
  const today = new Date().toISOString().slice(0, 10);

  // Pull published blog posts with their last edit date for accurate
  // <lastmod>. Ordering doesn't matter for sitemap semantics but
  // keeping it deterministic helps when diffing the output by hand.
  const { rows: posts } = await pool.query(
    `SELECT slug, COALESCE(updated_at, published_at, created_at)::date AS lastmod
       FROM blog_posts
       WHERE status = 'published'
       ORDER BY slug`,
  );

  const entries = [];

  for (const page of STATIC_PAGES) {
    if (page.sitemap === false) continue;
    const loc = `${DOMAIN}${page.path}`;
    entries.push(urlEntry({
      loc,
      lastmod: today,
      changefreq: page.changefreq,
      priority: page.priority,
      alternates: page.isHomepage ? [
        { hreflang: 'en',         href: `${DOMAIN}/` },
        { hreflang: 'es',         href: `${DOMAIN}/es` },
        { hreflang: 'x-default',  href: `${DOMAIN}/` },
      ] : null,
    }));
  }

  // Shop category filters are NOT listed: each canonicalises to /shop (same
  // catalog, re-sorted), and advertising them produced "sitemap contains
  // non-canonical URLs". They stay reachable via the on-page filter links.

  for (const slug of VERTICAL_SLUGS) {
    entries.push(urlEntry({
      loc: `${DOMAIN}/shirts-for/${slug}`,
      lastmod: today,
      changefreq: 'monthly',
      priority: '0.8',
    }));
  }

  for (const slug of CITY_SLUGS) {
    entries.push(urlEntry({
      loc: `${DOMAIN}/custom-shirts/${slug}`,
      lastmod: today,
      changefreq: 'monthly',
      priority: '0.8',
    }));
  }

  for (const post of posts) {
    entries.push(urlEntry({
      loc: `${DOMAIN}/blog/${post.slug}`,
      lastmod: post.lastmod instanceof Date
        ? post.lastmod.toISOString().slice(0, 10)
        : String(post.lastmod),
      changefreq: 'monthly',
      priority: '0.6',
    }));
  }

  // Group storefronts — every active group store gets its own URL so
  // the prerenderer bakes per-store Open Graph tags into static HTML.
  // Without this a link preview to /stores/<slug> shows the generic
  // TSB share card.
  try {
    const { rows: groupStores } = await pool.query(
      `SELECT slug, GREATEST(
                stores.created_at,
                -- store_products has published_at, not created_at. The
                -- unqualified created_at here silently bound to the OUTER
                -- stores.created_at, turning the whole query into an
                -- aggregate and erroring on slug. Qualify everything.
                (SELECT MAX(sp.published_at) FROM store_products sp WHERE sp.store_id = stores.id),
                (SELECT MAX(so.created_at)   FROM store_orders   so WHERE so.store_id = stores.id)
              )::date AS lastmod
         FROM stores
        WHERE store_type = 'group' AND status = 'active'
        ORDER BY slug`,
    );
    // Directory page (only if we have at least one active store)
    if (groupStores.length > 0) {
      entries.push(urlEntry({
        loc: `${DOMAIN}/stores`,
        lastmod: today,
        changefreq: 'weekly',
        priority: '0.7',
      }));
    }
    for (const s of groupStores) {
      entries.push(urlEntry({
        loc: `${DOMAIN}/stores/${s.slug}`,
        lastmod: s.lastmod instanceof Date
          ? s.lastmod.toISOString().slice(0, 10)
          : String(s.lastmod ?? today),
        changefreq: 'weekly',
        priority: '0.8',
      }));
    }
  } catch (err) {
    console.error('[sitemap] group stores enumeration failed:', err.message);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml"
>
${entries.join('\n')}
</urlset>
`;
}

// In-memory cache so the DB lookup happens at most once per hour even
// if a crawler hammers the endpoint. Cheap to bust by restarting pm2
// (e.g. after publishing a new blog post if you don't want to wait).
let cached = null;
let cachedAt = 0;
const CACHE_MS = 60 * 60 * 1000;

router.get('/sitemap.xml', async (_req, res, next) => {
  try {
    const now = Date.now();
    if (!cached || now - cachedAt > CACHE_MS) {
      cached = await buildSitemap();
      cachedAt = now;
    }
    res
      .set('Content-Type', 'application/xml; charset=utf-8')
      .set('Cache-Control', 'public, max-age=3600')
      .send(cached);
  } catch (err) {
    next(err);
  }
});

export default router;
