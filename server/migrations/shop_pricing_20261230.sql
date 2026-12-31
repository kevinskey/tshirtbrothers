-- Each successful settings save is an immutable revision. The unique key
-- prevents two tabs editing the same version from overwriting each other.
CREATE TABLE IF NOT EXISTS shop_pricing_versions (
  version integer PRIMARY KEY CHECK (version > 0),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE embroidery_requests ADD COLUMN IF NOT EXISTS digitization_paid_cents integer;
