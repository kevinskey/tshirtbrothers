// Run after a deploy or against a local API via API_ORIGIN. This is a
// read-only check. No uploads, orders, account creation or checkout calls.
// The storefront and builder use /config while the pricing page uses /menu.
// Compare actual sellable totals, including null (a manual quote is needed).
import assert from 'node:assert/strict';

const origin = process.env.API_ORIGIN || 'https://tshirtbrothers.com';
const speeds = ['standard', 'rush', 'hot_rush'];

async function read(path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.doesNotMatch(JSON.stringify(payload), /"(?:kolormatrix|pickupFee|purchasePct|oneFootRush|supplies|allocations|discounts|purchase|costCents|floorCents|supplierCosts|marginPct|handling|material|labor)"\s*:/i,
    `${path} exposed an internal pricing field`);
  return payload;
}

try {
  const [store, menu] = await Promise.all([
    read('/api/gangsheet-store/config'), read('/api/shop-pricing/menu'),
  ]);
  assert.ok(Number.isInteger(store.min_ft) && Number.isInteger(store.max_ft)
    && store.min_ft >= 1 && store.min_ft <= store.max_ft && store.max_ft <= 40, 'Invalid length range');
  assert.ok(Number.isSafeInteger(store.shipping_flat_cents) && store.shipping_flat_cents >= 0, 'Invalid shipping total');
  assert.equal(store.press_only_cents, Math.round(menu.rules.pressOnly * 100), 'Pressing fees differ');
  for (const speed of speeds) {
    assert.ok(store.promises[speed]?.trim(), `Missing turnaround for ${speed}`);
    assert.equal(typeof store.tiers[speed].available, 'boolean', `Invalid availability for ${speed}`);
  }
  assert.ok(store.widths.some(w => w.in === 22), 'Missing 22-inch roll');
  let checked = 0;
  for (const roll of store.widths) {
    const service = menu.services.find(s => s.id === 'g' + roll.in);
    assert.ok(service, `Missing pricing menu for ${roll.in}-inch roll`);
    assert.equal(roll.px, roll.in * 300, 'Roll width at 300 DPI');
    if (roll.in === 22) assert.deepEqual(store.rates, roll.rates, 'Legacy base rates differ');
    const hasPrice = Object.values(roll.totals).some(row => speeds.some(k => row[k] != null));
    assert.equal(roll.quote_only, !hasPrice, 'Check quote-only label for ' + roll.in);
    for (const speed of speeds) {
      let previous = 0;
      for (let ft = store.min_ft; ft <= store.max_ft; ft++) {
        const label = `${roll.in}in × ${ft}ft ${speed}`;
        const total = roll.totals?.[ft]?.[speed];
        assert.ok(total === null || (Number.isSafeInteger(total) && total > 0 && total >= previous),
          `Missing, invalid or decreasing total for ${label}`);
        if (total !== null) previous = total;
        const i = service.quantities.indexOf(ft);
        if (speed === 'standard' && i !== -1) {
          assert.equal(total, service.totals[i], `Menu and checkout disagree for ${label}`);
        }
        checked++;
      }
    }
  }
  console.log(`[check-business-facts] ${checked} DTF sheet totals checked against the live pricing configuration.`);
} catch (err) {
  console.error(`[check-business-facts] ${origin}: ${err.message}`);
  process.exitCode = 1;
}
