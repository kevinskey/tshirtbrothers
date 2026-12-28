-- Seed benchmarks so the comparison block works before the first live run.
--
-- Every row is source='manual' and carries its REAL capture date, not
-- today's — the Custom Ink anchor below is the Nov-2025 survey the quote
-- engine was originally calibrated against, so it must read as stale in the
-- panel rather than masquerading as a current price. Live runs never
-- overwrite manual rows; they insert alongside them and win by recency.

INSERT INTO competitor_price_benchmarks
  (competitor, spec_key, method, garment, colors, locations, quantity,
   unit_price, total_price, source, source_url, notes, captured_at)
SELECT * FROM (VALUES
  -- The anchor the engine was tuned against: Kevin's directive was to land
  -- ~$1/shirt under this number at every volume.
  ('Custom Ink', 'Screen Print:T-shirt:1c:1loc:100', 'Screen Print', 'T-shirt',
   1, 1, 100, 11.34::numeric, 1134.00::numeric, 'manual',
   'https://www.customink.com/',
   'Nov-2025 survey — the original calibration anchor for the quote engine. Custom Ink prices inside a configurator, so this is a hand survey, not a scrape. RE-SURVEY.',
   '2025-11-15 00:00:00+00'::timestamptz),

  -- Read off the RushOrderTees published pricing table, 2026-12-28.
  -- Their blog states these came from their calculator for a 1-colour front
  -- print on the Classic Tee.
  ('RushOrderTees', 'Screen Print:T-shirt:1c:1loc:50', 'Screen Print', 'T-shirt',
   1, 1, 50, 13.33::numeric, 666.50::numeric, 'manual',
   'https://www.rushordertees.com/blog/how-much-custom-t-shirts-cost/',
   'Published calculator table, 1-colour front print.',
   '2026-12-28 00:00:00+00'::timestamptz),
  ('RushOrderTees', 'Screen Print:T-shirt:1c:1loc:100', 'Screen Print', 'T-shirt',
   1, 1, 100, 11.37::numeric, 1137.00::numeric, 'manual',
   'https://www.rushordertees.com/blog/how-much-custom-t-shirts-cost/',
   'Published calculator table, 1-colour front print.',
   '2026-12-28 00:00:00+00'::timestamptz)
) AS seed(competitor, spec_key, method, garment, colors, locations, quantity,
          unit_price, total_price, source, source_url, notes, captured_at)
WHERE NOT EXISTS (
  SELECT 1 FROM competitor_price_benchmarks b
   WHERE b.competitor = seed.competitor
     AND b.spec_key   = seed.spec_key
     AND b.source     = 'manual'
);
