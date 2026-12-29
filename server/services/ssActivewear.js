// S&S Activewear API - uses /styles/ endpoint (lightweight, grouped by style)
// The /products/ endpoint returns 500MB+ of individual SKUs, so we avoid it.
const STYLES_URL = 'https://api.ssactivewear.com/v2/styles/';

// Sort: numeric/alpha sizes first (S, M, L, XL, 2XL, 3XL, …), tall
// variants right after their base (4XL, 4XLT), then anything else
// alphabetically. Shared so the per-style and bulk paths can never drift
// into ordering the same style's sizes differently.
const SIZE_ORDER = ['XS','S','M','L','XL','2XL','3XL','4XL','4XLT','5XL','5XLT','6XL','6XLT','7XL'];

export function sortSizes(names) {
  return [...names].sort((a, b) => {
    const ai = SIZE_ORDER.indexOf(a.toUpperCase());
    const bi = SIZE_ORDER.indexOf(b.toUpperCase());
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

function getCredentials() {
  const accountNumber = process.env.SS_ACCOUNT_NUMBER;
  const apiKey = process.env.SS_API_KEY;
  if (!accountNumber || !apiKey) {
    throw new Error('S&S Activewear credentials not configured');
  }
  return Buffer.from(`${accountNumber}:${apiKey}`).toString('base64');
}

export async function fetchProducts(options = {}) {
  const { page = 1, limit = 50 } = options;
  const credentials = getCredentials();

  const response = await fetch(STYLES_URL, {
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`S&S API error ${response.status}: ${text}`);
  }

  const data = await response.json();
  const styles = Array.isArray(data) ? data : [];

  // Paginate in-memory since S&S doesn't support server-side pagination on styles
  const start = (page - 1) * limit;
  const pageStyles = styles.slice(start, start + limit);

  return {
    products: pageStyles.map(transformStyle),
    total: styles.length,
    page,
    totalPages: Math.ceil(styles.length / limit),
  };
}

// Fetch the unique size list for a style. The /styles/ endpoint returns
// metadata only — per-size SKUs live on /products/. Used by the sync to
// backfill sizes so admins can search the catalog by size (e.g. "4XLT").
export async function fetchStyleSizes(styleId) {
  const credentials = getCredentials();
  const response = await fetch(
    `https://api.ssactivewear.com/v2/products/?styleid=${styleId}&fields=sizeName`,
    {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok) {
    console.error(`[fetchStyleSizes] style ${styleId}: HTTP ${response.status}`);
    return [];
  }
  const data = await response.json().catch(() => []);
  const items = Array.isArray(data) ? data : [];
  const seen = new Set();
  for (const p of items) {
    const sz = (p.sizeName || '').trim();
    if (sz) seen.add(sz);
  }
  return sortSizes(seen);
}

// One unfiltered call to /v2/products/, narrowed by `fields`. S&S throttles
// this endpoint to roughly once per window and answers 503 with the next
// allowed time, so wait for it (capped) and retry rather than failing the
// whole backfill. Shared by every bulk reader of the endpoint — the throttle
// is a property of the endpoint, not of what you asked it for.
// Read wall-clock components as being in `timeZone` and return epoch ms.
// Date.parse would read them in whatever zone the box happens to run in,
// which is how a Central timestamp lands 6 hours off on a UTC droplet. Two
// passes converge because the offset we correct by is itself evaluated at
// the corrected instant (the second pass only matters within an hour of a
// DST boundary).
function wallClockToEpoch(y, mo, d, h, mi, s, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let ts = target;
  for (let pass = 0; pass < 2; pass++) {
    const p = Object.fromEntries(
      fmt.formatToParts(new Date(ts))
        .filter((x) => x.type !== 'literal')
        .map((x) => [x.type, Number(x.value)])
    );
    const seenAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    const next = target - (seenAsUtc - ts);
    if (next === ts) break;
    ts = next;
  }
  return ts;
}

// S&S reports the next allowed time as bare wall clock in ITS timezone
// ("again at 12/29/2026 7:22:06 AM" — Central, no offset). Parsed naively on
// a UTC box that lands 6 hours early, i.e. in the PAST, and the caller then
// concludes the window has already reopened and retries straight into
// another 503. The zone is therefore explicit rather than inferred.
export function parseThrottleReset(text, now = Date.now(), timeZone = 'America/Chicago') {
  const m = text.match(/again at\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*([AP])M/i);
  if (!m) return null;
  const [, mo, d, y, hh, mi, ss, ap] = m;
  const h = (Number(hh) % 12) + (ap.toUpperCase() === 'P' ? 12 : 0);
  const until = wallClockToEpoch(Number(y), Number(mo), Number(d), h, Number(mi), Number(ss), timeZone);
  return until > now ? until : null;
}

async function fetchBulkProducts(fields, label, { maxAttempts = 6, maxWaitMs = 600000 } = {}) {
  const credentials = getCredentials();
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(
      `https://api.ssactivewear.com/v2/products/?fields=${fields}`,
      {
        headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
        // The sku-data payload is ~37MB/150k rows and takes ~35s on a good
        // day, so this is generous on purpose.
        signal: AbortSignal.timeout(180000),
      }
    );
    if (response.ok) {
      const data = await response.json().catch(() => []);
      return Array.isArray(data) ? data : [];
    }
    const text = await response.text().catch(() => '');
    const throttled = response.status === 503 && /RateLimit|throttl/i.test(text);
    if (!throttled || attempt === maxAttempts) {
      throw new Error(`S&S ${label} error ${response.status}: ${text.slice(0, 200)}`);
    }
    // The unfiltered window is hourly, so a reset can be the better part of
    // an hour out. Sleeping that long inside a retry is worse than saying so
    // and letting the caller come back — a 40-minute silent sleep looks like
    // a hang, and a cron re-run costs nothing.
    const until = parseThrottleReset(text);
    const waitMs = until ? until - Date.now() + 3000 : 90000;
    if (waitMs > maxWaitMs) {
      throw new Error(
        `S&S ${label} throttled until ${new Date(until).toISOString()} ` +
        `(${Math.round(waitMs / 60000)} min away) — re-run then`
      );
    }
    console.log(`[ss] ${label} throttled (attempt ${attempt}/${maxAttempts}) — waiting ${Math.round(waitMs/1000)}s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error(`S&S ${label} error: no data after retries`);
}

// Bulk price fetch: ONE call to /v2/products/ returns every SKU with its
// styleID + customerPrice, so we can set wholesale for the whole catalog
// at once instead of 6,000+ per-style calls (which S&S rate-limits — the
// old sync only filled ~230 of 6,191). Returns Map<styleID string, min
// non-zero customerPrice>.
export async function fetchAllStylePrices({ maxAttempts = 6 } = {}) {
  const items = await fetchBulkProducts('styleID,customerPrice', 'bulk prices', { maxAttempts });
  const byStyle = new Map();
  for (const it of items) {
    const id = String(it.styleID ?? '');
    const price = Number(it.customerPrice);
    if (!id || !Number.isFinite(price) || price <= 0) continue;
    const cur = byStyle.get(id);
    if (cur == null || price < cur) byStyle.set(id, price);
  }
  return byStyle;
}

// Bulk sizes + colors + price in ONE call, the same trick fetchAllStylePrices
// uses, extended to the fields the per-style path was being throttled trying
// to collect. ~150k SKU rows collapse to ~5000 styles.
//
// This is what the catalog sync should use: the per-style fetchStyleSkuData
// loop needs ~6200 requests to learn the same thing, and S&S answers most of
// them with 429 (19624 of them in one log), which is how colors and sizes
// came to be blank on ~96% of the products table.
//
// Fewer styles come back here than exist in `products` — a style with no
// active SKUs returns no rows at all. Those are absent from the Map, which
// callers must treat as "unknown", never as "has no sizes".
//
// Returns Map<styleID string, { sizes, colors, customer_price }>, with colors
// in fetchStyleColors' shape and sizes in sortSizes' order.
export async function fetchAllStyleSkuData({ maxAttempts = 6 } = {}) {
  const items = await fetchBulkProducts(
    'styleID,sizeName,colorName,color1,colorSwatchImage,colorFrontImage,customerPrice',
    'bulk sku data',
    { maxAttempts }
  );

  const acc = new Map();
  for (const it of items) {
    const id = String(it.styleID ?? '');
    if (!id) continue;
    let e = acc.get(id);
    if (!e) {
      e = { sizes: new Set(), colors: new Map(), price: null };
      acc.set(id, e);
    }

    const size = (it.sizeName || '').trim();
    if (size) e.sizes.add(size);

    // Dedupe by colorName so a style with N sizes × M colors collapses to
    // the M swatch rows we actually want. NOTE: the hex on /products/ is
    // color1, not the hex1 that /styles/ uses.
    const color = (it.colorName || '').trim();
    if (color && !e.colors.has(color)) {
      e.colors.set(color, {
        name: color,
        hex: (it.color1 || '').trim() || null,
        swatch: it.colorSwatchImage ? toFullImageUrl(it.colorSwatchImage) : null,
        image: it.colorFrontImage ? toFullImageUrl(it.colorFrontImage) : null,
      });
    }

    // Lowest non-zero price across SKUs, so the catalog shows the base
    // size's price rather than an upcharged 2XL — matches fetchStyleSkuData.
    const price = Number(it.customerPrice);
    if (Number.isFinite(price) && price > 0 && (e.price == null || price < e.price)) {
      e.price = price;
    }
  }

  const byStyle = new Map();
  for (const [id, e] of acc) {
    byStyle.set(id, {
      sizes: sortSizes(e.sizes),
      colors: [...e.colors.values()],
      customer_price: e.price,
    });
  }
  return byStyle;
}

// Returns { ok, sizes, customer_price }. `ok` distinguishes "S&S answered
// and this style genuinely has no sizes" from "we never got an answer" —
// without it a throttled call looks identical to an empty style, and the
// catalog sync will happily persist the emptiness over good data.
//
// 429 is the common failure here: the sync calls this once per style for
// ~6200 styles, so it trips the per-window quota regularly. Retries use a
// short exponential backoff rather than the bulk call's 90s window, since
// a 90s sleep per style would stall the sync for days.
export async function fetchStyleSkuData(styleId, { maxAttempts = 4 } = {}) {
  const credentials = getCredentials();
  const failed = { ok: false, sizes: [], customer_price: null };

  let response = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      response = await fetch(
        `https://api.ssactivewear.com/v2/products/?styleid=${styleId}&fields=sizeName,customerPrice`,
        {
          headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(20000),
        }
      );
    } catch (err) {
      if (attempt === maxAttempts) {
        console.error(`[fetchStyleSkuData] style ${styleId}: ${err.message} after ${attempt} attempts`);
        return failed;
      }
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      continue;
    }

    if (response.ok) break;

    const retryable = response.status === 429 || response.status === 503;
    if (!retryable || attempt === maxAttempts) {
      console.error(
        `[fetchStyleSkuData] style ${styleId}: HTTP ${response.status}` +
        (retryable ? ` after ${attempt} attempts` : '')
      );
      return failed;
    }

    // Honor Retry-After when S&S sends one (seconds or HTTP-date), else
    // back off 1s, 2s, 4s. Capped so one hot style can't park a worker.
    let waitMs = 1000 * 2 ** (attempt - 1);
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      const secs = Number(retryAfter);
      const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(ms) && ms > 0) waitMs = Math.min(30000, Math.max(waitMs, ms));
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }

  const data = await response.json().catch(() => []);
  const items = Array.isArray(data) ? data : [];

  // Sizes (mirror fetchStyleSizes' logic so behavior stays consistent).
  const seen = new Set();
  for (const p of items) {
    const sz = (p.sizeName || '').trim();
    if (sz) seen.add(sz);
  }
  const sizes = sortSizes(seen);

  // Price: take the lowest non-zero customerPrice across SKUs so the
  // catalog reflects the base size's price, not an upcharged 2XL/3XL.
  const prices = items
    .map((p) => Number(p.customerPrice))
    .filter((n) => Number.isFinite(n) && n > 0);
  const customer_price = prices.length ? Math.min(...prices) : null;

  return { ok: true, sizes, customer_price };
}

// Fetch the unique color list for a style. Each SKU on /v2/products/ has
// colorName + color1 (hex) + colorSwatchImage / colorFrontImage; we
// dedupe by colorName so a style with N sizes × M colors collapses to
// just the M color rows we want for swatches. Returns [] on non-200
// (caller treats empty as "no update").
export async function fetchStyleColors(styleId) {
  const credentials = getCredentials();
  const response = await fetch(
    `https://api.ssactivewear.com/v2/products/?styleid=${styleId}&fields=colorName,color1,colorSwatchImage,colorFrontImage`,
    {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok) {
    console.error(`[fetchStyleColors] style ${styleId}: HTTP ${response.status}`);
    return [];
  }
  const data = await response.json().catch(() => []);
  const items = Array.isArray(data) ? data : [];
  const seen = new Map();
  for (const p of items) {
    const name = (p.colorName || '').trim();
    if (!name || seen.has(name)) continue;
    seen.set(name, {
      name,
      hex: (p.color1 || '').trim() || null,
      swatch: p.colorSwatchImage ? toFullImageUrl(p.colorSwatchImage) : null,
      image: p.colorFrontImage ? toFullImageUrl(p.colorFrontImage) : null,
    });
  }
  return [...seen.values()];
}

// Fetch a single style by ID
export async function fetchStyle(styleId) {
  const credentials = getCredentials();
  const response = await fetch(`${STYLES_URL}${styleId}`, {
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`S&S API error ${response.status}`);
  }

  const data = await response.json();
  const raw = Array.isArray(data) ? data[0] : data;
  return raw ? transformStyle(raw) : null;
}

// ── Purchasing (blank ordering) ─────────────────────────────────────────
// Per-SKU rows for a style: sku + color + size + live wholesale price.
// This is the resolver the PO builder uses to map a quote line
// (style, colorName, sizeName) onto an orderable S&S SKU.
export async function fetchStyleSkus(styleId) {
  const credentials = getCredentials();
  const response = await fetch(
    // colorFrontImage rides along so the PO builder can show the garment in
    // the colorway actually ordered instead of the style's default photo.
    `https://api.ssactivewear.com/v2/products/?styleid=${encodeURIComponent(styleId)}&fields=sku,skuID_Master,gtin,colorName,sizeName,customerPrice,salePrice,caseQty,colorFrontImage`,
    {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`S&S API error ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json().catch(() => []);
  return (Array.isArray(data) ? data : []).map((p) => ({
    sku: p.sku,
    skuId: p.skuID_Master ?? null,
    gtin: p.gtin ?? null,
    colorName: (p.colorName || '').trim(),
    sizeName: (p.sizeName || '').trim(),
    colorImage: p.colorFrontImage ? toFullImageUrl(p.colorFrontImage) : null,
    price: Number(p.salePrice) > 0 && Number(p.salePrice) < Number(p.customerPrice)
      ? Number(p.salePrice)
      : (Number(p.customerPrice) || null),
    caseQty: Number(p.caseQty) || null,
  }));
}

// Per-warehouse stock for every SKU of a style: { [sku]: { total, warehouses: {IL: n, ...} } }
export async function fetchStyleInventory(styleId) {
  const credentials = getCredentials();
  const response = await fetch(
    `https://api.ssactivewear.com/v2/inventory/?styleid=${encodeURIComponent(styleId)}`,
    {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok) {
    console.error(`[fetchStyleInventory] style ${styleId}: HTTP ${response.status}`);
    return {};
  }
  const data = await response.json().catch(() => []);
  const out = {};
  for (const item of Array.isArray(data) ? data : []) {
    if (!item.sku) continue;
    const warehouses = {};
    let total = 0;
    for (const w of item.warehouses || []) {
      const qty = Number(w.qty) || 0;
      warehouses[w.warehouseAbbr] = qty;
      total += qty;
    }
    out[item.sku] = { total, warehouses };
  }
  return out;
}

// Place an order. `payload` mirrors S&S's POST /v2/orders/ body; we always
// send JSON and autoselect the warehouse unless the caller pinned one.
// Returns the array of order objects S&S creates (one per shipping
// warehouse). testOrder:true validates + auto-cancels — nothing is charged.
export async function placeSsOrder(payload) {
  const credentials = getCredentials();
  const response = await fetch('https://api.ssactivewear.com/v2/orders/', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });
  const text = await response.text().catch(() => '');
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (!response.ok) {
    const detail = data?.errors?.map?.((e) => e.message).join('; ') || text.slice(0, 300);
    const err = new Error(`S&S order error ${response.status}: ${detail}`);
    err.ssResponse = data ?? text.slice(0, 500);
    throw err;
  }
  return Array.isArray(data) ? data : [data];
}

// S&S lets an order be cancelled only within 10 MINUTES of placement, via
// DELETE /v2/orders/{orderNumber}. Returns the list of orders S&S actually
// cancelled (each with orderStatus "Cancelled"); an order past the window is
// simply absent from that list rather than erroring, so callers must check the
// returned statuses, not just the HTTP code.
export async function cancelSsOrder(orderNumber) {
  const credentials = getCredentials();
  const response = await fetch(
    `https://api.ssactivewear.com/v2/orders/${encodeURIComponent(orderNumber)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30000),
    },
  );
  const text = await response.text().catch(() => '');
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON body */ }
  if (!response.ok) {
    const detail = data?.errors?.map?.((e) => e.message).join('; ') || text.slice(0, 300);
    const err = new Error(`S&S cancel error ${response.status}: ${detail}`);
    err.ssResponse = data ?? text.slice(0, 500);
    throw err;
  }
  return Array.isArray(data) ? data : data ? [data] : [];
}

// Invoiced order history for a date window (yyyy-MM-dd), lines included.
// Returns [] when the window has no invoices.
export async function fetchSsOrderHistory(startDate, endDate) {
  const credentials = getCredentials();
  const url = `https://api.ssactivewear.com/v2/orders/?invoicestartdate=${startDate}&invoiceenddate=${endDate}&lines=true`;
  const response = await fetch(url, {
    headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(45000),
  });
  if (response.status === 404) return [];
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`S&S API error ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json().catch(() => []);
  return Array.isArray(data) ? data : (data ? [data] : []);
}

// Saved payment methods on the S&S account (accounts without Net terms must
// reference one of these on every POST order via paymentProfile).
export async function fetchPaymentProfiles(email) {
  const credentials = getCredentials();
  const response = await fetch(
    `https://api.ssactivewear.com/v2/paymentprofiles/?email=${encodeURIComponent(email)}`,
    {
      headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`S&S API error ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json().catch(() => []);
  return (Array.isArray(data) ? data : []).map((p) => ({
    profileID: p.profileID,
    profileType: p.profileType || '',
    name: p.name || `Profile ${p.profileID}`,
  }));
}

// Look up existing S&S orders (status + tracking) by order number(s) or PO number.
export async function fetchSsOrders({ orderNumbers, poNumber }) {
  const credentials = getCredentials();
  let url;
  if (orderNumbers?.length) {
    url = `https://api.ssactivewear.com/v2/orders/${orderNumbers.map(encodeURIComponent).join(',')}?lines=true`;
  } else if (poNumber) {
    url = `https://api.ssactivewear.com/v2/orders/?PONumber=${encodeURIComponent(poNumber)}&lines=true`;
  } else {
    throw new Error('orderNumbers or poNumber required');
  }
  const response = await fetch(url, {
    headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`S&S API error ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = await response.json().catch(() => []);
  return Array.isArray(data) ? data : [data];
}

const SS_IMAGE_BASE = 'https://www.ssactivewear.com/';

function toFullImageUrl(path) {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return SS_IMAGE_BASE + path;
}

function transformStyle(raw) {
  return {
    ss_id: String(raw.styleID || raw.sku || raw.id),
    name: raw.title || raw.styleName || raw.name || '',
    brand: raw.brandName || raw.brand || '',
    category: raw.baseCategory || raw.categoryName || raw.category || 'Apparel',
    style_number: raw.styleName || raw.partNumber || '',
    base_price: parseFloat(raw.basePrice || raw.customerPrice || raw.price || 0),
    colors: Array.isArray(raw.styleColors) ? raw.styleColors.map(c => ({
      name: c.colorName || c.name || '',
      hex: c.hex1 || c.hex || '',
      image: toFullImageUrl(c.colorFrontImage || c.image),
    })) : [],
    sizes: Array.isArray(raw.styleSizes) ? raw.styleSizes.map(s => s.sizeName || s.name || s) : [],
    image_url: toFullImageUrl(raw.styleImage || raw.mainImage || raw.imageUrl),
    brand_image: toFullImageUrl(raw.brandImage),
    back_image_url: toFullImageUrl(raw.styleImageSide || raw.styleImageBack),
    specifications: {
      description: raw.description || '',
      material: raw.material || '',
      weight: raw.weight || '',
    },
    price_breaks: Array.isArray(raw.priceBreaks) ? raw.priceBreaks : [],
  };
}
