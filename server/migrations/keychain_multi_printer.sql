-- Let the keychain page drive more than one printer (a Creality K2 alongside
-- the K1 Max) instead of exactly one.
--
-- keychain_printer_link was built as a single-row table: id had a literal
-- DEFAULT 1 and a CHECK (id = 1), so "the printer" and "the linked Mac" were
-- the same thing and neither had a name. Each printer now gets its own row,
-- its own paired agent key, and a slug that jobs can be addressed to.
--
-- Written to keep the CURRENTLY RUNNING agent working untouched: row 1 stays
-- row 1 and keeps its key_hash, so an agent that knows nothing about slugs
-- still authenticates, still checks in, and still takes any job whose
-- printer_slug is NULL. Nothing here requires the agent to be updated first.

ALTER TABLE keychain_printer_link
  DROP CONSTRAINT IF EXISTS keychain_printer_link_id_check;

ALTER TABLE keychain_printer_link
  ADD COLUMN IF NOT EXISTS slug  TEXT,
  ADD COLUMN IF NOT EXISTS label TEXT;

-- The existing row is the K1 Max — it is the printer that has been running.
UPDATE keychain_printer_link
   SET slug  = COALESCE(slug, 'k1max'),
       label = COALESCE(label, 'Creality K1 Max')
 WHERE id = 1;

-- id defaulted to the literal 1, so a second row could not be inserted
-- without naming an id. Give it a real sequence, starting past what exists.
CREATE SEQUENCE IF NOT EXISTS keychain_printer_link_id_seq
  OWNED BY keychain_printer_link.id;
SELECT setval('keychain_printer_link_id_seq',
              GREATEST(1, (SELECT COALESCE(MAX(id), 1) FROM keychain_printer_link)));
ALTER TABLE keychain_printer_link
  ALTER COLUMN id SET DEFAULT nextval('keychain_printer_link_id_seq');

-- A unique index rather than a constraint, so re-running is a no-op. ON
-- CONFLICT below needs it either way.
CREATE UNIQUE INDEX IF NOT EXISTS keychain_printer_link_slug_key
  ON keychain_printer_link (slug);

-- The K2 starts unlinked: key_hash NULL means "no Mac paired yet", which the
-- page already renders as "Not linked". Pairing it is a separate, deliberate
-- step on the shop Mac.
INSERT INTO keychain_printer_link (slug, label)
VALUES ('k2', 'Creality K2')
ON CONFLICT (slug) DO NOTHING;

-- Which printer a job is for. NULL means "whichever agent takes it", which is
-- exactly how every existing job behaves, including any in flight right now.
ALTER TABLE keychain_print_jobs
  ADD COLUMN IF NOT EXISTS printer_slug TEXT;

-- Claiming a job stamps the printer that took it, so the per-printer "one
-- print at a time" check has something to read. This index serves both that
-- check and the agent's own "anything for me?" query.
CREATE INDEX IF NOT EXISTS keychain_print_jobs_printer_status_idx
  ON keychain_print_jobs (printer_slug, status);

COMMENT ON COLUMN keychain_printer_link.slug IS
  'Stable id used by jobs and the agent: k1max, k2. Never reuse a slug.';
COMMENT ON COLUMN keychain_print_jobs.printer_slug IS
  'Target printer. NULL on queue means any printer; set to the claiming '
  'printer once an agent takes the job.';
