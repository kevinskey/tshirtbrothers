-- Keychain printer: more than one keychain design. '2027' is the original
-- rectangle with the AirTag and tap-disc pockets; 'sold-key' is the thin
-- key-shaped tag with a tap sticker sealed inside.
ALTER TABLE keychain_print_jobs ADD COLUMN IF NOT EXISTS style TEXT NOT NULL DEFAULT '2027';
