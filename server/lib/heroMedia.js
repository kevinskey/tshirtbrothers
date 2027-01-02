// Rules for the homepage hero (admin: Marketing > Homepage Hero), kept
// free of Express and the database so they can be tested on their own.

import crypto from 'node:crypto';

export const HERO_PREFIX = 'hero-slides/';

// What the browser may upload, and how big. Images are shown full-bleed on
// a phone, video is streamed on mobile data: the caps are about the
// visitor's connection, not about what Spaces can hold.
const KINDS = {
  'image/jpeg': { type: 'image', ext: 'jpg' },
  'image/png': { type: 'image', ext: 'png' },
  'image/webp': { type: 'image', ext: 'webp' },
  'image/gif': { type: 'image', ext: 'gif' },
  'video/mp4': { type: 'video', ext: 'mp4' },
  'video/webm': { type: 'video', ext: 'webm' },
  // iPhone camera files. Plays in Safari; Chrome plays it only when the
  // clip is H.264 inside, which the admin page warns about.
  'video/quicktime': { type: 'video', ext: 'mov' },
};
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 150 * 1024 * 1024;

const mb = (n) => Math.round(n / 1024 / 1024);

/** Decide where an upload goes, or say why it can't be taken. */
export function heroUploadPlan({ contentType, size } = {}) {
  const kind = KINDS[String(contentType || '').toLowerCase()];
  if (!kind) {
    return { error: 'Use a JPG, PNG, WebP or GIF image, or an MP4, WebM or MOV video.' };
  }
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return { error: 'That file is empty.' };
  const max = kind.type === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (bytes > max) {
    return { error: `That ${kind.type} is ${mb(bytes)} MB. The limit is ${mb(max)} MB.` };
  }
  const month = new Date().toISOString().slice(0, 7);
  return {
    type: kind.type,
    contentType: String(contentType).toLowerCase(),
    key: `${HERO_PREFIX}v5/${month}/${crypto.randomUUID()}.${kind.ext}`,
  };
}

export const HERO_DEFAULTS = { enabled: false, show_on: 'phones', interval_sec: 5, shape: 'wide' };
const SHOW_ON = ['phones', 'all'];
const SHAPES = ['wide', 'standard', 'square'];

/** Settings as saved: unknown values fall back to what is already there. */
export function cleanHeroSettings(input = {}, current = HERO_DEFAULTS) {
  const sec = Math.round(Number(input.interval_sec));
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : !!current.enabled,
    show_on: SHOW_ON.includes(input.show_on) ? input.show_on : current.show_on,
    interval_sec: Number.isFinite(sec) ? Math.min(20, Math.max(2, sec)) : current.interval_sec,
    shape: SHAPES.includes(input.shape) ? input.shape : current.shape,
  };
}

/** A web address a slide may show: https only. Returns '' when it isn't. */
export function cleanMediaUrl(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 2000) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch { return ''; }
}

/**
 * Where a slide goes when tapped: a page on this site ("/shop") or an
 * https address. Anything else (javascript:, "//evil.example") is dropped.
 */
export function cleanLinkUrl(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 2000) return null;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  return cleanMediaUrl(s) || null;
}

export function cleanMediaType(value) {
  return value === 'video' ? 'video' : 'image';
}
