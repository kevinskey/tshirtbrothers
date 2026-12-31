// A base rate alone cannot represent a sheet minimum or a job-specific
// price. Build the public totals with the same calculation used at checkout.
import { quote, SPEEDS as tiers } from './shopPricing.js';

export function sheetLength(settings, value) {
  // Accept the old numeric-string payload, but never coerce a boolean,
  // array, negative quantity, or fractional length into a billable foot.
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const ft = Number(value);
  return Number.isInteger(ft) && ft >= settings.min_ft && ft <= settings.max_ft ? ft : null;
}

export function sheetTotalCents(pricing, widthIn, ft, speed) {
  if (![12, 22, 34].includes(widthIn) || !tiers.includes(speed) || !Number.isInteger(ft) || ft < 1) return null;
  const result = quote(pricing, { service: `g${widthIn}`, quantity: ft, speed });
  if (result.quoteRequired || !Number.isSafeInteger(result.totalCents) || result.totalCents <= 0) return null;
  return result.totalCents;
}

// Keep the base rate fields for older clients and the marketing fact checker.
// Never serialize the pricing object or the detailed internal quote.
export function publicRoll(pricing, settings, width) {
  const { rates } = pricing.services[`g${width.in}`];
  const totals = {};
  for (let ft = settings.min_ft; ft <= settings.max_ft; ft++) {
    totals[ft] = Object.fromEntries(tiers.map(tier => [tier, sheetTotalCents(pricing, width.in, ft, tier)]));
  }
  return {
    quote_only: !Object.values(totals).some(row => Object.values(row).some(c => c !== null)),
    in: width.in,
    px: width.px,
    rates: Object.fromEntries(tiers.map((tier, i) => [tier, Math.round(rates[i] * 100)])),
    totals,
  };
}

export async function readSheetSettings(db) {
  const { rows } = await db.query('SELECT * FROM gang_sheet_store_settings WHERE id = 1');
  if (!rows[0]) throw new Error('gang_sheet_store_settings row missing — run gang_sheet_store_v1.sql');
  return rows[0];
}

// A repeat grid for one design. Leave the builder's 0.1" gap and edge
// padding. Continuous rows can cross a foot boundary, even for tall art.
export function estimateSheet(pricing, settings, quantity, width, height, speed) {
  if (!settings[speed + '_active']) return {error: 'Confirm this turnaround in DTF settings before quoting.'};
  // Prefer the existing 22″ layout. Only re-pack loose graphics onto the
  // in-house roll, never a saved sheet or a customer-uploaded layout.
  const wide = estimateOnRoll(pricing, settings, quantity, width, height, speed, 22);
  if (!wide.error || !settings.width_12_active) return wide;
  return estimateOnRoll(pricing, settings, quantity, width, height, speed, 12);
}

function estimateOnRoll(pricing, settings, quantity, width, height, speed, rollWidth) {
  const gap = 0.1, edge = 0.1;
  const across = Math.floor((rollWidth - 2 * edge + gap) / (width + gap) + 1e-9);
  if (across < 1) return { error: 'This graphic needs a wider roll. Check available widths and margins in the builder.' };
  const rows = Math.ceil(quantity / across);
  const length = 2 * edge + rows * height + (rows - 1) * gap;
  const ft = Math.max(settings.min_ft, Math.ceil(length / 12 - 1e-9));
  if (!sheetLength(settings, ft) || ft > 20) return { error: 'This layout needs a custom sheet quote. Check the length in the builder.' };
  const cents = sheetTotalCents(pricing, rollWidth, ft, speed);
  if (cents === null) return {error: 'Confirm roll availability and pricing in Shop Pricing before quoting.'};
  const rowsPerFoot = Math.floor((12 - 2 * edge + gap) / (height + gap) + 1e-9);
  return {
    roll_width_in: rollWidth, graphic_width_in: width, graphic_height_in: height,
    copies_across: across, rows_needed: rows,
    rows_per_foot: rowsPerFoot, copies_per_foot: across * rowsPerFoot,
    feet_needed: ft, pricing_tier: speed, is_rush: speed !== 'standard',
    rate_per_foot: Math.round(cents / ft) / 100, subtotal: cents / 100,
  };
}
