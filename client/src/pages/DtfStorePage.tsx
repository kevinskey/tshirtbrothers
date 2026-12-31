import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Minus, Plus, Upload, Loader2, CheckCircle2, AlertTriangle,
  LayoutGrid, ArrowRight,
} from 'lucide-react';
import Layout from '@/components/layout/Layout';
import { AddressAutocompleteInput, AddressVerify } from '@/components/AddressAutocomplete';
import { logActivityOnce } from '@/lib/activity';
import Seo from '@/components/Seo';

import { BUSINESS } from '@/data/businessFacts';
import {
  dtfWidths, preferredRoll, quoteOnly, sheetCents, sheetLabel, startingSheet, useDtfConfig,
  type TierKey,
} from '@/lib/dtfStorePricing';

// fileName is display-only (never sent to the server) — carried along so a
// sessionStorage-restored upload (see UPLOAD_STASH_KEY below) can render the
// same "File uploaded" UI, original name and all, without re-fetching.
// `preview` is a small screen-resolution snapshot data-URL the builder
// stashes at checkout so the customer can SEE the sheet they built —
// the composed file itself is private in Spaces and not client-fetchable.
// width_in is the roll the server MATCHED the file to (12, 22 or 34) — not a
// guess from width_px, which carries the ±2% upload tolerance.
type UploadedFile = { file_key: string; width_px: number; height_px: number; width_in?: number; fileName?: string; preview?: string };

type ShipAddress = { line1: string; city: string; state: string; zip: string };

// width_px/height_px are deliberately absent — the server now derives both
// from the /upload-issued file_key itself (embedded in the key as
// <uuid>-<width>x<height>.png) rather than trusting client-sent values.
type CheckoutBody = {
  length_ft: number;
  expected_total_cents: number;
  tier: TierKey;
  delivery: 'pickup' | 'ship';
  file_key: string;
  name: string;
  email: string;
  phone: string;
  note?: string;
  ship_address?: ShipAddress;
  attested: boolean;
};

const TIER_ORDER: readonly TierKey[] = ['standard', 'rush', 'hot_rush'];
const TIER_LABEL: Record<TierKey, string> = { standard: 'Standard', rush: 'Rush', hot_rush: 'Hot Rush' };

// Where the confirmation page picks up the tier promise text. DtfSuccessPage
// reads this from sessionStorage only — no network fetch — so it can stay
// "dumb" per spec while still showing a real promise instead of nothing.
const SUCCESS_STASH_KEY = 'dtf_last_order';

// Survives a Stripe redirect-out-and-back (hitting the browser back button
// from Checkout) so the customer doesn't have to re-upload a huge file.
// Cleared right before we hand off to Stripe, and ignored (not just left
// stale) once it's more than 2h old.
// Matches MAX_STAGED_BYTES on the server. Not a Cloudflare limit any
// more — the bytes go straight to Spaces, bypassing the 100 MB edge cap
// that used to make a full 34" sheet unpostable. This is simply what the
// droplet will pull back in to sniff the background and build a thumb.
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

type UploadResult = { file_key: string; width_px: number; height_px: number; width_in?: number };

/**
 * Upload a sheet, preferring the direct-to-Spaces lane.
 *
 * Cloudflare answers any request body over 100 MB with its own 413 before
 * the origin ever sees it, so posting a real 34" gang sheet through the
 * API is impossible. Instead: ask for a presigned PUT, send the bytes
 * straight at Spaces (not proxied), then have the server validate what
 * landed and promote it into the orders prefix.
 *
 * Falls back to the old multipart POST if the presign step fails — that
 * route still works for anything under 100 MB, so a Spaces hiccup
 * degrades to the previous behaviour instead of blocking every order.
 */
async function uploadSheetFile(file: File): Promise<UploadResult> {
  let presign: { key: string; url: string } | null = null;
  try {
    const r = await fetch('/api/gangsheet-store/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (r.ok) presign = await r.json();
  } catch { /* fall through to the multipart lane */ }

  if (presign?.url) {
    const put = await fetch(presign.url, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png', 'x-amz-acl': 'private' },
      body: file,
    });
    if (!put.ok) throw new Error('Upload failed — check your connection and try again');
    const done = await fetch('/api/gangsheet-store/upload-complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: presign.key }),
    });
    const body = await done.json().catch(() => ({}));
    if (!done.ok) throw new Error(body.error || 'Upload failed');
    return body as UploadResult;
  }

  const form = new FormData();
  form.append('file', file);
  const r = await fetch('/api/gangsheet-store/upload', { method: 'POST', body: form });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || 'Upload failed');
  return body as UploadResult;
}

const UPLOAD_STASH_KEY = 'dtf_upload_stash';
const UPLOAD_STASH_MAX_AGE_MS = 2 * 60 * 60 * 1000;

// Loose "did you fat-finger it" check, not full RFC 5322 — mirrors the
// server's EMAIL_RE in server/routes/gangsheetStore.js's /checkout.
const EMAIL_RE = /.+@.+\..+/;

