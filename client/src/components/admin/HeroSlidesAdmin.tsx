// Admin > Marketing > Homepage Hero. The shop puts images and videos here;
// the homepage shows the active ones above the headline (one = a single
// picture or looping video, two or more = a slideshow). Nothing shows until
// the switch at the top is on.
import { useEffect, useMemo, useState } from 'react';
import {
  Loader2, Plus, Trash2, Image as ImageIcon, X, ArrowUp, ArrowDown, Film, AlertTriangle,
} from 'lucide-react';
import HeroMedia, { HERO_SHAPES, type HeroSettings, type HeroSlide } from '@/components/home/HeroMedia';

interface Slide extends HeroSlide {
  sort_order: number;
  active: boolean;
}

interface SpacesFile {
  key: string;
  url: string;
  size: number;
  type?: 'image' | 'video';
}

const DEFAULT_SETTINGS: HeroSettings = { enabled: false, show_on: 'phones', interval_sec: 5, shape: 'wide' };
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime';
// Past this a video is slow to start on a phone's data connection.
const HEAVY_VIDEO_BYTES = 20 * 1024 * 1024;

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}`,
  };
}

async function errorText(r: Response, fallback: string): Promise<string> {
  const j = await r.json().catch(() => null) as { error?: string } | null;
  return j?.error || fallback;
}

/** Send a file straight to storage, reporting progress as 0..1. */
function putFile(url: string, file: Blob, contentType: string, onProgress: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('x-amz-acl', 'public-read');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.send(file);
  });
}

/** Ask for an upload address, send the file, return where it now lives. */
async function uploadHeroFile(file: Blob, contentType: string, onProgress: (f: number) => void): Promise<string> {
  const sign = await fetch('/api/admin/hero-slides/upload-url', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ contentType, size: file.size }),
  });
  if (!sign.ok) throw new Error(await errorText(sign, 'Could not start the upload'));
  const { uploadUrl, fileUrl, contentType: signedType } = await sign.json() as { uploadUrl: string; fileUrl: string; contentType: string };
  await putFile(uploadUrl, file, signedType, onProgress);
  return fileUrl;
}

/**
 * A still from the start of a video, used as its poster. Null when this
 * browser cannot decode the file, which is also a sign some visitors'
 * browsers will not play it.
 */
async function videoPoster(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = url;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 10_000);
      v.onloadeddata = () => { clearTimeout(t); resolve(); };
      v.onerror = () => { clearTimeout(t); reject(new Error('cannot decode')); };
    });
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 3000);
      v.onseeked = () => { clearTimeout(t); resolve(); };
      v.currentTime = Math.min(0.5, (v.duration || 1) / 2);
    });
    if (!v.videoWidth || !v.videoHeight) return null;
    const scale = Math.min(1, 1280 / v.videoWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    return await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.82));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const btn = 'rounded-lg border px-3 py-2 text-sm font-semibold transition';
const btnOn = 'border-orange-500 bg-orange-50 text-orange-700';
const btnOff = 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50';

export default function HeroSlidesAdmin() {
  const [slides, setSlides] = useState<Slide[]>([]);
  const [settings, setSettings] = useState<HeroSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [available, setAvailable] = useState<SpacesFile[]>([]);
  const [upload, setUpload] = useState<{ name: string; done: number; total: number; progress: number } | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);

  function flash(kind: 'ok' | 'err' | 'warn', text: string) {
    setToast({ kind, text });
    setTimeout(() => setToast(null), kind === 'ok' ? 3000 : 9000);
  }

  async function load() {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/hero-slides', { headers: authHeaders() });
      if (!r.ok) throw new Error(await errorText(r, 'Failed to load'));
      const d = await r.json() as { slides?: Slide[]; settings?: HeroSettings };
      setSlides(d.slides || []);
      if (d.settings) setSettings(d.settings);
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  // Each change saves itself; the screen shows the saved value, so a failed
  // save snaps back instead of pretending it worked.
  async function saveSettings(change: Partial<HeroSettings>) {
    const before = settings;
    setSettings({ ...settings, ...change });
    try {
      const r = await fetch('/api/admin/hero-slides/settings', {
        method: 'PUT', headers: authHeaders(), body: JSON.stringify(change),
      });
      if (!r.ok) throw new Error(await errorText(r, 'Could not save'));
      const d = await r.json() as { settings: HeroSettings };
      setSettings(d.settings);
      if (change.enabled !== undefined) {
        flash('ok', d.settings.enabled ? 'The hero is now on the homepage.' : 'The hero is off. The homepage is back to normal.');
      }
    } catch (err) {
      setSettings(before);
      flash('err', err instanceof Error ? err.message : 'Could not save');
    }
  }

  async function openPicker() {
    setPickerOpen(true);
    if (available.length === 0) {
      try {
        const r = await fetch('/api/admin/hero-slides/available', { headers: authHeaders() });
        const d = await r.json() as { files?: SpacesFile[] };
        setAvailable(d.files || []);
      } catch (err) {
        flash('err', err instanceof Error ? err.message : 'Failed to load files');
      }
    }
  }

  async function addSlide(body: { image_url: string; media_type: 'image' | 'video'; poster_url?: string | null; label?: string }, order: number) {
    const r = await fetch('/api/admin/hero-slides', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ ...body, sort_order: order }),
    });
    if (!r.ok) throw new Error(await errorText(r, 'Could not add the slide'));
    return await r.json() as Slide;
  }

  function nextOrder(list: Slide[]) {
    return (list.length ? Math.max(...list.map((s) => s.sort_order)) : 0) + 10;
  }

  async function pickFromSpaces(f: SpacesFile) {
    setPickerOpen(false);
    try {
      const added = await addSlide({ image_url: f.url, media_type: f.type === 'video' ? 'video' : 'image' }, nextOrder(slides));
      setSlides((prev) => [...prev, added]);
      flash('ok', 'Added');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Add failed');
    }
  }

  async function handleFiles(files: File[]) {
    let list = slides;
    const problems: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      const isVideo = file.type.startsWith('video/');
      setUpload({ name: file.name, done: i, total: files.length, progress: 0 });
      try {
        let poster: string | null = null;
        if (isVideo) {
          const still = await videoPoster(file);
          if (still) {
            poster = await uploadHeroFile(still, 'image/jpeg', () => {});
          } else {
            problems.push(`"${file.name}" was added, but this browser could not play it, so it may not play for every visitor. An MP4 (H.264) is the safest kind.`);
          }
          if (file.size > HEAVY_VIDEO_BYTES) {
            problems.push(`"${file.name}" is ${Math.round(file.size / 1024 / 1024)} MB and will be slow to start on a phone. Under 20 MB is better.`);
          }
        }
        const url = await uploadHeroFile(file, file.type, (f) => setUpload({ name: file.name, done: i, total: files.length, progress: f }));
        const added = await addSlide({
          image_url: url,
          media_type: isVideo ? 'video' : 'image',
          poster_url: poster,
          label: file.name.replace(/\.[^.]+$/, '').slice(0, 80),
        }, nextOrder(list));
        list = [...list, added];
        setSlides(list);
      } catch (err) {
        problems.push(`"${file.name}": ${err instanceof Error ? err.message : 'upload failed'}`);
      }
    }
    setUpload(null);
    if (problems.length) flash('warn', problems.join(' '));
    else flash('ok', files.length === 1 ? 'Added' : `${files.length} added`);
  }

  async function patch(id: number, body: Partial<Slide>) {
    const r = await fetch(`/api/admin/hero-slides/${id}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    if (r.ok) {
      const updated = await r.json() as Slide;
      setSlides((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } else {
      flash('err', await errorText(r, 'Update failed'));
      load();
    }
  }

  async function remove(id: number) {
    if (!confirm('Remove this from the hero? The file itself is kept and can be picked again later.')) return;
    const r = await fetch(`/api/admin/hero-slides/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (r.ok) {
      setSlides((prev) => prev.filter((s) => s.id !== id));
      flash('ok', 'Removed');
    } else {
      flash('err', 'Delete failed');
    }
  }

  async function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= slides.length) return;
    const a = slides[i]!;
    const b = slides[j]!;
    // Two slides can share a sort_order (older rows); swapping equal numbers
    // would do nothing, so give the pair distinct values in the new order.
    const lo = Math.min(a.sort_order, b.sort_order);
    const hi = Math.max(a.sort_order, b.sort_order, lo + 1);
    const [first, second] = dir === -1 ? [a, b] : [b, a];
    await Promise.all([patch(first.id, { sort_order: lo }), patch(second.id, { sort_order: hi })]);
    setSlides((prev) => [...prev].sort((x, y) => x.sort_order - y.sort_order || x.id - y.id));
  }

  const activeSlides = useMemo(() => slides.filter((s) => s.active), [slides]);

  if (loading) {
    return <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-orange-500" /></div>;
  }

  const kind = activeSlides.length === 0 ? 'Nothing to show yet'
    : activeSlides.length > 1 ? `Slideshow of ${activeSlides.length}`
      : activeSlides[0]!.media_type === 'video' ? 'One looping video' : 'One image';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-bold text-gray-900">Homepage Hero</h2>
        <p className="text-sm text-gray-600 mt-0.5 max-w-2xl">
          The picture at the top of the homepage, above &ldquo;Custom T-Shirts&rdquo;. Add one image or one video,
          or add several and they play as a slideshow.
        </p>
      </div>

      {toast && (
        <div role="status" className={`rounded-lg border px-4 py-2.5 text-sm flex gap-2 ${
          toast.kind === 'ok' ? 'border-green-200 bg-green-50 text-green-800'
            : toast.kind === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-red-200 bg-red-50 text-red-800'
        }`}>
          {toast.kind !== 'ok' && <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />}
          <span>{toast.text}</span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Settings */}
        <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-bold text-gray-900">Show the hero on the homepage</p>
              <p className="text-sm text-gray-600">
                {settings.enabled
                  ? (activeSlides.length ? 'On. Visitors see it now.' : 'On, but there is nothing active to show.')
                  : 'Off. The homepage looks the way it did before.'}
              </p>
            </div>
            <button type="button" role="switch" aria-checked={settings.enabled}
              aria-label="Show the hero on the homepage"
              onClick={() => saveSettings({ enabled: !settings.enabled })}
              className={`relative h-8 w-14 shrink-0 rounded-full transition ${settings.enabled ? 'bg-green-500' : 'bg-gray-300'}`}>
              <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${settings.enabled ? 'left-7' : 'left-1'}`} />
            </button>
          </div>

          <div>
            <p className="text-sm font-bold text-gray-900 mb-1.5">Where it shows</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => saveSettings({ show_on: 'phones' })}
                className={`${btn} ${settings.show_on === 'phones' ? btnOn : btnOff}`}>Phones only</button>
              <button type="button" onClick={() => saveSettings({ show_on: 'all' })}
                className={`${btn} ${settings.show_on === 'all' ? btnOn : btnOff}`}>Phones, tablets and computers</button>
            </div>
            <p className="text-xs text-gray-500 mt-1.5">
              On tablets and computers it takes the place of the product collage beside the headline.
            </p>
          </div>

          <div>
            <p className="text-sm font-bold text-gray-900 mb-1.5">Shape</p>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(HERO_SHAPES) as Array<HeroSettings['shape']>).map((k) => (
                <button key={k} type="button" onClick={() => saveSettings({ shape: k })}
                  className={`${btn} ${settings.shape === k ? btnOn : btnOff}`}>{HERO_SHAPES[k].label}</button>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-1.5">Pictures are cropped to fill this shape, so match it to your images.</p>
          </div>

          <div>
            <label htmlFor="hero-seconds" className="text-sm font-bold text-gray-900">Seconds per picture in a slideshow</label>
            <div className="mt-1.5 flex items-center gap-3">
              <input id="hero-seconds" type="range" min={2} max={20} step={1} value={settings.interval_sec}
                onChange={(e) => setSettings({ ...settings, interval_sec: Number(e.target.value) })}
                onMouseUp={(e) => saveSettings({ interval_sec: Number((e.target as HTMLInputElement).value) })}
                onTouchEnd={(e) => saveSettings({ interval_sec: Number((e.target as HTMLInputElement).value) })}
                onKeyUp={(e) => saveSettings({ interval_sec: Number((e.target as HTMLInputElement).value) })}
                className="w-56 accent-orange-500" />
              <span className="text-sm font-semibold text-gray-800 tabular-nums">{settings.interval_sec} sec</span>
            </div>
            <p className="text-xs text-gray-500 mt-1.5">A video in a slideshow plays to the end, then moves on.</p>
          </div>
        </div>

        {/* Preview */}
        <div>
          <p className="text-sm font-bold text-gray-900 mb-1.5">Preview on a phone <span className="font-normal text-gray-500">· {kind}</span></p>
          <div className="rounded-2xl border border-gray-300 bg-gray-100 overflow-hidden max-w-[340px]">
            {activeSlides.length > 0 ? (
              <HeroMedia slides={activeSlides} settings={settings} />
            ) : (
              <div className={`${HERO_SHAPES[settings.shape].cls} flex items-center justify-center text-sm text-gray-500 px-6 text-center`}>
                Add an image or video and it appears here.
              </div>
            )}
            <div className="px-4 py-4">
              <p className="text-[22px] leading-[1.05] font-black tracking-tight text-[#1f2a44]">Custom T-Shirts</p>
              <p className="text-[22px] leading-[1.05] font-black tracking-tight text-orange-600">Same-Day &amp; Rush.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Add */}
      <div className="flex items-center gap-2 flex-wrap">
        <label className={`inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-orange-600 ${upload ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}>
          {upload ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          {upload ? 'Uploading…' : 'Add images or videos'}
          <input type="file" accept={ACCEPT} multiple className="hidden" disabled={!!upload}
            onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              e.target.value = '';
              if (picked.length) handleFiles(picked);
            }} />
        </label>
        <button type="button" onClick={openPicker}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50">
          <ImageIcon className="h-4 w-4" /> Pick from past uploads
        </button>
        <span className="text-xs text-gray-500">JPG, PNG, WebP or GIF up to 15 MB. MP4, WebM or MOV up to 150 MB. Videos play without sound.</span>
      </div>

      {upload && (
        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
          <p className="text-sm text-gray-800">
            Uploading {upload.total > 1 ? `${upload.done + 1} of ${upload.total}: ` : ''}<span className="font-semibold">{upload.name}</span>
            <span className="tabular-nums"> · {Math.round(upload.progress * 100)}%</span>
          </p>
          <div className="mt-2 h-2 rounded-full bg-gray-200 overflow-hidden">
            <div className="h-full bg-orange-500 transition-all" style={{ width: `${Math.round(upload.progress * 100)}%` }} />
          </div>
        </div>
      )}

      {/* Slides */}
      {slides.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-gray-200 p-12 text-center text-gray-500">
          Nothing here yet. Add an image or a video to start.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {slides.map((s, i) => (
            <div key={s.id} className={`rounded-xl border bg-white overflow-hidden ${s.active ? 'border-gray-200' : 'border-gray-200 opacity-60'}`}>
              <div className="relative aspect-[16/10] bg-gray-100 flex items-center justify-center">
                {s.media_type === 'video' ? (
                  <video src={s.image_url} poster={s.poster_url ?? undefined} muted controls playsInline preload="metadata"
                    className="max-h-full max-w-full" />
                ) : (
                  <img src={s.image_url} alt={s.label || ''} loading="lazy" className="max-h-full max-w-full object-contain" />
                )}
                <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-bold text-white">
                  {s.media_type === 'video' ? <Film className="h-3 w-3" /> : <ImageIcon className="h-3 w-3" />}
                  {s.media_type === 'video' ? 'Video' : 'Image'}
                </span>
              </div>
              <div className="p-3 space-y-2">
                <input
                  type="text"
                  aria-label="Description"
                  placeholder="Description (read aloud by screen readers)"
                  value={s.label ?? ''}
                  onChange={(e) => setSlides((prev) => prev.map((x) => x.id === s.id ? { ...x, label: e.target.value } : x))}
                  onBlur={(e) => patch(s.id, { label: e.target.value })}
                  className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <input
                  type="text"
                  aria-label="Link"
                  placeholder="Link when tapped, e.g. /shop (optional)"
                  value={s.link_url ?? ''}
                  onChange={(e) => setSlides((prev) => prev.map((x) => x.id === s.id ? { ...x, link_url: e.target.value } : x))}
                  onBlur={(e) => patch(s.id, { link_url: e.target.value })}
                  className="w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <div className="flex items-center justify-between pt-1">
                  <label className="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={s.active}
                      onChange={(e) => patch(s.id, { active: e.target.checked })}
                      className="h-4 w-4 accent-orange-500"
                    />
                    Show this one
                  </label>
                  <div className="flex items-center gap-1">
                    <button type="button" aria-label="Move earlier" onClick={() => move(i, -1)} disabled={i === 0} className="p-2 rounded text-gray-600 hover:bg-gray-100 disabled:opacity-30">
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button type="button" aria-label="Move later" onClick={() => move(i, 1)} disabled={i === slides.length - 1} className="p-2 rounded text-gray-600 hover:bg-gray-100 disabled:opacity-30">
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button type="button" aria-label="Remove" onClick={() => remove(s.id)} className="p-2 rounded text-red-600 hover:bg-red-50">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Picker modal */}
      {pickerOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center p-4 pt-20" onClick={() => setPickerOpen(false)}>
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[80vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
              <h3 className="font-semibold text-gray-900">Pick from past uploads</h3>
              <button aria-label="Close" onClick={() => setPickerOpen(false)} className="text-gray-500 hover:text-gray-800"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-3">
              {available.length === 0 ? (
                <div className="col-span-full text-center text-sm text-gray-500 py-8">No files found.</div>
              ) : available.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => pickFromSpaces(f)}
                  className="text-left rounded-lg border border-gray-200 overflow-hidden hover:border-orange-400 hover:shadow"
                >
                  <div className="aspect-square bg-gray-50 flex items-center justify-center">
                    {f.type === 'video'
                      ? <video src={f.url} muted playsInline preload="metadata" className="max-h-full max-w-full" />
                      : <img src={f.url} alt={f.key} className="max-h-full max-w-full object-contain" loading="lazy" />}
                  </div>
                  <div className="p-2 text-[11px] text-gray-600 truncate">{f.type === 'video' ? 'Video · ' : ''}{f.key.replace('hero-slides/', '')}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
