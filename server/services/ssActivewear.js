// S&S Activewear API - uses /styles/ endpoint (lightweight, grouped by style)
// The /products/ endpoint returns 500MB+ of individual SKUs, so we avoid it.
const STYLES_URL = 'https://api.ssactivewear.com/v2/styles/';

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
  // Sort: numeric/alpha sizes first (S, M, L, XL, 2XL, 3XL, …), tall
  // variants right after their base (4XL, 4XLT), then anything else.
  const ORDER = ['XS','S','M','L','XL','2XL','3XL','4XL','4XLT','5XL','5XLT','6XL','6XLT','7XL'];
  return [...seen].sort((a, b) => {
    const ai = ORDER.indexOf(a.toUpperCase());
    const bi = ORDER.indexOf(b.toUpperCase());
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

// Fetch sizes + customerPrice in one round trip. The /styles/ endpoint
// doesn't include pricing, so the sync hits /products/?styleid=X — and
// since we're already paying for that call to get sizes, we may as well
// grab the price too. Returns { sizes, customer_price } where
// customer_price is the price of the first SKU (typically all sizes
// within a style share the same price; upcharges for 2XL+ are not
// modeled here yet). customer_price is null when not returned.
// Bulk price fetch: ONE call to /v2/products/ returns every SKU with its
// styleID + customerPrice, so we can set wholesale for the whole catalog
// at once instead of 6,000+ per-style calls (which S&S rate-limits — the
// old sync only filled ~230 of 6,191). Returns Map<styleID string, min
// non-zero customerPrice>.
export async function fetchAllStylePrices({ maxAttempts = 6 } = {}) {
  const credentials = getCredentials();
  // S&S throttles the unfiltered Get Products call to roughly once per
  // window and returns 503 with the next-allowed time. Wait for that
  // time (capped) and retry rather than failing the whole backfill.
  let data = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(
      'https://api.ssactivewear.com/v2/products/?fields=styleID,customerPrice',
      {
        headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(120000),
      }
    );
    if (response.ok) { data = await response.json().catch(() => []); break; }
    const text = await response.text().catch(() => '');
    const throttled = response.status === 503 && /RateLimit|throttl/i.test(text);
    if (!throttled || attempt === maxAttempts) {
      throw new Error(`S&S bulk price error ${response.status}: ${text.slice(0, 200)}`);
    }
    // S&S's "again at <time>" has no timezone and the server runs UTC, so
    // the parsed delta is unreliable — use a flat 90s window (the throttle
    // resets on that order) and only honor a parsed time if it asks for
    // MORE than that.
    let waitMs = 90000;
    const m = text.match(/again at ([^."]+)/);
    if (m) {
      const until = Date.parse(m[1].trim());
      if (Number.isFinite(until)) waitMs = Math.min(240000, Math.max(waitMs, until - Date.now() + 3000));
    }
    console.log(`[ss] bulk prices throttled (attempt ${attempt}/${maxAttempts}) — waiting ${Math.round(waitMs/1000)}s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  if (data == null) throw new Error('S&S bulk price error: no data after retries');
  const items = Array.isArray(data) ? data : [];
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
  const ORDER = ['XS','S','M','L','XL','2XL','3XL','4XL','4XLT','5XL','5XLT','6XL','6XLT','7XL'];
  const sizes = [...seen].sort((a, b) => {
    const ai = ORDER.indexOf(a.toUpperCase());
    const bi = ORDER.indexOf(b.toUpperCase());
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });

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
