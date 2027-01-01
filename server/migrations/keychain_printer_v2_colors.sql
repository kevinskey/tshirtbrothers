-- Keychain printer: the four filament colours chosen on the page,
-- e.g. {"back":"black","middle":"white","face":"beige","top":"black"}.
-- NULL (jobs from before this) means that original black/white/beige set.
ALTER TABLE keychain_print_jobs ADD COLUMN IF NOT EXISTS colors JSONB;