// Umami custom event, if the tracker loaded (adblock / script failure = no-op).
// Copied from InstantQuotePage.tsx rather than imported — page components in
// this app don't import helpers from each other.
function trackEvent(event: string, data?: Record<string, unknown>): void {
  const w = window as unknown as {
    umami?: { track: (e: string, d?: Record<string, unknown>) => void };
  };
  try { w.umami?.track(event, data); } catch { /* analytics must never break the page */ }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

// Reads + validates the upload stash without touching component state, so
// both the mount-restore effect and the length-default effect (below) can
// share one source of truth instead of duplicating the parsing/expiry logic.
function readUploadStash(): UploadedFile | null {
  try {
    const raw = sessionStorage.getItem(UPLOAD_STASH_KEY);
    if (!raw) return null;
    const stash = JSON.parse(raw) as {
      file_key?: unknown; width_px?: unknown; height_px?: unknown; width_in?: unknown;
      fileName?: unknown; at?: unknown; preview?: unknown;
    };
    if (
      typeof stash.file_key !== 'string' || typeof stash.width_px !== 'number'
      || typeof stash.height_px !== 'number' || typeof stash.at !== 'number'
    ) return null;
    if (Date.now() - stash.at >= UPLOAD_STASH_MAX_AGE_MS) {
      sessionStorage.removeItem(UPLOAD_STASH_KEY);
      return null;
    }
    return {
      file_key: stash.file_key,
      width_px: stash.width_px,
      height_px: stash.height_px,
      // Without this every restored sheet (the builder handoff, a back
      // button from Stripe) priced and labelled as 22" even when the file
      // is a 34" roll, so the page showed $11.99/ft and Stripe then charged
      // the 34" rate. The builder stash carries no width_in, so fall back
      // to the file's pixel width, using the same ±2% match the server uses.
      width_in: (typeof stash.width_in === 'number' && (ROLL_WIDTHS_IN as readonly number[]).includes(stash.width_in))
        ? stash.width_in
        : rollFromWidthPx(stash.width_px),
      fileName: typeof stash.fileName === 'string' ? stash.fileName : undefined,
      // Only trust an inline image data-URL — never let a tampered stash
      // inject an arbitrary URL into an <img src>.
      preview: typeof stash.preview === 'string' && stash.preview.startsWith('data:image/') ? stash.preview : undefined,
    };
  } catch { return null; /* sessionStorage unavailable (private mode etc.) — non-fatal */ }
}

// Every roll the store can sell, whether or not it's switched on today.
// Mirrors SHEET_WIDTHS in server/routes/gangsheetStore.js.
const ROLL_WIDTHS_IN = [12, 22, 34] as const;

// Which roll a file is, from its pixel width (12" = 3,600 px, 22" =
// 6,600 px, 34" = 10,200 px at 300 DPI, ±2%). Mirrors widthInFromPx() in
// server/routes/gangsheetStore.js, which is what checkout prices from.
function rollFromWidthPx(px: number): number | undefined {
  for (const w of ROLL_WIDTHS_IN) {
    if (Math.abs(px - w * 300) <= w * 300 * 0.02) return w;
  }
  return undefined;
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// Reads a PNG's pixel dimensions from its IHDR header (bytes 16-23), the
// same way the server's pngDimensions() does. The old version decoded the
// whole file into an <img> just to read its size: on a phone, a 20 ft sheet
// is hundreds of millions of pixels, which can stall or crash the tab
// before the upload even starts. Returns null when the header isn't a
// PNG's -- callers treat that as "let the server be the judge".
async function probeImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const head = new Uint8Array(await file.slice(0, 24).arrayBuffer());
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (head.length < 24 || sig.some((b, i) => head[i] !== b)) return null;
    const view = new DataView(head.buffer);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  } catch {
    return null;
  }
}

/* ────────────────────────────────────────────────────────────────────── */
/*  Page                                                                   */
/* ────────────────────────────────────────────────────────────────────── */

