// Prices, weights and the free-gift rule for the 2027 Thank You Gift keychain.
//
// The rule (Kevin, 2027-01-01): anyone who bought anything from TSB before
// 2027 gets ONE tap keychain free, once. Every other one is $15 with the tap
// tag, $50 with the AirTag. The AirTag only fits the thick 2027 tag.

export const KEYCHAIN_PRICES = { tap: 1500, airtag: 5000 };
export const KEYCHAIN_MAX_QTY = 20;

// Finished weight in ounces: the plastic as sliced (2027 tag 30 g, key 11 g,
// ticket 14 g), plus the split ring (4 g), the tap tag (1-2 g) and, for the
// AirTag version, the AirTag (11 g). The mailer is added by parcelOunces().
export const KEYCHAIN_WEIGHT_OZ = {
  '2027': { tap: 1.3, airtag: 1.7 },
  'sold-key': { tap: 0.6 },
  'africa-ticket': { tap: 0.7 },
};

export function keychainWeightOz(style, version) {
  return KEYCHAIN_WEIGHT_OZ[style]?.[version] ?? 1.7;
}

/** 'tap' | 'airtag', or null. The AirTag version exists only as the 2027 tag. */
export function keychainVersion(version, style) {
  if (version === 'tap') return 'tap';
  if (version === 'airtag' && style === '2027') return 'airtag';
  return null;
}

/** What an order costs before shipping. The free one is always a tap keychain. */
export function keychainPricing({ version, qty, freeAvailable }) {
  const unit = KEYCHAIN_PRICES[version];
  const n = Math.min(Math.max(parseInt(qty, 10) || 1, 1), KEYCHAIN_MAX_QTY);
  const freeUnits = freeAvailable && version === 'tap' ? 1 : 0;
  return { qty: n, unitCents: unit, freeUnits, paidUnits: n - freeUnits, subtotalCents: (n - freeUnits) * unit };
}

// Before 2027, shop time (Eastern).
export const CUSTOMER_CUTOFF = '2027-01-01 00:00:00-05';

// Every place a paid TSB purchase is recorded. Each runs on its own so one
// table changing shape can't take the whole check down.
const PURCHASE_CHECKS = [
  `SELECT 1 FROM invoices WHERE LOWER(customer_email) = $1 AND amount_paid > 0 AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM quotes WHERE LOWER(customer_email) = $1 AND (accepted_at IS NOT NULL OR balance_paid_at IS NOT NULL) AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM store_orders WHERE LOWER(buyer_email) = $1 AND status NOT IN ('refunded','cancelled') AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM jds_orders WHERE LOWER(customer_email) = $1 AND status <> 'cancelled' AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM cgc_orders WHERE LOWER(customer_email) = $1 AND status IN ('paid','ordered','shipped') AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM apc_orders WHERE LOWER(customer_email) = $1 AND status IN ('paid','ordered','shipped') AND created_at < $2 LIMIT 1`,
  `SELECT 1 FROM gang_sheet_orders WHERE LOWER(customer_email) = $1 AND paid_at IS NOT NULL AND created_at < $2 LIMIT 1`,
];

/** { pastCustomer, claimed, freeAvailable } for an email. */
export async function keychainEligibility(db, email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return { pastCustomer: false, claimed: false, freeAvailable: false };
  let pastCustomer = false;
  for (const sql of PURCHASE_CHECKS) {
    try {
      const { rows } = await db.query(sql, [e, CUSTOMER_CUTOFF]);
      if (rows.length) { pastCustomer = true; break; }
    } catch (err) {
      console.warn(`[keychain-store] purchase check skipped: ${err.message}`);
    }
  }
  const { rows } = await db.query(
    `SELECT 1 FROM keychain_orders WHERE LOWER(customer_email) = $1 AND free_units > 0 AND status IN ('paid','done') LIMIT 1`, [e],
  );
  const claimed = rows.length > 0;
  return { pastCustomer, claimed, freeAvailable: pastCustomer && !claimed };
}
