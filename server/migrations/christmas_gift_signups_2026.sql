-- Christmas gift signups (2026 season).
--
-- Doc is mailing a physical Christmas gift to customers and needs their
-- mailing address / PO box. The public form at /christmas-gift writes here;
-- the admin "Christmas Gifts" section reads it and tracks who has been mailed.
--
-- Why its own table rather than just writing into users: most TSB customers
-- are guests (they live only on quotes/invoices and have no users row, and
-- users.password_hash is NOT NULL so we cannot fabricate accounts for them).
-- This table is the mailing list of record; addresses are ALSO pushed onto a
-- matching users row when one exists, and overlaid onto the admin customers
-- list for guests (see server/routes/admin.js GET /customers).

CREATE TABLE IF NOT EXISTS christmas_gift_signups (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(255) NOT NULL,
  email           VARCHAR(255) NOT NULL,
  phone           VARCHAR(50),
  address_line1   VARCHAR(255) NOT NULL,
  address_line2   VARCHAR(255),
  city            VARCHAR(255) NOT NULL,
  state           VARCHAR(50)  NOT NULL,
  zip             VARCHAR(20)  NOT NULL,
  country         VARCHAR(100) NOT NULL DEFAULT 'US',
  is_po_box       BOOLEAN      NOT NULL DEFAULT FALSE,
  shirt_size      VARCHAR(20),
  notes           TEXT,
  -- Fulfillment tracking: 'new' → 'shipped' (or 'skipped' if we don't mail it).
  status          VARCHAR(20)  NOT NULL DEFAULT 'new',
  shipped_at      TIMESTAMP WITH TIME ZONE,
  tracking_code   VARCHAR(100),
  source          VARCHAR(100),
  ip              VARCHAR(100),
  user_agent      TEXT,
  created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- One signup per person. A resubmit updates the address rather than
-- creating a second label for the same household.
CREATE UNIQUE INDEX IF NOT EXISTS christmas_gift_signups_email_idx
  ON christmas_gift_signups (LOWER(email));

CREATE INDEX IF NOT EXISTS christmas_gift_signups_status_idx
  ON christmas_gift_signups (status, created_at DESC);
