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
export const MAX_NAME_LENGTH = 22;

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
  if (value.length > MAX_NAME_LENGTH) throw new Error(`Keep the name to ${MAX_NAME_LENGTH} characters so the letters stay thick enough to print.`);
  if (!/^[\x20-\x7E]+$/.test(value)) throw new Error('Use plain letters, numbers and punctuation in the name.');
  return value;
}
