// Read the authored resolution (DPI) out of an image file's own metadata.
//
// Why this exists: the gang sheet builder used to size every imported design
// with `pxToInches()`, which divides the pixel count by the hardcoded 300 DPI
// constant and then clamped the result into a 6"–10" band. That threw away the
// physical size the customer actually authored — a 4" left-chest logo exported
// at a genuine 300 DPI (1200px) came in at 6" wide and got a "200 DPI / Low
// Res" badge, and a 16" full front came in at 10". Only designs that happened
// to land between 6" and 10" survived the trip.
//
// PNG carries resolution in the optional `pHYs` chunk, JPEG in the JFIF APP0
// segment. Both are read here from the raw bytes.
//
// IMPORTANT: read this from the ORIGINAL File, before the builder's
// `trimTransparentPadding()` step. That re-encodes through a <canvas>, and
// canvas export strips all ancillary chunks — the pHYs data is gone from the
// resulting data URL. The trimmed pixel count is still correct to divide by
// the authored DPI, because trimming removes real transparent pixels and so
// genuinely shrinks the physical design.

/** Metres per inch — pHYs stores pixels-per-metre when its unit byte is 1. */
const METRES_PER_INCH = 0.0254;

/**
 * Resolutions we treat as "the exporter didn't actually know".
 *
 * 72 and 96 are what image tools stamp in by default when no print intent was
 * ever set (screen conventions), so honouring them literally would be worse
 * than guessing: a 3000px web export tagged 72 DPI would claim to be 41.7"
 * wide and blow past the roll. Anything else — including a deliberate 150 or
 * 600 — is taken at face value.
 */
const UNTRUSTWORTHY_DPI = new Set([72, 96]);

/** Sanity bounds. Outside these the metadata is corrupt or nonsensical. */
const MIN_PLAUSIBLE_DPI = 30;
const MAX_PLAUSIBLE_DPI = 2400;

function isUsableDpi(dpi: number | null): dpi is number {
  if (dpi === null || !Number.isFinite(dpi) || dpi <= 0) return false;
  if (dpi < MIN_PLAUSIBLE_DPI || dpi > MAX_PLAUSIBLE_DPI) return false;
  return !UNTRUSTWORTHY_DPI.has(Math.round(dpi));
}

/**
 * Read `len` bytes as ASCII. Indexing a Uint8Array is `number | undefined`
 * under noUncheckedIndexedAccess, so bounds are checked up front and missing
 * bytes coerce to 0 rather than widening the type at every call site.
 */
function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start + len > bytes.length) return '';
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i] ?? 0);
  return out;
}

/**
 * Parse the horizontal DPI out of a PNG's `pHYs` chunk.
 * Returns null when the chunk is absent or uses an unspecified unit.
 */
export function readPngDpi(buf: ArrayBuffer): number | null {
  const bytes = new Uint8Array(buf);
  // 8-byte PNG signature
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || SIG.some((b, i) => bytes[i] !== b)) return null;

  const view = new DataView(buf);
  let off = 8;
  // Walk the chunk list. pHYs must appear before IDAT, so stop there rather
  // than scanning megabytes of compressed pixel data.
  while (off + 8 <= bytes.length) {
    const len = view.getUint32(off);
    const type = readAscii(bytes, off + 4, 4);
    if (type === 'pHYs') {
      if (off + 8 + 9 > bytes.length) return null;
      const ppuX = view.getUint32(off + 8);
      const unit = bytes[off + 16];
      if (unit !== 1) return null; // 0 = aspect ratio only, no physical size
      return ppuX * METRES_PER_INCH;
    }
    if (type === 'IDAT' || type === 'IEND') return null;
    off += 12 + len; // length + type + data + CRC
  }
  return null;
}

/**
 * Parse the horizontal DPI out of a JPEG's JFIF APP0 segment.
 * Handles both dots-per-inch (unit 1) and dots-per-cm (unit 2).
 */
export function readJpegDpi(buf: ArrayBuffer): number | null {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  const view = new DataView(buf);
  let off = 2;
  while (off + 4 <= bytes.length) {
    if (bytes[off] !== 0xff) return null; // not a marker boundary; bail
    const marker = bytes[off + 1];
    if (marker === 0xd8 || marker === 0xd9) { off += 2; continue; }
    const segLen = view.getUint16(off + 2);
    if (marker === 0xe0 && off + 4 + 12 <= bytes.length) {
      // APP0: "JFIF\0", version (2), units (1), Xdensity (2), Ydensity (2)
      const tag = readAscii(bytes, off + 4, 4);
      if (tag === 'JFIF') {
        const units = bytes[off + 11];
        const xDensity = view.getUint16(off + 12);
        if (!xDensity) return null;
        if (units === 1) return xDensity;          // dots per inch
        if (units === 2) return xDensity * 2.54;   // dots per cm
        return null;                               // 0 = aspect ratio only
      }
    }
    if (marker === 0xda) return null; // start of scan — no metadata past here
    off += 2 + segLen;
  }
  return null;
}

/** How much of a file we need to find resolution metadata. */
const HEAD_BYTES = 65536;

/**
 * Point a Spaces URL at the CDN edge, which is the only one of the two hosts
 * that answers with CORS headers.
 *
 * `publicUrl()` on the server builds `<bucket>.<region>.cdn.digitaloceanspaces.com`,
 * but older rows still hold the direct `<bucket>.<region>.digitaloceanspaces.com`
 * form from before that was centralised. The direct host serves the bytes fine
 * — an `<img>` tag never cares — but returns no `access-control-allow-origin`,
 * so a `fetch()` against it is blocked and we'd silently lose the DPI. Both
 * hosts serve identical objects, so rewriting is safe.
 *
 * Anything that isn't a Spaces URL passes through untouched.
 */
