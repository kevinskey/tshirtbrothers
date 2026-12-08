// Run: npm run test:gangsheet-dpi   (from client/)
//
// Tests the authored-DPI reader in src/lib/gangsheet/imageDpi.ts, which the
// gang sheet builder uses to size an imported design.
//
// Why this is worth testing: before this existed, the builder sized every
// import by dividing the pixel count by a hardcoded 300 and then clamping the
// result into a 6"–10" band. A 4" left-chest logo exported at a genuine 300
// DPI (1200px) landed on the sheet at 6" wide and was badged "200 DPI / Low
// Res"; a 16" full front landed at 10". Only designs that happened to fall
// between 6" and 10" came in correctly. The failure mode is silent — nothing
// errors, the customer just gets a design printed at the wrong physical size.
//
// Same approach as referral.test.mjs: the client has no test runner, so this
// transpiles the real TS with esbuild and drives the real exported functions
// rather than a copy of their logic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const built = await esbuild.build({
  entryPoints: [new URL('../src/lib/gangsheet/imageDpi.ts', import.meta.url).pathname],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
});
const tmp = join(tmpdir(), 'tsb-gangsheet-dpi-test.mjs');
writeFileSync(tmp, built.outputFiles[0].text);
const { readPngDpi, readJpegDpi, readImageDpiFromFile, readImageDpiFromUrl, stampPngDpi } = await import(tmp);

// ── fixture builders: real bytes, not mocks ──────────────────────────────
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const t = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(t, 4);
  out.set(data, 8);
  const body = new Uint8Array(4 + data.length);
  body.set(t, 0); body.set(data, 4);
  dv.setUint32(8 + data.length, crc32(body));
  return out;
}

/** Minimal PNG, optionally carrying a pHYs chunk. */
function makePng({ dpi, unit = 1 } = {}) {
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, 100); idv.setUint32(4, 100);
  ihdr[8] = 8; ihdr[9] = 6;
  parts.push(chunk('IHDR', ihdr));

  if (dpi !== undefined) {
    const phys = new Uint8Array(9);
    const dv = new DataView(phys.buffer);
    const ppm = Math.round(dpi / 0.0254);
    dv.setUint32(0, ppm); dv.setUint32(4, ppm);
    phys[8] = unit;
    parts.push(chunk('pHYs', phys));
  }
  parts.push(chunk('IDAT', new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])));
  parts.push(chunk('IEND', new Uint8Array(0)));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

/** Minimal JPEG with a JFIF APP0 density record. */
function makeJpeg(density, units) {
  const out = new Uint8Array(22);
  const dv = new DataView(out.buffer);
  out[0] = 0xff; out[1] = 0xd8;
  out[2] = 0xff; out[3] = 0xe0;
  dv.setUint16(4, 16);
  out.set(new TextEncoder().encode('JFIF'), 6);
  out[10] = 0;
  out[11] = 1; out[12] = 2;
  out[13] = units;
  dv.setUint16(14, density);
  dv.setUint16(16, density);
  out[20] = 0xff; out[21] = 0xda;
  return out.buffer;
}

const asFile = (buf, name, type) => new File([buf], name, { type });

// ── PNG pHYs ─────────────────────────────────────────────────────────────
test('readPngDpi: reads a genuine 300 DPI pHYs chunk', () => {
  assert.equal(Math.round(readPngDpi(makePng({ dpi: 300 }))), 300);
});

test('readPngDpi: reads 600 DPI', () => {
  assert.equal(Math.round(readPngDpi(makePng({ dpi: 600 }))), 600);
});

test('readPngDpi: null when no pHYs chunk', () => {
  assert.equal(readPngDpi(makePng()), null);
});

test('readPngDpi: null when unit byte means aspect-ratio-only', () => {
  assert.equal(readPngDpi(makePng({ dpi: 300, unit: 0 })), null);
});

test('readPngDpi: null for non-PNG bytes rather than throwing', () => {
  assert.equal(readPngDpi(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer), null);
});

test('readPngDpi: null for an empty buffer', () => {
  assert.equal(readPngDpi(new Uint8Array(0).buffer), null);
});

