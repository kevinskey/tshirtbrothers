-- Keychain printer: "Save file". A job can be file-only (mode 'file': the
-- shop Mac builds the files and sends them back, nothing is printed), and
-- every job can carry the zip the Mac built so it can be downloaded from
-- the page. Only the newest few zips are kept (see routes/keychainPrinter.js).
ALTER TABLE keychain_print_jobs ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'print';
ALTER TABLE keychain_print_jobs ADD COLUMN IF NOT EXISTS file_zip BYTEA;
ALTER TABLE keychain_print_jobs ADD COLUMN IF NOT EXISTS file_name TEXT;
