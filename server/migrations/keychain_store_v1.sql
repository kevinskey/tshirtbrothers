-- 2027 Thank You Gift keychain, sold in the store (routes/keychainStore.js).
-- One row per order: one design, a quantity, and how many of them were the
-- customer's free one (0 or 1).
CREATE TABLE IF NOT EXISTS keychain_orders (
  id                 SERIAL PRIMARY KEY,
  status             VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | paid | done | cancelled
  user_id            INTEGER,
  customer_email     TEXT NOT NULL,
  customer_name      TEXT,
  version            VARCHAR(20) NOT NULL,                   -- tap | airtag
  style              TEXT NOT NULL,
  name               TEXT NOT NULL,
  qr_text            TEXT NOT NULL,
  colors             JSONB NOT NULL,
  qty                INTEGER NOT NULL DEFAULT 1,
  free_units         INTEGER NOT NULL DEFAULT 0,
  unit_price_cents   INTEGER NOT NULL,
  delivery           VARCHAR(20) NOT NULL,                   -- pickup | ship
  shipping_cents     INTEGER NOT NULL DEFAULT 0,
  total_cents        INTEGER NOT NULL DEFAULT 0,
  shipping_address   JSONB,
  stripe_session_id  TEXT UNIQUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS keychain_orders_status_idx ON keychain_orders (status, created_at DESC);
-- One free keychain per customer email, ever. Cancelled orders give it back.
CREATE UNIQUE INDEX IF NOT EXISTS keychain_orders_one_free_idx
  ON keychain_orders (LOWER(customer_email)) WHERE free_units > 0 AND status <> 'cancelled';
