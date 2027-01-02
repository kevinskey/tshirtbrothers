-- Homepage hero, second pass: a slide can be a video as well as an image,
-- and the hero has a master switch plus a few display settings.
--
-- Named hero_slides_media so it sorts after hero_slides.sql on a fresh
-- database (migrations run in filename order).
--
-- The switch starts OFF. Slides left "active" from the 2026 rotator are
-- still in the table, and the homepage stopped showing them in the
-- September redesign; turning the hero back on is the shop owner's call,
-- not a side effect of this deploy.

ALTER TABLE hero_slides ADD COLUMN IF NOT EXISTS media_type VARCHAR(10) NOT NULL DEFAULT 'image';
ALTER TABLE hero_slides ADD COLUMN IF NOT EXISTS poster_url TEXT;

CREATE TABLE IF NOT EXISTS hero_settings (
  id           INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled      BOOLEAN NOT NULL DEFAULT FALSE,
  show_on      VARCHAR(10) NOT NULL DEFAULT 'phones',   -- 'phones' | 'all'
  interval_sec INTEGER NOT NULL DEFAULT 5,
  shape        VARCHAR(10) NOT NULL DEFAULT 'wide',     -- 'wide' 16:9 | 'standard' 4:3 | 'square' 1:1
  updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

INSERT INTO hero_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
