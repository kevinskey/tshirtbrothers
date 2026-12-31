/**
 * Store identity, contact details and service area. DTF prices, minimums,
 * shipping and cutoff times are live data from /api/gangsheet-store/config.
 * Use lib/dtfStorePricing.ts to display them.
 */

/** Verified 2026-10-23 — business identity. */
export const BUSINESS = {
  /**
   * Machine-readable business name.
   *
   * Confirmed by Doc on 2026-10-23: the Google Business Profile reads
   * "TShirt Brothers" with no hyphen, so that is the canonical form for
   * every title, OG tag and schema `name`. The site must match GBP
   * exactly — a name mismatch weakens entity matching for both Google
   * and AI answer engines. Prose/body copy may still read "T-Shirt
   * Brothers"; this field is specifically the machine-readable name.
   */
  name: 'TShirt Brothers',
  legalName: 'TShirt Brothers',
  tagline: 'Custom Apparel, Printing & Embroidery Serving South Atlanta',
  url: 'https://tshirtbrothers.com',
  logo: 'https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png',
  phone: '(470) 622-1392',
  phoneE164: '+14706221392',
  email: 'info@tshirtbrothers.com',
} as const;

/** Verified 2026-10-23 — the one and only physical production location. */
export const LOCATION = {
  streetAddress: '6010 Renaissance Parkway',
  addressLocality: 'Fairburn',
  addressRegion: 'GA',
  postalCode: '30213',
  addressCountry: 'US',
  latitude: 33.5668,
  longitude: -84.5808,
  /**
   * The shop is in FAIRBURN. Pickup and walk-ins happen here and
   * nowhere else. Copy must not imply a storefront in any other city —
   * the other cities below are *served*, not occupied.
   */
  pickupCity: 'Fairburn',
} as const;

/** Verified 2026-10-23 (matches /about, /faq, PaymentPage and JSON-LD). */
export const HOURS = {
  days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  opens: '08:00',
  closes: '20:00',
  display: 'Monday–Saturday, 8 AM – 8 PM',
  closedDisplay: 'Closed Sundays',
} as const;

/**
 * Cities we genuinely serve from the Fairburn shop, with real drive
 * times. Used for areaServed in structured data and for the local
 * landing pages. Adding a city here is a business claim — confirm the
 * drive time before doing it.
 */
export const SERVICE_AREA_CITIES = [
  'Fairburn',
  'Fayetteville',
  'Peachtree City',
  'Tyrone',
  'Newnan',
  'Union City',
  'College Park',
  'Palmetto',
  'East Point',
  'South Fulton',
  'Atlanta',
] as const;

/** Production methods we actually offer in-house. */
export const PRINT_METHODS = [
  'Screen Printing',
  'DTF Transfers',
  'Embroidery',
  'Custom Vinyl',
] as const;
