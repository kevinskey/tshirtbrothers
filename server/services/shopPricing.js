import pool from '../db.js';
import { upgradeSupplierConfig } from '../lib/kolorMatrix.js';
import { DEFAULT_PRICING } from '../lib/shopPricingDefaults.js';
import { validatePricing, PricingInputError } from '../lib/shopPricing.js';

export async function readPricing(db = pool) {
  const {rows} = await db.query('SELECT version, config FROM shop_pricing_versions ORDER BY version DESC LIMIT 1');
  if (!rows.length) return {version: 0, config: structuredClone(DEFAULT_PRICING)};
  return {version: rows[0].version, config: validatePricing(upgradeSupplierConfig(rows[0].config))};
}
// No process-local cache: checkout must see a save made on another worker.
export async function loadPricing(db = pool) {
  return (await readPricing(db)).config;
}
export async function savePricing(version, config, actor, db = pool) {
  if (!Number.isInteger(version) || version < 0 || version > 2147483646) throw new PricingInputError('Invalid pricing version.');
  validatePricing(config);
  const {rows} = await db.query(
    `INSERT INTO shop_pricing_versions (version,config,changed_by)
     SELECT $1::int + 1, $2::jsonb, $3
     WHERE COALESCE((SELECT max(version) FROM shop_pricing_versions),0) = $1
     ON CONFLICT (version) DO NOTHING RETURNING version,config`,
    [version, JSON.stringify(config), String(actor)]);
  return rows[0] ?? null;
}
