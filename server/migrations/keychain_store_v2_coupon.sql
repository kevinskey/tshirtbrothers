-- A private coupon code for the Thank You Gift keychain. The code itself is
-- set from the admin page and lives only in this table (this repo is public).
CREATE TABLE IF NOT EXISTS keychain_coupon (
  id         INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  code       TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE keychain_orders ADD COLUMN IF NOT EXISTS coupon_units INTEGER NOT NULL DEFAULT 0;
ALTER TABLE keychain_orders ADD COLUMN IF NOT EXISTS coupon_unlimited BOOLEAN NOT NULL DEFAULT FALSE;
-- One use of the code per customer email. Admin orders are not counted.
CREATE UNIQUE INDEX IF NOT EXISTS keychain_orders_one_coupon_idx
  ON keychain_orders (LOWER(customer_email))
  WHERE coupon_units > 0 AND NOT coupon_unlimited AND status <> 'cancelled';
