-- Name the printers by where they are, now that they are not in the same
-- place: the K1 Max is at the shop, the K2 is on the jtown network. The
-- picker shows these labels, and "Creality K2" alone does not tell you which
-- building you would be starting a print in.
--
-- Labels are display-only — jobs and agents key off slug, never the label —
-- so these are safe to edit again later.

UPDATE keychain_printer_link SET label = 'Creality K1 Max (shop)'
 WHERE slug = 'k1max' AND label = 'Creality K1 Max';

UPDATE keychain_printer_link SET label = 'Creality K2 (jtown)'
 WHERE slug = 'k2' AND label = 'Creality K2';