function corsableSpacesUrl(url: string): string {
  return url.replace(
    /^(https:\/\/[a-z0-9-]+\.[a-z0-9-]+)\.digitaloceanspaces\.com\//i,
    '$1.cdn.digitaloceanspaces.com/',
  );
}

/**
 * Read the authored DPI from a File, or null when the file doesn't declare a
 * trustworthy one. Only the head of the file is read — resolution metadata
 * always lives near the front, so a 300 MB artwork file costs us 64 KB.
 */
export async function readImageDpiFromFile(file: File): Promise<number | null> {
  try {
    const head = await file.slice(0, HEAD_BYTES).arrayBuffer();
    const dpi = readPngDpi(head) ?? readJpegDpi(head);
    return isUsableDpi(dpi) ? Math.round(dpi) : null;
  } catch {
    return null; // unreadable metadata must never block an import
  }
}

/**
 * Same, for a design that arrives as a URL rather than a File — the Design Lab
 * library, a past quote, a DTF order, the art library.
 *
 * Streams the response and stops after the first 64 KB instead of sending a
 * Range header. Our Spaces CDN does allow `range` on preflight, but a plain
 * GET is a CORS-simple request: no preflight round trip, and it keeps working
 * if a design ever gets served from a host with a stricter policy.
 *
 * Returns null on any failure — a cross-origin block, a 404, an object with no
 * metadata. Callers fall back to the legacy sizing heuristic, so a failure here
 * is never worse than the old behaviour.
 */
export async function readImageDpiFromUrl(url: string): Promise<number | null> {
  try {
    const res = await fetch(corsableSpacesUrl(url), { mode: 'cors', credentials: 'omit' });
    if (!res.ok || !res.body) return null;

    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let got = 0;
    try {
      while (got < HEAD_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) { parts.push(value); got += value.length; }
      }
    } finally {
      // Stop the transfer; we only ever wanted the header.
      void reader.cancel().catch(() => {});
    }
    if (!got) return null;

    const head = new Uint8Array(got);
    let o = 0;
    for (const p of parts) { head.set(p, o); o += p.length; }

    const dpi = readPngDpi(head.buffer) ?? readJpegDpi(head.buffer);
    return isUsableDpi(dpi) ? Math.round(dpi) : null;
  } catch {
    return null;
  }
}

/**
 * Write a pHYs chunk into a PNG data URL, replacing any existing one.
 *
 * The builder trims transparent padding before upload, and that trip through a
 * <canvas> drops every ancillary chunk — so a design uploaded to the library
 * arrives there with its resolution already destroyed, and re-importing it
 * later has nothing to read. Re-stamping the authored DPI onto the trimmed
 * bytes keeps the physical size recoverable.
 *
 * Trimming does not change the DPI: it removes genuinely empty pixels, so the
 * design is physically smaller at the same resolution.
 *
 * Returns the input unchanged if it isn't a PNG data URL or anything fails —
 * never block an upload over metadata.
 */
export function stampPngDpi(dataUrl: string, dpi: number): string {
  try {
    if (!dataUrl.startsWith('data:image/png;base64,')) return dataUrl;
    if (!isUsableDpi(dpi)) return dataUrl;

    const b64 = dataUrl.slice('data:image/png;base64,'.length);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

    const view = new DataView(bytes.buffer);
    // Walk to the end of IHDR, dropping any pHYs we find on the way.
    let off = 8;
    let insertAt = -1;
    const drop: Array<[number, number]> = [];
    while (off + 8 <= bytes.length) {
      const len = view.getUint32(off);
      const type = readAscii(bytes, off + 4, 4);
      const total = 12 + len;
      if (type === 'IHDR') insertAt = off + total;
      else if (type === 'pHYs') drop.push([off, total]);
      if (type === 'IDAT' || type === 'IEND') break;
      off += total;
    }
    if (insertAt < 0) return dataUrl; // no IHDR — not a PNG we understand

    const ppm = Math.round(dpi / METRES_PER_INCH);
    const data = new Uint8Array(9);
    const ddv = new DataView(data.buffer);
    ddv.setUint32(0, ppm);
    ddv.setUint32(4, ppm);
    data[8] = 1; // unit: metres
    const chunk = buildPngChunk('pHYs', data);

    // Assemble: everything up to insertAt, the new chunk, then the rest minus
    // any old pHYs.
    const keep: Uint8Array[] = [bytes.subarray(0, insertAt), chunk];
    let cursor = insertAt;
    for (const [start, total] of drop) {
      if (start < cursor) continue;
      keep.push(bytes.subarray(cursor, start));
      cursor = start + total;
    }
    keep.push(bytes.subarray(cursor));

    const outLen = keep.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(outLen);
    let o = 0;
    for (const p of keep) { out.set(p, o); o += p.length; }

    let s = '';
    for (let i = 0; i < out.length; i++) s += String.fromCharCode(out[i] ?? 0);
    return `data:image/png;base64,${btoa(s)}`;
  } catch {
    return dataUrl;
  }
}

/** CRC-32 over a PNG chunk's type+data, per the PNG spec. */
function pngCrc32(buf: Uint8Array): number {
  let c: number;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ (buf[n] ?? 0)) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const t = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(t, 4);
  out.set(data, 8);
  const body = new Uint8Array(4 + data.length);
  body.set(t, 0);
  body.set(data, 4);
  dv.setUint32(8 + data.length, pngCrc32(body));
  return out;
}
