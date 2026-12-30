// Deciding which fields of a catalog row the S&S feed may overwrite.
//
// Extracted from routes/admin.js after a null-vs-zero slip here wiped the
// base_price of 4943 products in one sync: transformStyle coerces a missing
// price to 0 (parseFloat(raw.basePrice || ... || 0)), so "absent" is zero and
// never null, and a `== null` guard therefore filled nothing while letting
// that zero through to an upsert that treated it as a real value.
//
// The rule for every field is the same: the feed may FILL a blank, and may
// REPLACE a value only with something non-blank. Blank means null, zero or
// a non-positive number for prices, and null or an empty array for lists.

const hasPrice = (v) => v != null && Number(v) > 0;
const hasList = (v) => Array.isArray(v) && v.length > 0;

// product: a transformStyle() result, mutated in place.
// sku: a fetchAllStyleSkuData() entry, or undefined when the style is absent
//      from the feed — absent means UNKNOWN, so nothing is touched.
// Returns which fields were filled, for the sync's counters.
export function applyFeedToStyle(product, sku) {
  const filled = { sizes: false, colors: false, price: false };
  if (!sku) return filled;

  if (hasList(sku.sizes)) {
    product.sizes = sku.sizes;
    filled.sizes = true;
  }

  // Only when /styles/ supplied none: its styleColors shape is
  // {name,hex,image} against the feed's richer {name,hex,swatch,image}, and
  // overwriting a populated list churns rows for no gain.
  if (hasList(sku.colors) && !hasList(product.colors)) {
    product.colors = sku.colors;
    filled.colors = true;
  }

  if (hasPrice(sku.customer_price) && !hasPrice(product.base_price)) {
    product.base_price = sku.customer_price;
    filled.price = true;
  }

  return filled;
}
