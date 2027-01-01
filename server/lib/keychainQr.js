// QR + name rules for the 3D-printed keychain (/admin/keychain-printer).
//
// The QR square on the keychain is a fixed 27.5 mm wide and is printed with a
// 0.4 mm nozzle, so every module has to stay wide enough for two passes of
// plastic. That caps the code at QR version 4 (33 modules, 0.83 mm each);
// anything longer has to be a shorter link.
//
// The server makes the module grid once and stores it on the job, so the
// preview on the page and the plastic that comes off the printer are the
// same grid.
import QRCode from 'qrcode';

export const QR_WIDTH_MM = 27.5;
export const MAX_QR_VERSION = 4;
export const MAX_NAME_LENGTH = 32;

/** rows of '0'/'1', top row first; '1' is a raised black module. */
export function keychainQr(text) {
  const value = String(text ?? '').trim();
  if (!value) throw new Error('Enter what the QR code should open.');
  let qr = null;
  // Medium error correction survives a stray blob of plastic better; fall
  // back to low when that is what keeps a longer link within version 4.
  for (const level of ['M', 'L']) {
    try {
      const made = QRCode.create(value, { errorCorrectionLevel: level });
      if (made.version <= MAX_QR_VERSION) { qr = made; break; }
    } catch { /* too long for any version at this level */ }
  }
  if (!qr) {
    throw new Error('That is too long to print clearly at this size. Use a shorter link (about 75 characters or fewer).');
  }
  const n = qr.modules.size;
  const rows = [];
  for (let r = 0; r < n; r++) {
    let row = '';
    for (let c = 0; c < n; c++) row += qr.modules.get(r, c) ? '1' : '0';
    rows.push(row);
  }
  return { text: value, size: n, version: qr.version, moduleMm: +(QR_WIDTH_MM / n).toFixed(2), rows };
}

/** The name engraved through the black bar: plain printable text, capitals
 *  (lower-case strokes come out too thin to engrave at this size). */
export function keychainName(name) {
  const value = String(name ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!value) throw new Error('Enter the name for the bar.');
  if (value.length > MAX_NAME_LENGTH) throw new Error(`Keep the name to ${MAX_NAME_LENGTH} characters.`);
  if (!/^[\x20-\x7E]+$/.test(value)) throw new Error('Use plain letters, numbers and punctuation in the name.');
  return value;
}

// The keychain prints bottom-up in four bands, one filament each. The page
// (client KEYCHAIN_COLORS in KeychainPrinterPage.tsx) offers the same list;
// the key doubles as the name the printer helper uses in "load ... filament".
export const KEYCHAIN_COLORS = [
  'black', 'white', 'beige', 'gray', 'red', 'orange', 'yellow', 'gold',
  'green', 'blue', 'navy', 'purple', 'pink', 'brown',
];
// The designs on offer. '2027' is the rectangle with the pockets; 'sold-key' is
// the thin key-shaped tag and 'africa-ticket' the thin African-themed ticket
// (the thin ones only use the face and top colours).
export const KEYCHAIN_STYLES = ['2027', 'sold-key', 'africa-ticket'];
export const keychainStyle = (s) => (KEYCHAIN_STYLES.includes(s) ? s : '2027');

export const KEYCHAIN_BANDS = ['back', 'middle', 'face', 'top'];
export const DEFAULT_KEYCHAIN_COLORS = { back: 'black', middle: 'white', face: 'beige', top: 'black' };

/** Validated { back, middle, face, top }; anything missing keeps the original colour. */
export function keychainColors(input) {
  const out = { ...DEFAULT_KEYCHAIN_COLORS };
  if (input == null) return out;
  if (typeof input !== 'object') throw new Error('Pick the colours from the list.');
  for (const band of KEYCHAIN_BANDS) {
    if (input[band] == null) continue;
    if (!KEYCHAIN_COLORS.includes(input[band])) throw new Error('Pick the colours from the list.');
    out[band] = input[band];
  }
  if (out.top === out.face) throw new Error('The numbers and the face are the same colour, so nothing would show. Pick two different colours.');
  return out;
}