// ── JPEG JFIF ────────────────────────────────────────────────────────────
test('readJpegDpi: reads dots-per-inch (unit 1)', () => {
  assert.equal(readJpegDpi(makeJpeg(300, 1)), 300);
});

test('readJpegDpi: converts dots-per-cm (unit 2)', () => {
  assert.equal(Math.round(readJpegDpi(makeJpeg(118, 2))), 300);
});

test('readJpegDpi: null when units mean aspect-ratio-only', () => {
  assert.equal(readJpegDpi(makeJpeg(300, 0)), null);
});

test('readJpegDpi: null for non-JPEG bytes', () => {
  assert.equal(readJpegDpi(makePng({ dpi: 300 })), null);
});

// ── File-level policy ────────────────────────────────────────────────────
test('readImageDpiFromFile: returns authored DPI for a 300 DPI PNG', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 300 }), 'a.png', 'image/png')), 300);
});

test('readImageDpiFromFile: treats 72 DPI as "no print intent"', async () => {
  // A 3000px web export tagged 72 would otherwise claim to be 41.7" wide.
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 72 }), 'a.png', 'image/png')), null);
});

test('readImageDpiFromFile: treats 96 DPI the same way', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 96 }), 'a.png', 'image/png')), null);
});

test('readImageDpiFromFile: still honours a deliberate 150 DPI', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 150 }), 'a.png', 'image/png')), 150);
});

test('readImageDpiFromFile: rejects implausibly high DPI as corrupt', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 50000 }), 'a.png', 'image/png')), null);
});

test('readImageDpiFromFile: rejects implausibly low DPI', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng({ dpi: 5 }), 'a.png', 'image/png')), null);
});

test('readImageDpiFromFile: null (not a throw) when metadata is absent', async () => {
  assert.equal(await readImageDpiFromFile(asFile(makePng(), 'a.png', 'image/png')), null);
});

// ── The reported bug, as a regression guard ──────────────────────────────
// Mirrors the sizing decision in addDesignToCanvas.
const MAX_PRINTABLE = 22 - 0.1 * 2;
function importedWidth(px, dpi) {
  if (dpi) return Math.min(px / dpi, MAX_PRINTABLE);
  return Math.max(6, Math.min(px / 300, 10)); // legacy heuristic
}

for (const [label, px, expectedIn] of [
  ['4in left chest', 1200, 4],
  ['5in small logo', 1500, 5],
  ['3in design', 900, 3],
  ['12in large', 3600, 12],
  ['16in full front', 4800, 16],
]) {
  test(`import sizing: ${label} comes in at its authored size`, () => {
    assert.ok(Math.abs(importedWidth(px, 300) - expectedIn) < 1e-9,
      `expected ${expectedIn}", got ${importedWidth(px, 300)}"`);
  });
}

test('import sizing: proves the old behaviour was wrong for a 4in logo', () => {
  assert.equal(importedWidth(1200, null), 6); // legacy forced it to 6"
  assert.equal(importedWidth(1200, 300), 4);  // now correct
});

test('import sizing: clamps a design wider than the roll', () => {
  assert.equal(importedWidth(9000, 300), MAX_PRINTABLE); // 30" onto a 22" roll
});

test('import sizing: falls back to the heuristic with no metadata', () => {
  assert.equal(importedWidth(1200, null), 6);
});

// ── stampPngDpi: put back what the canvas trim destroyed ─────────────────
const toDataUrl = (buf) => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return 'data:image/png;base64,' + Buffer.from(s, 'binary').toString('base64');
};
const fromDataUrl = (u) =>
  Uint8Array.from(Buffer.from(u.split(',')[1], 'base64')).buffer;

test('stampPngDpi: a stripped PNG round-trips back to 300 DPI', () => {
  const stripped = toDataUrl(makePng());               // no pHYs, as canvas emits
  assert.equal(readPngDpi(fromDataUrl(stripped)), null);
  const stamped = stampPngDpi(stripped, 300);
  assert.equal(Math.round(readPngDpi(fromDataUrl(stamped))), 300);
});

