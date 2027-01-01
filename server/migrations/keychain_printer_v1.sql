-- 3D-printed keychain page (/admin/keychain-printer).
--
-- The printer sits on the shop Wi-Fi, where this server cannot reach it. So
-- the page only queues a job here; a small helper on the shop Mac asks for
-- queued jobs, builds and slices the model, and sends it to the printer.

CREATE TABLE IF NOT EXISTS keychain_print_jobs (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  qr_text      TEXT NOT NULL,
  qr_rows      JSONB NOT NULL,           -- module grid, rows of '0'/'1'
  status       TEXT NOT NULL DEFAULT 'queued',
               -- queued | building | printing | done | failed | cancelled | expired
  detail       TEXT,
  progress     INTEGER,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_keychain_print_jobs_status ON keychain_print_jobs (status, id);

-- The one helper allowed to take jobs. Only a hash of its key is kept; the
-- key itself never leaves the Mac.
CREATE TABLE IF NOT EXISTS keychain_printer_link (
  id            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_hash      TEXT,
  last_seen_at  TIMESTAMP WITH TIME ZONE,
  printer       JSONB
);

INSERT INTO keychain_printer_link (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