export default function DtfStorePage() {
  useEffect(() => { logActivityOnce('dtf_store_open'); }, []);
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const fromBuilder = searchParams.get('from') === 'builder';
  const requestedTier = searchParams.get('tier');
  const requestedWidth = Number(searchParams.get('width'));
  const requestedFt = Number(searchParams.get('feet'));

  const { data: config, isLoading: configLoading, isError: configError } = useDtfConfig();
  const [previewWidth, setPreviewWidth] = useState<number | null>(() =>
    ROLL_WIDTHS_IN.some(w => w === requestedWidth) ? requestedWidth : null,
  );

  // Length + tier default once config resolves — null sentinels gate the
  // form render until we know real min/max/availability instead of
  // guessing fallback numbers that might not match the shop's settings.
  const [lengthFt, setLengthFt] = useState<number | null>(null);
  const [tier, setTier] = useState<TierKey | null>(null);
  useEffect(() => {
    if (!config) return;
    // The `prev === null` guard is what makes this "only when the user
    // hasn't already changed length": it fires exactly once, the first time
    // config resolves. A restored builder stash's height_px takes priority
    // over the flat 5ft default so the length matches what was actually
    // built.
    // M8: read the stash once here rather than inside the updater below —
    // React may invoke a state updater function more than once per commit
    // (e.g. StrictMode's double-invoke in dev), which would otherwise read
    // sessionStorage twice for one state update.
    const stash = readUploadStash();
    setLengthFt((prev) => {
      if (prev !== null) return prev;
      if (stash) return clamp(Math.ceil(stash.height_px / 3600), config.min_ft, config.max_ft);
      if (Number.isInteger(requestedFt) && requestedFt >= config.min_ft && requestedFt <= config.max_ft) return requestedFt;
      return clamp(5, config.min_ft, config.max_ft);
    });
    setPreviewWidth(prev => {
      if (prev !== null) return prev;
      const ft = Number.isInteger(requestedFt) && requestedFt >= config.min_ft && requestedFt <= config.max_ft
        ? requestedFt : clamp(5, config.min_ft, config.max_ft);
      return preferredRoll(config, ft, TIER_ORDER.find(t => t === requestedTier));
    });
    setTier((prev) => {
      if (prev !== null) return prev;
      const requested = TIER_ORDER.find(t => t === requestedTier && config.tiers[t].available);
      return requested ?? TIER_ORDER.find((t) => config.tiers[t].available) ?? 'standard';
    });
  }, [config, requestedTier, requestedFt]);

  const [delivery, setDelivery] = useState<'pickup' | 'ship'>('pickup');
  const [shipAddr, setShipAddr] = useState<ShipAddress>({ line1: '', city: '', state: '', zip: '' });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [agree, setAgree] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<UploadedFile | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // The length we set from the file, so the note under the upload can say
  // so until the customer changes it themselves.
  const [fittedFt, setFittedFt] = useState<number | null>(null);

  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Restore a still-fresh upload stash on mount — covers the back-button
  // path from Stripe Checkout, where the browser re-renders this page from
  // scratch with no client-side state, but the file is still sitting in
  // Spaces under the same file_key.
  useEffect(() => {
    const stash = readUploadStash();
    if (stash) setUploadedFile(stash);
  }, []);

  // Umami dtf-length-set, debounced 800ms after the value settles. The ref
  // tracks the previous *non-null* length so the initial null -> config
  // default population (not a user action) never fires an event — only
  // subsequent, user-driven changes do.
  const prevLengthRef = useRef<number | null>(null);
  useEffect(() => {
    if (lengthFt === null) return;
    if (prevLengthRef.current === null) {
      prevLengthRef.current = lengthFt;
      return;
    }
    if (prevLengthRef.current === lengthFt) return;
    const ft = lengthFt;
    const t = setTimeout(() => trackEvent('dtf-length-set', { ft }), 800);
    prevLengthRef.current = lengthFt;
    return () => clearTimeout(t);
  }, [lengthFt]);

  async function handleFileSelected(file: File) {
    setUploadError(null);
    setFittedFt(null);
    setUploadedFile(null);

    if (file.type !== 'image/png' && !file.name.toLowerCase().endsWith('.png')) {
      setUploadError('File must be a PNG');
      return;
    }

    const dims = await probeImageDimensions(file);
    // Mirror of the server check: the file has to BE one of the rolls we
    // print (12" = 3,600 px, 22" = 6,600 px, 34" = 10,200 px at 300 DPI), ±2%. Catching
    // it here saves uploading a 90 MB file just to be told no.
    const offered = config?.widths?.length
      ? config.widths
      : [{ in: 22, px: 6600, rates: config?.rates ?? ({} as Record<TierKey, number>) }];
    if (dims && !offered.some((w) => Math.abs(dims.width - w.px) <= w.px * 0.02)) {
      const expected = offered.map((w) => `${w.px.toLocaleString()} px (${w.in}")`).join(' or ');
      setUploadError(`Sheet must be ${expected} wide at 300 DPI; got ${dims.width} px`);
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(
        `That file is ${(file.size / 1024 / 1024).toFixed(0)} MB — the limit is `
        + `${MAX_UPLOAD_BYTES / 1024 / 1024} MB. Split it into two sheets, or build it online `
        + 'instead (we render the file here, so nothing large is uploaded at all).',
      );
      return;
    }

    setUploading(true);
    trackEvent('dtf-upload');
    try {
      const body = await uploadSheetFile(file);
      const uploaded: UploadedFile = {
        file_key: body.file_key, width_px: body.width_px, height_px: body.height_px,
        width_in: body.width_in, fileName: file.name,
      };
      setUploadedFile(uploaded);
      try {
        sessionStorage.setItem(UPLOAD_STASH_KEY, JSON.stringify({ ...uploaded, at: Date.now() }));
      } catch { /* sessionStorage unavailable (private mode etc.) — non-fatal */ }

      // Size the sheet to the file. The length used to stay at the 5 ft
      // default unless the file was LONGER, so a 1 ft file checked out as
      // a 5 ft sheet: the customer paid for 4 ft of blank film. Shorter or
      // longer, the length now follows the file, and the customer can
      // still raise it with the stepper if they want extra.
      if (config) {
        const neededFt = Math.ceil(uploaded.height_px / 3600);
        if (neededFt > config.max_ft) {
          // The server enforces the same ceiling in /upload; this is the
          // client-side mirror of it.
          setUploadError(`Your file is ${neededFt} ft long — our max sheet is ${config.max_ft} ft. Split it into two sheets.`);
        } else {
          const fitFt = clamp(neededFt, config.min_ft, config.max_ft);
          if (fitFt !== lengthFt) {
            setLengthFt(fitFt);
            setFittedFt(fitFt);
          }
        }
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  function onDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) handleFileSelected(file);
  }

  async function handleCheckout() {
    if (!config || lengthFt === null || tier === null || !uploadedFile || !canCheckout || totalCents === null) return;
    setCheckingOut(true);
    setCheckoutError(null);
    trackEvent('dtf-checkout-start', { ft: lengthFt, tier });

    // Stash the promise text for the (deliberately dumb, no-fetch)
    // success page to display after the Stripe round-trip.
    try {
      sessionStorage.setItem(SUCCESS_STASH_KEY, JSON.stringify({ tier, promise: config.promises[tier] }));
    } catch { /* sessionStorage unavailable (private mode etc.) — non-fatal */ }

    const body: CheckoutBody = {
      length_ft: lengthFt,
      expected_total_cents: totalCents,
      tier,
      delivery,
      file_key: uploadedFile.file_key,
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      attested: agree,
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(delivery === 'ship' ? { ship_address: shipAddr } : {}),
    };

    try {
      const r = await fetch('/api/gangsheet-store/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const respBody = await r.json();
      if (!r.ok) throw new Error(respBody.error || 'Checkout failed');
      try { sessionStorage.removeItem(UPLOAD_STASH_KEY); } catch { /* non-fatal */ }
      window.location.href = respBody.url;
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Checkout failed');
      setCheckingOut(false);
      // A cutoff/availability race is the likely cause of a checkout 400 —
      // refresh tier availability so the pills reflect reality immediately.
      queryClient.invalidateQueries({ queryKey: ['dtf-config'] });
    }
  }

  // Customers can preview a width before uploading. Once a sheet is
  // attached, only its detected width can be priced or checked out.
  const widthOptions = dtfWidths(config);
  const widthIn = uploadedFile
    ? (uploadedFile.width_in ?? rollFromWidthPx(uploadedFile.width_px))
    : previewWidth ?? 22;
  const activeWidth = widthOptions.find(w => w.in === widthIn);
  const needsQuote = !!lengthFt && TIER_ORDER.every(t => sheetCents(activeWidth, lengthFt, t) === null);
  const lineTotalCents = lengthFt && tier ? sheetCents(activeWidth, lengthFt, tier) : null;
  const shippingCents = delivery === 'ship' ? (config?.shipping_flat_cents ?? 0) : 0;
  const totalCents = lineTotalCents === null ? null : lineTotalCents + shippingCents;
  const tierAvailable = !!(tier && config?.tiers[tier].available);
  const fileFits = !uploadedFile || (!!lengthFt && uploadedFile.height_px <= lengthFt * 3600 * 1.02);
  const quoteHelp = (
    <a href={`tel:${BUSINESS.phoneE164}`} className="font-semibold text-orange-700 underline">
      Call {BUSINESS.phone} for a quote
    </a>
  );

  const shipFieldsFilled = shipAddr.line1.trim() && shipAddr.city.trim() && shipAddr.state.trim() && shipAddr.zip.trim();
  const emailValid = EMAIL_RE.test(email.trim());
  // Same rule the quote form and server use: 10–15 digits, any formatting.
  const phoneDigits = phone.replace(/\D/g, '').length;
  const phoneValid = phoneDigits >= 10 && phoneDigits <= 15;
  const shopClosed = !!config?.closure?.closed;
  const canCheckout = !shopClosed
    && !configError && tierAvailable && fileFits && totalCents !== null
    && !!uploadedFile
    && agree
    && !!name.trim()
    && emailValid
    && phoneValid
    && !checkingOut
    && !uploading
    && (delivery !== 'ship' || !!shipFieldsFilled);
  // Spelled out under the button so a greyed-out Checkout is never a mystery.
  const missing = [
    !uploadedFile && 'your sheet',
    !tierAvailable && 'an available turnaround',
    !fileFits && 'enough length for your file',
    !name.trim() && 'name',
    !emailValid && 'email',
    !phoneValid && 'phone',
    delivery === 'ship' && !shipFieldsFilled && 'shipping address',
    !agree && 'the artwork agreement',
  ].filter(Boolean) as string[];

  const heroPrice = startingSheet(config);
  const heroWidths = widthOptions.filter(w => !quoteOnly(w)).map(w => w.in).join(', ').replace(/, ([^,]*)$/, ' or $1');
  const manualWidths = widthOptions.filter(quoteOnly).map(w => w.in + '″').join(' and ');
  const builderHref = activeWidth ? '/dtf/builder?width=' + activeWidth.in + '&tier=' + tier : '/dtf/builder';

  return (
    <Layout>
      <Seo
        title="DTF Transfers by the Foot · Order Gang Sheets Online · TShirt Brothers"
        description="Upload your print-ready art and order a DTF gang sheet by the foot. Check speed and price by sheet size. Pickup in Fairburn, GA or delivery in the US."
        path="/dtf"
      />

      {/* Hero — the gang-sheet ribbon IS the pitch: film rolling out with
          a foot-ruler edge, so "by the foot" needs no explaining. */}
      <section className="overflow-hidden bg-gray-900 text-white">
        {/* Single column on phones — the vertical ribbon squeezed the copy
            into a sliver at 390px; it returns beside the text from sm up. */}
        <div className="container mx-auto grid max-w-5xl grid-cols-1 items-stretch gap-6 px-4 sm:grid-cols-[1fr_auto] sm:gap-10">
          <div className="py-5 sm:py-14">
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.25em] text-orange-400">
              DTF transfers · Fairburn pickup
            </p>
            <h1
              className="mt-2 font-display text-2xl font-bold uppercase leading-tight tracking-tight sm:text-6xl"
              style={{ fontWeight: 900 }}
            >
              We print DTF.
              <span className="block text-orange-500">By the foot.</span>
            </h1>
            <p className="mt-2 sm:mt-4 max-w-md text-sm leading-relaxed text-gray-300 sm:text-base">
              {heroWidths ? heroWidths + '-inch gang sheets' : 'Gang sheets'} at 300 DPI with white-ink underbase, hot-peel film
              {heroPrice !== null && <>, from <strong className="text-white">{money(heroPrice)} per sheet</strong></>}.
            </p>
            {manualWidths && <p className="mt-2 text-sm text-orange-200">For {manualWidths} sheets,{' '}
              <a className="font-semibold underline" href={`tel:${BUSINESS.phoneE164}`}>call to confirm availability</a>.
            </p>}
            {/* The ONLY fork on the page. The builder leads because most
                customers do not have a print-ready 22" / 300 DPI PNG, and
                as a ghost-outline second button it went unnoticed. Each
                button carries its own one-line "is this me?" caption, so
                the choice needs no explanatory card repeating it below. */}
            <div className="mt-4 sm:mt-6 grid max-w-md gap-2 sm:gap-3 sm:grid-cols-2">
              <Link
                to={builderHref}
                className="group rounded-xl bg-orange-600 px-4 py-3 sm:px-5 sm:py-4 text-left shadow-lg shadow-orange-900/30 transition hover:bg-orange-700"
              >
                <span className="flex items-center gap-2 text-sm font-bold text-white">
                  <LayoutGrid className="h-4 w-4 flex-shrink-0" />
                  Build my sheet
                  <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
                </span>
                <span className="mt-1 block text-[11px] leading-snug text-orange-50/90">
                  Free layout tool — drop in images, it packs the film for you.
                </span>
              </Link>
              <a
                href="#upload"
                className="group rounded-xl border-2 border-gray-600 px-4 py-3 sm:px-5 sm:py-4 text-left transition hover:border-gray-400"
              >
                <span className="flex items-center gap-2 text-sm font-bold text-gray-100">
                  <Upload className="h-4 w-4 flex-shrink-0" />
                  Upload a sheet
                  <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
                </span>
                <span className="mt-1 block text-[11px] leading-snug text-gray-400">
                  Already print-ready? Upload a 300 DPI PNG at the final sheet width.
                </span>
              </a>
            </div>
            <p className="hidden sm:block mt-6 font-mono text-[11px] uppercase tracking-wider text-gray-500">
              300 DPI · hot peel · pickup in Fairburn or ships nationwide
            </p>
          </div>

          {/* The ribbon: dark PET film, printed art haloed in white ink,
              tape-measure edge in feet. Decorative — hidden from AT. */}
          <svg
            aria-hidden="true"
            viewBox="0 0 150 420"
            className="hidden h-full self-stretch sm:block sm:w-36"
            preserveAspectRatio="xMidYMin slice"
          >
            {/* film */}
            <rect x="28" y="-10" width="122" height="440" rx="6" fill="#1f2937" />
            <rect x="28" y="-10" width="122" height="440" rx="6" fill="url(#dtfGloss)" />
            <defs>
              <linearGradient id="dtfGloss" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#ffffff" stopOpacity="0.10" />
                <stop offset="0.25" stopColor="#ffffff" stopOpacity="0" />
                <stop offset="1" stopColor="#000000" stopOpacity="0.25" />
              </linearGradient>
            </defs>
            {/* printed art — every piece sits on a white-ink halo, like real DTF */}
            <g>
              <circle cx="66" cy="46" r="17" fill="#ffffff" />
              <circle cx="66" cy="46" r="13" fill="#ec4899" />
              <rect x="94" y="26" width="42" height="30" rx="6" fill="#ffffff" />
              <rect x="98" y="30" width="34" height="22" rx="4" fill="#22d3ee" />
              <path d="M64 96 l14 24 h-11 l9 22 -24 -28 h11 z" fill="#ffffff" transform="scale(1.15) translate(-6,-8)" />
              <path d="M64 96 l14 24 h-11 l9 22 -24 -28 h11 z" fill="#facc15" />
              <rect x="96" y="96" width="38" height="38" rx="19" fill="#ffffff" />
              <rect x="101" y="101" width="28" height="28" rx="14" fill="#ea580c" />
              <rect x="52" y="168" width="80" height="26" rx="6" fill="#ffffff" />
              <rect x="56" y="172" width="72" height="18" rx="4" fill="#111827" />
              <text x="92" y="185" textAnchor="middle" fontFamily="Inter, sans-serif" fontWeight="900" fontSize="11" fill="#ffffff" letterSpacing="1">TSB</text>
              <circle cx="70" cy="238" r="19" fill="#ffffff" />
              <circle cx="70" cy="238" r="15" fill="#22d3ee" />
              <rect x="98" y="222" width="36" height="32" rx="6" fill="#ffffff" />
              <rect x="102" y="226" width="28" height="24" rx="4" fill="#ec4899" />
              <rect x="54" y="292" width="76" height="30" rx="6" fill="#ffffff" />
              <rect x="58" y="296" width="68" height="22" rx="4" fill="#ea580c" />
              <circle cx="72" cy="368" r="16" fill="#ffffff" />
              <circle cx="72" cy="368" r="12" fill="#facc15" />
              <rect x="100" y="352" width="34" height="30" rx="6" fill="#ffffff" />
              <rect x="104" y="356" width="26" height="22" rx="4" fill="#111827" />
            </g>
            {/* tape-measure edge */}
            <rect x="12" y="-10" width="16" height="440" fill="#111827" />
            {[0, 1, 2, 3].map((ft) => (
              <g key={ft}>
                <rect x="12" y={20 + ft * 120} width="16" height="2" fill="#ea580c" />
                <text
                  x="20"
                  y={36 + ft * 120}
                  textAnchor="middle"
                  fontFamily="ui-monospace, monospace"
                  fontSize="8"
                  fill="#9ca3af"
                >
                  {ft + 1}FT
                </text>
                {[1, 2, 3].map((q) => (
                  <rect key={q} x="20" y={20 + ft * 120 + q * 30} width="8" height="1" fill="#4b5563" />
                ))}
              </g>
            ))}
          </svg>
        </div>
      </section>

      <main id="order" className="container mx-auto max-w-4xl px-4 py-4 sm:py-6 scroll-mt-40">
        {configLoading && (
          <div className="flex items-center justify-center py-20 text-gray-400">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        )}
        {configError && (
          <p className="py-16 text-center text-sm text-gray-500">
            Couldn&apos;t load pricing right now — refresh the page, or{' '}
            <Link to="/quote" className="text-orange-700 underline">get a quote instead</Link>.
          </p>
        )}

        {/* The sitewide banner says we're closed; this adds what it means here. */}
        {shopClosed && config?.closure && (
          <p role="status" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Checkout is paused while we&rsquo;re closed. You can still lay out or upload your sheet.
          </p>
        )}

        {config && lengthFt !== null && tier !== null && (
          <div className="space-y-6">
            {fromBuilder && uploadedFile && (() => {
              // The preview must track the LENGTH the customer is buying,
              // not the length the sheet was built at — otherwise the
              // stepper silently changes the order under a stale picture.
              // The frame below always has the chosen length's aspect
              // ratio: shrinking below the artwork visibly crops it (the
              // server rejects such orders anyway); growing past it shows
              // the blank tail they're paying for.
              const fileFt = Math.ceil(uploadedFile.height_px / 3600);
              const chosenFt = lengthFt ?? fileFt;
              const chosenPx = chosenFt * 3600;
              // The frame must be the shape of the roll actually bought —
              // a 34" sheet drawn at 22" proportions is visibly too tall.
              const previewWidthPx = (uploadedFile.width_in ?? 22) * 300;
              const cropped = chosenPx < uploadedFile.height_px;
              // Deliberately uncapped: >100% when the chosen length is
              // shorter than the artwork, so the art renders at TRUE scale
              // and the frame's overflow-hidden crops the bottom — capping
              // at 100% squashed the whole sheet into the shorter frame.
              const contentPct = (uploadedFile.height_px / chosenPx) * 100;
              return (
                <div className="rounded-2xl border-2 border-orange-300 bg-orange-50 px-4 py-3">
                  <p className="text-sm font-semibold text-orange-800">
                    Your built sheet is loaded. {needsQuote ? quoteHelp : 'Choose a turnaround below.'}
                  </p>
                  {uploadedFile.preview && (
                    <div className="mt-3 rounded-xl border border-orange-200 bg-white p-2">
                      {/* Only the frame scrolls — the caption below it has to
                          stay put, or on a long sheet the one line naming
                          what you're buying scrolls out of view. */}
                      <div className="max-h-80 overflow-y-auto">
                      {/* Frame = the sheet being purchased (roll width × chosenFt) */}
                      {/* Width derives from the height cap via the ratio, so
                          the sheet never distorts: the old maxHeight clamp
                          squashed tall sheets because w-full held the width.
                          The 6rem floor is what makes long sheets viewable at
                          all — fitting a 34 ft sheet inside 20rem of height
                          left a 17px-wide thread. Past roughly 11 ft the
                          frame stops shrinking and the wrapper scrolls
                          instead, so the art stays big enough to recognise. */}
                      <div
                        className="relative mx-auto overflow-hidden rounded-md border border-gray-200"
                        style={{
                          aspectRatio: `${previewWidthPx} / ${chosenPx}`,
                          width: `min(100%, max(6rem, calc(20rem * ${previewWidthPx} / ${chosenPx})))`,
                        }}
                      >
                        <img
                          src={uploadedFile.preview}
                          alt="Your gang sheet"
                          className="absolute inset-x-0 top-0 w-full"
                          style={{ height: `${contentPct}%`, objectFit: 'fill' }}
                        />
                        {!cropped && contentPct < 99 && (
                          <div
                            className="absolute inset-x-0 bottom-0 flex items-center justify-center"
                            style={{
                              top: `${contentPct}%`,
                              backgroundImage:
                                'repeating-linear-gradient(45deg, #f3f4f6 0, #f3f4f6 8px, #ffffff 8px, #ffffff 16px)',
                            }}
                          >
                            <span className="rounded bg-white/90 px-2 py-0.5 text-[10px] font-medium text-gray-500">
                              blank space · {chosenFt - fileFt} ft
                            </span>
                          </div>
                        )}
                        {cropped && (
                          <div className="absolute inset-x-0 bottom-0 border-t-2 border-dashed border-red-500 bg-red-500/10 py-0.5 text-center text-[10px] font-bold text-red-700">
                            cut off below this line
                          </div>
                        )}
                      </div>
                      </div>
                      <p className="mt-1 text-center text-[11px] text-gray-500">
                        {uploadedFile.fileName ?? 'Your sheet'} · buying {uploadedFile.width_in ?? 22}&Prime; × {chosenFt} ft
                        {chosenFt !== fileFt ? ` (artwork fills ${fileFt} ft)` : ''}
                      </p>
                    </div>
                  )}
                  {cropped && (
                    <p className="mt-2 text-xs font-semibold text-red-700">
                      Your artwork needs {fileFt} ft — at {chosenFt} ft the bottom of your sheet gets cut
                      off, and checkout will be rejected. Set the length back to {fileFt} ft or more.
                    </p>
                  )}
                </div>
              );
            })()}

            {/* ── Length stepper ── */}
            <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">How long is your sheet?</h2>
              {!uploadedFile && !activeWidth ? (
                <p role="status" className="mt-2 text-sm text-amber-800">That width is unavailable. Pick another width or {quoteHelp}.</p>
              ) : null}
              {uploadedFile && requestedWidth && widthIn !== requestedWidth ? (
                <p role="status" className="mt-2 text-sm text-amber-800">The attached sheet sets your width. Replace it to order a different size.</p>
              ) : null}
              {!uploadedFile && (widthOptions.length > 1 || !activeWidth) && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-sm text-gray-600">Preview width</span>
                  {widthOptions.map(w => (
                    <button key={w.in} type="button" aria-pressed={widthIn === w.in}
                      onClick={() => setPreviewWidth(w.in)}
                      className={`rounded-lg border px-3 py-2 text-sm font-semibold ${widthIn === w.in
                        ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-gray-300 text-gray-600'}`}>
                      {w.in}&Prime;{quoteOnly(w) && ' · Quote'}
                    </button>
                  ))}
                  <p className="w-full text-xs text-gray-500">The width of your uploaded file sets the final price.</p>
                </div>
              )}
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setLengthFt((v) => clamp((v ?? 0) - 1, config.min_ft, config.max_ft))}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-gray-300 text-gray-700 hover:border-orange-400 hover:text-orange-700 disabled:opacity-40"
                  disabled={lengthFt <= config.min_ft}
                  aria-label="Decrease length"
                >
                  <Minus className="h-5 w-5" />
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={config.min_ft}
                  max={config.max_ft}
                  value={lengthFt}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    if (!Number.isNaN(n)) setLengthFt(clamp(n, config.min_ft, config.max_ft));
                  }}
                  className="w-20 rounded-lg border border-gray-300 px-2 py-2.5 text-center text-lg font-bold focus:outline-none focus:ring-2 focus:ring-orange-500"
                  style={{ fontSize: '16px' }}
                  aria-label="Length in feet"
                />
                <button
                  type="button"
                  onClick={() => setLengthFt((v) => clamp((v ?? 0) + 1, config.min_ft, config.max_ft))}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-gray-300 text-gray-700 hover:border-orange-400 hover:text-orange-700 disabled:opacity-40"
                  disabled={lengthFt >= config.max_ft}
                  aria-label="Increase length"
                >
                  <Plus className="h-5 w-5" />
                </button>
                <p className="ml-2 text-sm text-gray-600">
                  {widthIn}&quot; × <strong className="text-gray-900">{lengthFt} ft</strong>
                </p>
              </div>
              {/* Jump buttons. The ±1 stepper was fine when the ceiling was
                  10 ft; at 34 it's 33 taps to the top, and the typed input
                  is easy to miss next to two big round buttons. Presets are
                  derived from the live range, so lowering max_ft in /admin
                  drops the ones that no longer exist instead of offering a
                  length checkout would reject. */}
              {(() => {
                const presets = [...new Set([5, 10, 20, config.max_ft])]
                  .filter((n) => n > config.min_ft && n <= config.max_ft)
                  .sort((a, b) => a - b);
                if (presets.length < 2) return null;
                return (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-gray-500">Jump to:</span>
                    {presets.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setLengthFt(n)}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                          lengthFt === n
                            ? 'border-orange-500 bg-orange-50 text-orange-700'
                            : 'border-gray-300 text-gray-600 hover:border-orange-400 hover:text-orange-700'
                        }`}
                      >
                        {n} ft
                      </button>
                    ))}
                  </div>
                );
              })()}
              <p className="mt-2 text-xs text-gray-500">{config.min_ft}–{config.max_ft} ft per sheet.</p>
            </section>

            {/* ── Tier pills ── */}
            <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">Turnaround</h2>
              {!needsQuote && TIER_ORDER.some(t => t === requestedTier && (!config.tiers[t].available || sheetCents(activeWidth, lengthFt, t) === null)) && !shopClosed && (
                <p role="status" className="mt-2 text-sm text-amber-800">Your requested turnaround is unavailable. Review the options below.</p>
              )}
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                {TIER_ORDER.map((t) => {
                  const info = config.tiers[t];
                  const quoted = sheetCents(activeWidth, lengthFt, t) !== null;
                  const selected = tier === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      disabled={!info.available || !quoted}
                      onClick={() => { setTier(t); trackEvent('dtf-tier-pick', { tier: t }); }}
                      className={`rounded-xl border-2 p-3 text-left transition ${
                        !info.available || !quoted
                          ? 'cursor-not-allowed border-gray-200 bg-gray-50 opacity-60'
                          : selected
                            ? 'border-orange-600 bg-orange-50 shadow-sm'
                            : 'border-gray-300 hover:border-orange-400 hover:bg-orange-50/40'
                      }`}
                    >
                      <span className="block font-display text-sm font-bold text-gray-900">{TIER_LABEL[t]}</span>
                      <span className="block text-xs text-gray-600">{sheetLabel(activeWidth, lengthFt, t)}</span>
                      {quoted && <span className="mt-1 block text-[11px] text-gray-500">{config.promises[t]}</span>}
                      {!info.available && info.reason && (
                        <span className="mt-1 block text-[11px] font-semibold text-red-600">{info.reason}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              {needsQuote ? (
                <p role="status" className="mt-3 text-sm text-amber-800">
                  This size needs a custom quote. {quoteHelp}.
                </p>
              ) : TIER_ORDER.some(t => sheetCents(activeWidth, lengthFt, t) === null) && (
                <p className="mt-3 text-sm text-gray-700">
                  Some combinations need confirmation. {quoteHelp}.
                </p>
              )}
            </section>

            {/* ── Delivery pills ── */}
            {!needsQuote && <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">Delivery</h2>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setDelivery('pickup')}
                  className={`rounded-xl border-2 p-3 text-left transition ${
                    delivery === 'pickup' ? 'border-orange-600 bg-orange-50' : 'border-gray-300 hover:border-orange-400'
                  }`}
                >
                  <span className="block font-display text-sm font-bold text-gray-900">Pickup</span>
                  <span className="block text-xs text-gray-500">Free · Fairburn, GA</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDelivery('ship')}
                  className={`rounded-xl border-2 p-3 text-left transition ${
                    delivery === 'ship' ? 'border-orange-600 bg-orange-50' : 'border-gray-300 hover:border-orange-400'
                  }`}
                >
                  <span className="block font-display text-sm font-bold text-gray-900">Ship</span>
                  <span className="block text-xs text-gray-500">+{money(config.shipping_flat_cents)} flat</span>
                </button>
              </div>
              {delivery === 'ship' && (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <AddressAutocompleteInput
                      value={shipAddr.line1}
                      onChange={(v) => setShipAddr((s) => ({ ...s, line1: v }))}
                      onResolved={(a) => setShipAddr({ line1: a.line1, city: a.city, state: a.state, zip: a.zip })}
                      placeholder="Address line"
                      className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                      inputStyle={{ fontSize: '16px' }}
                    />
                  </div>
                  <input
                    type="text"
                    placeholder="City"
                    value={shipAddr.city}
                    onChange={(e) => setShipAddr((s) => ({ ...s, city: e.target.value }))}
                    className="rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                    style={{ fontSize: '16px' }}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="text"
                      placeholder="State"
                      value={shipAddr.state}
                      onChange={(e) => setShipAddr((s) => ({ ...s, state: e.target.value }))}
                      className="rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                      style={{ fontSize: '16px' }}
                    />
                    <input
                      type="text"
                      placeholder="ZIP"
                      value={shipAddr.zip}
                      onChange={(e) => setShipAddr((s) => ({ ...s, zip: e.target.value }))}
                      className="rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                      style={{ fontSize: '16px' }}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <AddressVerify
                      line1={shipAddr.line1} city={shipAddr.city} state={shipAddr.state} zip={shipAddr.zip}
                      onApply={(a) => setShipAddr(a)}
                    />
                  </div>
                </div>
              )}
            </section>}

            {/* ── Upload dropzone ── */}
            <section id="upload" className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5 scroll-mt-24">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">Upload your art</h2>
              <ul className="mt-1 text-xs text-gray-500">
<li>PNG · transparent background · 300 DPI · max 500 MB</li>
                <li>
                  {widthOptions.length
                    ? widthOptions.map((w) => `${w.in}" (${w.px.toLocaleString()} px)`).join(' or ')
                    : '22" (6,600 px)'} wide — the width of your file picks the roll
                </li>
              </ul>
              {/* The escape hatch, deliberately one compact line: the hero
                  already made the choice loudly, so repeating the full pitch
                  here would read as the same button twice. This only has to
                  catch someone staring at the dropzone with no sheet. */}
              <Link
                to={builderHref}
                className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 transition hover:border-orange-500 hover:bg-orange-100"
              >
                <span className="flex items-center gap-2">
                  <LayoutGrid className="h-4 w-4 flex-shrink-0 text-orange-700" />
                  <span className="text-xs font-semibold text-orange-800">
                    No print-ready file? Build your sheet online — free
                  </span>
                </span>
                <ArrowRight className="h-4 w-4 flex-shrink-0 text-orange-700" />
              </Link>
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDrop}
                className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-300 px-4 py-8 text-sm text-gray-500 transition hover:border-orange-400 hover:bg-orange-50/30"
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
                    <span>Uploading…</span>
                  </>
                ) : uploadedFile ? (
                  <>
                    <CheckCircle2 className="h-6 w-6 text-green-600" />
                    <span className="font-semibold text-gray-700">
                      File uploaded — {uploadedFile.width_in ?? 22}&Prime; roll · {uploadedFile.width_px} × {uploadedFile.height_px} px
                    </span>
                    {uploadedFile.fileName && (
                      <span className="text-xs text-gray-500">{uploadedFile.fileName}</span>
                    )}
                    <span className="text-xs text-gray-400">Click to replace</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-6 w-6" />
                    <span><span className="md:hidden">Tap to choose your PNG</span><span className="hidden md:inline">Click or drop a PNG here</span></span>
                  </>
                )}
                <input
                  type="file"
                  accept="image/png,.png"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) handleFileSelected(file);
                  }}
                />
              </label>
              {needsQuote && <p role="status" className="mt-3 text-sm text-amber-800">Online checkout is unavailable for this sheet. {quoteHelp}.</p>}
              {uploadError && (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-red-600">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {uploadError}
                </p>
              )}
              {fittedFt !== null && fittedFt === lengthFt && (
                <p className="mt-3 text-sm font-medium text-gray-700">
                  Length set to {fittedFt} ft to match your file.
                </p>
              )}
            </section>

            {/* ── Transparent-background checklist ── */}
            {!needsQuote && <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                  className="mt-0.5 h-5 w-5 flex-shrink-0 rounded border-gray-300 text-orange-600 focus:ring-orange-500"
                />
                <span className="text-sm text-gray-700">
                  My file is a transparent-background PNG at print size. What I upload is exactly what prints.
                </span>
              </label>
            </section>}

            {/* ── Tier-promise table ── */}
            <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">Turnaround options</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="text-xs uppercase tracking-wide text-gray-400">
                      <th className="pb-1 pr-4 font-semibold">Tier</th>
                      <th className="pb-1 pr-4 font-semibold">{lengthFt} ft sheet</th>
                      <th className="pb-1 font-semibold">Promise</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TIER_ORDER.map((t) => (
                      <tr key={t} className="border-t border-gray-100">
                        <td className="py-1.5 pr-4 font-semibold text-gray-900">{TIER_LABEL[t]}</td>
                        <td className="py-1.5 pr-4 text-gray-600">{sheetLabel(activeWidth, lengthFt, t)}</td>
                        <td className="py-1.5 text-gray-600">{sheetCents(activeWidth, lengthFt, t) === null ? 'Confirm by phone' : config.promises[t]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* ── Contact info ── */}
            {!needsQuote && <section className="rounded-2xl border-2 border-gray-200 bg-white p-4 sm:p-5">
              <h2 className="font-display text-base sm:text-lg font-bold text-gray-900">Your info</h2>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Full name *"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                  style={{ fontSize: '16px' }}
                />
                <div>
                  <input
                    type="email"
                    placeholder="Email *"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                    style={{ fontSize: '16px' }}
                  />
                  {email.trim() !== '' && !emailValid && (
                    <p className="mt-1 text-xs text-red-600">Enter a valid email address</p>
                  )}
                </div>
                <div>
                  <input
                    type="tel"
                    placeholder="Phone *"
                    autoComplete="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
                    style={{ fontSize: '16px' }}
                  />
                  {phone.trim() !== '' && !phoneValid && (
                    <p className="mt-1 text-xs text-red-600">Enter a valid phone number</p>
                  )}
                </div>
                <textarea
                  placeholder="Note (optional)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  className="sm:col-span-2 rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-orange-500 resize-none"
                  style={{ fontSize: '16px' }}
                />
              </div>
            </section>}

            {/* ── Cross-link to pressing quote ── */}
            <p className="text-center text-xs text-gray-500">
              Want us to press these for you? {config.press_only_cents != null && <>{money(config.press_only_cents)}/shirt · </>} <Link to="/quote" className="text-orange-700 underline">start a quote</Link>.
            </p>
          </div>
        )}
      </main>

      {/* Price summary stays inline after the order form on all screens. */}
      {config && lengthFt !== null && tier !== null && (
        <div className="px-4 pb-6 lg:px-0">
          <div className="container mx-auto max-w-4xl lg:px-4 lg:pb-10">
            <div className="rounded-xl border border-gray-200 bg-white p-3 sm:p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm text-gray-700">
                {lineTotalCents === null || totalCents === null ? (
                  <span role="status">This size or turnaround needs confirmation. {quoteHelp}.</span>
                ) : (
                  <>
                    <span>{widthIn}&Prime; × {lengthFt} ft · {TIER_LABEL[tier]} · <strong className="text-gray-900">{money(lineTotalCents)}</strong></span>
                    {shippingCents > 0 && <span>Shipping: {money(shippingCents)}</span>}
                    <span aria-live="polite" className="font-display text-lg font-bold text-gray-900">Total: {money(totalCents)}</span>
                  </>
                )}
              </div>
              {checkoutError && (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-red-600">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {checkoutError}
                </p>
              )}
              {(canCheckout || checkingOut) && <button
                type="button"
                onClick={handleCheckout}
                disabled={!canCheckout}
                className="mt-3 w-full rounded-xl bg-orange-600 px-6 py-3.5 text-base font-bold text-white hover:bg-orange-700 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                {checkingOut ? 'Redirecting to checkout…' : 'Checkout'}
              </button>}
              {shopClosed ? (
                <p className="mt-2 text-center text-xs text-amber-800">
                  {config?.closure?.message ?? "We're closed right now."}
                </p>
              ) : totalCents !== null && !checkingOut && !uploading && missing.length > 0 && (
                <p className="mt-2 text-center text-xs text-gray-500">To checkout, complete: {missing.join(', ')}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── How it works — the DTF process is genuinely sequential, so
          numbered steps carry real information here. ── */}
      <section className="border-t border-gray-200 bg-white">
        <div className="container mx-auto max-w-5xl px-4 py-10 sm:py-14">
          <h2 className="font-display text-2xl font-bold text-gray-900 sm:text-3xl">How it works</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            {[
              {
                n: '1',
                title: 'Send your art',
                body: 'Upload a print-ready sheet above, or lay your designs out in the online builder — it packs them onto the film for you.',
              },
              {
                n: '2',
                title: 'We print it',
                body: '300 DPI on hot-peel film with a white-ink underbase, powdered and cured in-house in Fairburn, GA.',
              },
              {
                n: '3',
                title: 'You press it',
                body: '300°F, 10–12 seconds, firm pressure, hot peel. Works on cotton, blends, and poly — no weeding, no cutting.',
              },
            ].map((s) => (
              <div key={s.n} className="rounded-2xl border-2 border-gray-200 bg-white p-5">
                <span className="font-mono text-xs font-bold text-orange-600">STEP {s.n}</span>
                <h3 className="mt-1 font-display text-lg font-bold text-gray-900">{s.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-gray-600">{s.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-gray-500">
            Need pressing? We can apply transfers to garments{config?.press_only_cents != null && <> for {money(config.press_only_cents)} each</>}.{' '}
            <Link to="/quote" className="text-orange-700 underline">start a quote</Link>.
          </p>
        </div>
      </section>

      {/* ── Turnaround pricing from the live settings ── */}
      {config && (
        <section className="border-t border-gray-200 bg-gray-50">
          <div className="container mx-auto max-w-5xl px-4 py-10 sm:py-14">
            <h2 className="font-display text-2xl font-bold text-gray-900 sm:text-3xl">Pick your speed</h2>
            <p className="mt-1 text-sm text-gray-500">Totals for {lengthFt ?? config.min_ft} ft of film at each width. Shipping is extra. {quoteHelp}.</p>
            <div className="mt-6 grid gap-4 sm:grid-cols-3">
              {(['standard', 'rush', 'hot_rush'] as const).map((t) => (
                <div
                  key={t}
                  className={`rounded-2xl border-2 bg-white p-5 ${t === 'standard' ? 'border-orange-500' : 'border-gray-200'}`}
                >
                  <div className="flex items-baseline justify-between">
                    <h3 className="font-display text-lg font-bold text-gray-900">
                      {t === 'standard' ? 'Standard' : t === 'rush' ? 'Rush' : 'Hot Rush'}
                    </h3>
                    {/* Both rolls, not just 22" — this is the public rate
                        card, and quoting one width while selling two is
                        how a customer arrives at checkout surprised. */}
                    <span className="text-right">
                      {widthOptions.map((w) => (
                        <span key={w.in} className="block leading-tight">
                          <span className="text-xs font-medium text-gray-500">{w.in}&Prime; · </span>
                          <span className="font-display text-base font-bold text-orange-700">{sheetLabel(w, lengthFt ?? config.min_ft, t)}</span>
                        </span>
                      ))}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm text-gray-600">{config.promises[t]}</p>
                  {t === 'standard' && (
                    <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-orange-600">Most orders</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── Specs & straight answers ── */}
      <section className="border-t border-gray-200 bg-white">
        <div className="container mx-auto max-w-5xl px-4 py-10 sm:py-14">
          <h2 className="font-display text-2xl font-bold text-gray-900 sm:text-3xl">The fine print, plainly</h2>
          <div className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-2">
            {[
              {
                q: 'What files work?',
                a: 'Transparent-background PNG, up to 500 MB — 3,600 px wide for a 12″ sheet, 6,600 px for a 22″ sheet or 10,200 px for a 34″ sheet (all 300 DPI). The width of your file picks the roll. What you upload is exactly what prints — we don’t edit your file.',
              },
              {
                q: 'What do transfers press onto?',
                a: 'Cotton, poly, blends, canvas, denim — light or dark garments. The white underbase keeps colors bright on anything.',
              },
              {
                q: 'How do I press them?',
                a: '300°F for 10–12 seconds with firm pressure, then peel hot. A second 5-second press with parchment sets the finish.',
              },
              {
                q: 'How long do they keep?',
                a: 'Stored cool and dry, transfers press just as well for up to a year — order a full sheet now, press as you need them.',
              },
              {
                q: 'Do you print for other shops?',
                a: 'Yes — plenty of local printers run their gang sheets through us. Your art stays yours, and files are kept private.',
              },
              {
                q: 'Pickup or shipping?',
                a: 'Free pickup in Fairburn, GA, or flat-rate shipping anywhere in the US.',
              },
            ].map((f) => (
              <div key={f.q}>
                <h3 className="text-sm font-bold text-gray-900">{f.q}</h3>
                <p className="mt-1 text-sm leading-relaxed text-gray-600">{f.a}</p>
              </div>
            ))}
          </div>
          <div className="mt-10 rounded-2xl bg-gray-900 px-6 py-6 text-center">
            <p className="font-display text-xl font-bold uppercase text-white" style={{ fontWeight: 900 }}>
              Ready when you are.
            </p>
            <a
              href="#order"
              className="mt-3 inline-block rounded-xl bg-orange-600 px-8 py-3 text-sm font-bold text-white transition hover:bg-orange-700"
            >
              Order a sheet
            </a>
          </div>
        </div>
      </section>
    </Layout>
  );
}
