// Run: node --test server/lib/heroMedia.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  heroUploadPlan, cleanHeroSettings, cleanMediaUrl, cleanLinkUrl, cleanMediaType,
  HERO_DEFAULTS, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES,
} from './heroMedia.js';

test('an image upload gets a key under hero-slides/ with the right extension', () => {
  const p = heroUploadPlan({ contentType: 'image/jpeg', size: 300_000 });
  assert.equal(p.type, 'image');
  assert.match(p.key, /^hero-slides\/v5\/\d{4}-\d{2}\/[0-9a-f-]{36}\.jpg$/);
});

test('a video upload is recognised, including an iPhone .mov', () => {
  assert.equal(heroUploadPlan({ contentType: 'video/mp4', size: 5_000_000 }).type, 'video');
  assert.match(heroUploadPlan({ contentType: 'video/quicktime', size: 5_000_000 }).key, /\.mov$/);
});

test('the file name never reaches the key', () => {
  const p = heroUploadPlan({ contentType: 'image/png', size: 10, filename: '../../etc/passwd' });
  assert.ok(!p.key.includes('..') && !p.key.includes('passwd'));
});

test('other file types, empty files and oversize files are refused with a reason', () => {
  assert.match(heroUploadPlan({ contentType: 'application/pdf', size: 10 }).error, /JPG/);
  assert.match(heroUploadPlan({ contentType: 'image/svg+xml', size: 10 }).error, /JPG/);
  assert.match(heroUploadPlan({ contentType: 'image/png', size: 0 }).error, /empty/);
  assert.match(heroUploadPlan({ contentType: 'image/png', size: MAX_IMAGE_BYTES + 1 }).error, /limit is 15 MB/);
  assert.match(heroUploadPlan({ contentType: 'video/mp4', size: MAX_VIDEO_BYTES + 1 }).error, /limit is 150 MB/);
  assert.ok(heroUploadPlan().error);
});

test('the hero is off until someone turns it on', () => {
  assert.equal(HERO_DEFAULTS.enabled, false);
  assert.deepEqual(cleanHeroSettings({}), HERO_DEFAULTS);
});

test('settings keep known values, clamp the timer and ignore nonsense', () => {
  const s = cleanHeroSettings({ enabled: true, show_on: 'all', interval_sec: 99, shape: 'square' });
  assert.deepEqual(s, { enabled: true, show_on: 'all', interval_sec: 20, shape: 'square' });
  assert.equal(cleanHeroSettings({ interval_sec: 0 }).interval_sec, 2);
  const kept = cleanHeroSettings({ enabled: 'yes', show_on: 'tv', interval_sec: 'x', shape: 'round' }, s);
  assert.deepEqual(kept, s);
});

test('media addresses must be https', () => {
  assert.equal(cleanMediaUrl('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.equal(cleanMediaUrl('http://cdn.example.com/a.jpg'), '');
  assert.equal(cleanMediaUrl('javascript:alert(1)'), '');
  assert.equal(cleanMediaUrl(''), '');
  assert.equal(cleanMediaUrl(null), '');
});

test('links may be a page on this site or an https address, nothing else', () => {
  assert.equal(cleanLinkUrl('/shop?category=Hoodies'), '/shop?category=Hoodies');
  assert.equal(cleanLinkUrl('https://example.com/x'), 'https://example.com/x');
  assert.equal(cleanLinkUrl('//evil.example/x'), null);
  assert.equal(cleanLinkUrl('javascript:alert(1)'), null);
  assert.equal(cleanLinkUrl('   '), null);
});

test('a slide is an image unless it says video', () => {
  assert.equal(cleanMediaType('video'), 'video');
  assert.equal(cleanMediaType('audio'), 'image');
  assert.equal(cleanMediaType(undefined), 'image');
});
