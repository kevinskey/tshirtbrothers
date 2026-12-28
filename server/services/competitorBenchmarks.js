// Competitor price benchmarks — how TSB's number compares to the market.
//
// WHY A WEEKLY CACHE AND NOT A LOOKUP PER QUOTE (Doc, 2026-12-28):
// a per-request scrape is slow at the moment a customer is waiting, costs
// money on every inbound email, and hammers competitor sites once per lead.
// A weekly run over a fixed basket is cheap, instant at quote time, and
// accumulates a TREND — "we were $1.10 under Custom Ink in November and
// we're $0.40 over now" is the thing that actually changes pricing
// decisions, and a spot lookup can never tell you that.
//
// WHAT IS AND ISN'T COMPARABLE: competitors publish an anchor price at one
// quantity for one garment ("$10.41 each for 50 items"), not a full curve.
// So compareToMarket() only reports a competitor when its benchmark is for
// the same method at a quantity within QTY_TOLERANCE of ours, and says
// "no comparable benchmark" otherwise. It never extrapolates one
// competitor's 50-piece price into a 250-piece comparison — an invented
// number here would end up in a customer-facing email.

import pool from '../db.js';

// Per-garment anchor pages. Each entry is one (competitor, spec) cell of the
// basket. `quantity` is the quantity the page quotes at, NOT a quantity we
// choose — it's whatever that site advertises against, recorded as-is.
//
// Only pages that publish a price as text are listed. Custom Ink and
// Vistaprint price inside an interactive configurator rather than on the
// page, so their rows come in as `source='manual'` from a periodic survey
// (see MANUAL_SEED below) — the collector does not pretend to read them.
const SOURCES = [
  {
    competitor: 'RushOrderTees',
    url: 'https://www.rushordertees.com/catalog/rt/classic-tee/',
    method: 'Screen Print',
    garment: 'T-shirt',
    garmentNote: 'RushOrderTees Classic Tee',
    colors: 1,
    locations: 1,
    quantity: 50,
  },
  {
    competitor: 'RushOrderTees',
    url: 'https://www.rushordertees.com/catalog/port-company/core-cotton-tee/',
    method: 'Screen Print',
    garment: 'T-shirt',
    garmentNote: 'Port & Company Core Cotton Tee',
    colors: 1,
    locations: 1,
    quantity: 50,
  },
  {
    competitor: 'RushOrderTees',
    url: 'https://www.rushordertees.com/catalog/comfort-colors/heavy-weight-t-shirt/',
    method: 'Screen Print',
    garment: 'T-shirt (Ultra)',
    garmentNote: 'Comfort Colors Heavyweight — matches our Ultra tier',
    colors: 1,
    locations: 1,
    quantity: 50,
  },
  {
    competitor: 'RushOrderTees',
    url: 'https://www.rushordertees.com/catalog/next-level/cvc-crew-neck-t-shirt/',
    method: 'Screen Print',
    garment: 'T-shirt (Premium)',
    garmentNote: 'Next Level CVC — matches our Premium tier',
    colors: 1,
    locations: 1,
    quantity: 50,
  },
  {
    competitor: 'Printful',
    url: 'https://www.printful.com/custom/mens/t-shirts',
    method: 'DTG',
    garment: 'T-shirt',
    garmentNote: 'Printful DTG, lowest listed tee',
    colors: 0, // full colour; colour count is meaningless for DTG
    locations: 1,
    quantity: 1, // print-on-demand — per-unit, no quantity break
  },
];

// Competitors whose price only exists behind a configurator. Listed so the
// panel can show "survey due" rather than silently omitting them.
export const SURVEY_ONLY = ['Custom Ink', 'Vistaprint', '4imprint'];

// A quantity benchmark is comparable to ours when it's within this ratio.
// 0.5–2x: a 50-piece anchor may stand in for 35 or 90, never for 250.
const QTY_TOLERANCE = 2;

// How stale a benchmark may be before the comparison is labelled as such.
const STALE_DAYS = 45;

function specKey({ method, garment, colors, locations, quantity }) {
  return `${method}:${garment}:${colors}c:${locations}loc:${quantity}`;
}

/* ---------------------------------------------------------------------------
 * Collection. Firecrawl renders these pages (they're JS-heavy) and returns
 * markdown; we regex the advertised price out of it. No key configured =>
 * the whole run no-ops, which is why compareToMarket() has to cope with an
 * empty table rather than assuming a row exists.
 * ------------------------------------------------------------------------- */