test('stampPngDpi: replaces an existing pHYs rather than duplicating it', () => {
  const stamped = stampPngDpi(toDataUrl(makePng({ dpi: 150 })), 600);
  const buf = fromDataUrl(stamped);
  assert.equal(Math.round(readPngDpi(buf)), 600);
  // exactly one pHYs chunk survives
  const bytes = new Uint8Array(buf);
  let count = 0;
  for (let i = 0; i < bytes.length - 4; i++) {
    if (String.fromCharCode(bytes[i], bytes[i+1], bytes[i+2], bytes[i+3]) === 'pHYs') count++;
  }
  assert.equal(count, 1);
});

test('stampPngDpi: leaves non-PNG data URLs untouched', () => {
  const jpg = 'data:image/jpeg;base64,AAAA';
  assert.equal(stampPngDpi(jpg, 300), jpg);
});

test('stampPngDpi: refuses to stamp an untrustworthy DPI', () => {
  const stripped = toDataUrl(makePng());
  assert.equal(stampPngDpi(stripped, 72), stripped);
});

test('stampPngDpi: output is still a decodable PNG (chunk walk reaches IEND)', () => {
  const bytes = new Uint8Array(fromDataUrl(stampPngDpi(toDataUrl(makePng()), 300)));
  const dv = new DataView(bytes.buffer);
  let off = 8, sawIHDR = false, sawIEND = false;
  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(bytes[off+4], bytes[off+5], bytes[off+6], bytes[off+7]);
    if (type === 'IHDR') sawIHDR = true;
    if (type === 'IEND') { sawIEND = true; break; }
    off += 12 + len;
  }
  assert.ok(sawIHDR, 'IHDR present');
  assert.ok(sawIEND, 'chunk walk reached IEND -- lengths are self-consistent');
});

// ── readImageDpiFromUrl ──────────────────────────────────────────────────
test('readImageDpiFromUrl: reads DPI from a streamed response', async () => {
  const buf = makePng({ dpi: 300 });
  globalThis.fetch = async () => new Response(buf, { status: 200 });
  assert.equal(await readImageDpiFromUrl('https://example.test/a.png'), 300);
});

test('readImageDpiFromUrl: null on a non-ok response', async () => {
  globalThis.fetch = async () => new Response('nope', { status: 404 });
  assert.equal(await readImageDpiFromUrl('https://example.test/missing.png'), null);
});

test('readImageDpiFromUrl: null when fetch throws (CORS block)', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await readImageDpiFromUrl('https://example.test/blocked.png'), null);
});

test('readImageDpiFromUrl: null for an object with no metadata', async () => {
  globalThis.fetch = async () => new Response(makePng(), { status: 200 });
  assert.equal(await readImageDpiFromUrl('https://example.test/plain.png'), null);
});

// ── Spaces CDN rewrite (the direct bucket host sends no CORS headers) ────
test('readImageDpiFromUrl: rewrites a direct Spaces URL to the CDN host', async () => {
  let seen = null;
  globalThis.fetch = async (u) => { seen = u; return new Response(makePng({ dpi: 300 }), { status: 200 }); };
  await readImageDpiFromUrl('https://tshirtbrothers.atl1.digitaloceanspaces.com/designs/a.png');
  assert.equal(seen, 'https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/designs/a.png');
});

test('readImageDpiFromUrl: leaves an already-CDN URL alone', async () => {
  let seen = null;
  globalThis.fetch = async (u) => { seen = u; return new Response(makePng({ dpi: 300 }), { status: 200 }); };
  const cdn = 'https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/designs/a.png';
  await readImageDpiFromUrl(cdn);
  assert.equal(seen, cdn);
});

test('readImageDpiFromUrl: leaves a non-Spaces URL alone', async () => {
  let seen = null;
  globalThis.fetch = async (u) => { seen = u; return new Response(makePng({ dpi: 300 }), { status: 200 }); };
  await readImageDpiFromUrl('https://example.test/x.png');
  assert.equal(seen, 'https://example.test/x.png');
});
