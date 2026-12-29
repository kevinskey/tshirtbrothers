// Backfill colors + sizes (+ price where missing) from ONE bulk S&S call.
//
// Replaces the per-style loop that backfill-prices.js / the catalog sync use:
// that needs ~6200 requests, S&S answers most with 429, and the emptiness it
// returned is what left colors and sizes blank on ~96% of `products`. The
// unfiltered /v2/products/ call returns every SKU for every style in one
// ~37MB response, so the whole catalog costs a single request.
//
// Only ever FILLS blanks. A style that comes back from S&S with no rows is
// absent from the map and is left alone — it is unknown, not empty. Nothing
// here overwrites a value the table already has.
//
//   node scripts/backfill-sku-data.js            # apply
//   node scripts/backfill-sku-data.js --dry-run  # report, change nothing

import './load-env.js';
import pkg from 'pg';
import { fetchAllStyleSkuData } from '../services/ssActivewear.js';

const { Pool } = pkg;
const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});

const DRY_RUN = process.argv.includes('--dry-run');
const TAG = '[backfill-sku-data]';

const isBlank = (v) => v == null || (Array.isArray(v) && v.length === 0);

async function main() {
  const { rows } = await pool.query(
    `SELECT id, ss_id, name, colors, sizes, base_price FROM products
      WHERE ss_id IS NOT NULL
        AND (colors IS NULL OR colors::text = '[]'
          OR sizes  IS NULL OR sizes::text  = '[]'
          OR base_price IS NULL OR base_price <= 0)
      ORDER BY id`
  );
  console.log(`${TAG} ${rows.length} products missing colors, sizes or price`);
  if (rows.length === 0) { await pool.end(); return; }

  console.log(`${TAG} fetching the whole catalog in one call (~37MB, ~35s)…`);
  const t0 = Date.now();
  const byStyle = await fetchAllStyleSkuData();
  console.log(`${TAG} got ${byStyle.size} styles in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  let colorsFilled = 0;
  let sizesFilled = 0;
  let pricesFilled = 0;
  let notInFeed = 0;
  let nothingToFill = 0;

  for (const p of rows) {
    const sku = byStyle.get(String(p.ss_id));
    if (!sku) { notInFeed++; continue; }

    const sets = [];
    const vals = [];

    if (isBlank(p.colors) && sku.colors.length > 0) {
      vals.push(JSON.stringify(sku.colors));
      sets.push(`colors = $${vals.length}::jsonb`);
      colorsFilled++;
    }
    if (isBlank(p.sizes) && sku.sizes.length > 0) {
      vals.push(JSON.stringify(sku.sizes));
      sets.push(`sizes = $${vals.length}::jsonb`);
      sizesFilled++;
    }
    const priceBlank = p.base_price == null || Number(p.base_price) <= 0;
    if (priceBlank && sku.customer_price != null && sku.customer_price > 0) {
      vals.push(sku.customer_price);
      sets.push(`base_price = $${vals.length}`);
      pricesFilled++;
    }

    if (sets.length === 0) { nothingToFill++; continue; }

    if (!DRY_RUN) {
      vals.push(p.id);
      await pool.query(
        `UPDATE products SET ${sets.join(', ')}, last_synced = NOW() WHERE id = $${vals.length}`,
        vals
      );
    }
  }

  console.log(
    `${TAG} ${DRY_RUN ? 'WOULD FILL' : 'DONE'}  ` +
    `colors=${colorsFilled} sizes=${sizesFilled} prices=${pricesFilled}  ` +
    `(not in S&S feed=${notInFeed}, feed had nothing to add=${nothingToFill})`
  );
  if (DRY_RUN) console.log(`${TAG} dry run — nothing was written`);
  await pool.end();
}

main().catch((e) => {
  console.error(`${TAG} fatal:`, e);
  process.exit(1);
});