async function scrapeMarkdown(url) {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) return null;
  const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, formats: ['markdown'], onlyMainContent: true }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Firecrawl ${res.status} for ${url}`);
  const json = await res.json();
  return json?.data?.markdown || null;
}

// "$10.41 each for 50 items" / "$11.78 for 50 units" / a bare "$9.44".
// Ordered most-specific first: a page carries many dollar figures, and the
// qty-qualified one is the only trustworthy reading. The bare-price fallback
// is ONLY used for per-unit sources (quantity === 1, i.e. print-on-demand),
// because on a bulk page a bare "$" is as likely to be a setup fee or an
// unrelated product as the price we want.
export function extractPrice(markdown, { quantity }) {
  if (!markdown) return null;
  const qtyPattern = new RegExp(
    String.raw`\$\s*(\d+(?:\.\d{1,2})?)\s*(?:each|ea\.?)?\s*for\s+${quantity}\s*(?:items?|units?|pieces?|pcs?)`,
    'i',
  );
  const m = markdown.match(qtyPattern);
  if (m) return Number(m[1]);

  if (quantity === 1) {
    const prices = [...markdown.matchAll(/\$\s*(\d+\.\d{2})\b/g)]
      .map((x) => Number(x[1]))
      .filter((n) => n >= 3 && n <= 200); // discard cents-level add-ons and outliers
    if (prices.length) return Math.min(...prices);
  }
  return null;
}

/**
 * Refresh the basket. Returns {captured, failed, skipped}.
 * Failures are per-source: one dead page must not lose the other rows.
 */
export async function runCompetitorBenchmarkRun() {
  if (!process.env.FIRECRAWL_API_KEY) {
    console.log('[benchmarks] FIRECRAWL_API_KEY not set — skipping live run (manual rows still serve comparisons)');
    return { captured: 0, failed: 0, skipped: SOURCES.length };
  }

  let captured = 0;
  let failed = 0;
  for (const src of SOURCES) {
    try {
      const markdown = await scrapeMarkdown(src.url);
      const unit = extractPrice(markdown, src);
      if (!(unit > 0)) {
        // A page that rendered but whose price we couldn't find is a layout
        // change, not a transient error — say so loudly, because a silent
        // miss here degrades into "no comparison available" forever.
        console.warn(`[benchmarks] no price found on ${src.url} (layout change?)`);
        failed += 1;
        continue;
      }
      await pool.query(
        `INSERT INTO competitor_price_benchmarks
           (competitor, spec_key, method, garment, colors, locations, quantity,
            unit_price, total_price, source_url, source, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'live',$11)`,
        [
          src.competitor, specKey(src), src.method, src.garment, src.colors,
          src.locations, src.quantity, unit, Number((unit * src.quantity).toFixed(2)),
          src.url, src.garmentNote || null,
        ],
      );
      captured += 1;
    } catch (err) {
      console.error(`[benchmarks] ${src.competitor} ${src.url} failed:`, err.message);
      failed += 1;
    }
  }
  console.log(`[benchmarks] run complete: ${captured} captured, ${failed} failed`);
  return { captured, failed, skipped: 0 };
}

/* ---------------------------------------------------------------------------
 * Comparison.
 * ------------------------------------------------------------------------- */

/**
 * Latest benchmark per competitor for a given method, near a quantity.
 * One row per competitor (its most recent comparable capture).
 */
export async function latestBenchmarks({ method, quantity }) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (competitor, garment)
            competitor, garment, method, colors, locations, quantity,
            unit_price, total_price, source_url, source, notes, captured_at
       FROM competitor_price_benchmarks
      WHERE method = $1
        AND quantity BETWEEN $2 AND $3
        AND unit_price IS NOT NULL
      ORDER BY competitor, garment, captured_at DESC`,
    [method, Math.ceil(quantity / QTY_TOLERANCE), Math.floor(quantity * QTY_TOLERANCE)],
  );
  return rows;
}

/**
 * Compare our per-shirt price to the market.
 *
 * `tsbUnit` is OUR customer-facing per-garment price for this job.
 * Returns a shape safe to render in both the admin panel and (when Doc turns
 * it on) a customer email — every row carries the date and the page it came
 * from, because a price claim without an as-of date isn't defensible.
 */
export async function compareToMarket({ method, quantity, tsbUnit }) {
  if (!(tsbUnit > 0) || !(quantity > 0) || !method) {
    return { available: false, reason: 'Not enough information to compare' };
  }
  let rows;
  try {
    rows = await latestBenchmarks({ method, quantity });
  } catch (err) {
    console.error('[benchmarks] comparison lookup failed:', err.message);
    return { available: false, reason: 'Benchmark lookup failed' };
  }
  if (!rows.length) {
    return {
      available: false,
      reason: `No comparable ${method} benchmark near ${quantity} pieces`,
      survey_due: SURVEY_ONLY,
    };
  }

  const now = Date.now();
  const entries = rows.map((r) => {
    const unit = Number(r.unit_price);
    const ageDays = Math.round((now - new Date(r.captured_at).getTime()) / 86_400_000);
    return {
      competitor: r.competitor,
      garment: r.garment,
      note: r.notes,
      their_unit: unit,
      their_quantity: r.quantity,
      // Positive = we're cheaper by this much per shirt.
      delta_unit: Number((unit - tsbUnit).toFixed(2)),
      delta_pct: Number((((unit - tsbUnit) / unit) * 100).toFixed(1)),
      // An anchor at a different quantity is still worth showing, but the
      // reader has to know it isn't apples to apples.
      same_quantity: r.quantity === quantity,
      source: r.source,
      source_url: r.source_url,
      captured_at: r.captured_at,
      stale: ageDays > STALE_DAYS,
      age_days: ageDays,
    };
  });

  const cheaperThan = entries.filter((e) => e.delta_unit > 0).length;
  const cheapest = Math.min(...entries.map((e) => e.their_unit));
  return {
    available: true,
    method,
    quantity,
    tsb_unit: Number(tsbUnit.toFixed(2)),
    entries,
    cheaper_than: cheaperThan,
    of_total: entries.length,
    // Market-position verdict for the internal view.
    verdict:
      cheaperThan === entries.length ? 'under_all'
        : cheaperThan === 0 ? 'over_all'
          : 'mixed',
    best_competitor_unit: cheapest,
    // How far we sit from the cheapest competitor we know about.
    gap_to_cheapest: Number((cheapest - tsbUnit).toFixed(2)),
    any_stale: entries.some((e) => e.stale),
    survey_due: SURVEY_ONLY,
  };
}

/** Market-position rollup for the admin dashboard, independent of any quote. */
export async function marketPositionSummary() {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (competitor, spec_key)
            competitor, spec_key, method, garment, quantity, unit_price,
            source, source_url, captured_at
       FROM competitor_price_benchmarks
      WHERE unit_price IS NOT NULL
      ORDER BY competitor, spec_key, captured_at DESC`,
  );
  return rows;
}
