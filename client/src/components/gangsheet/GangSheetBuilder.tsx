import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Canvas as FabricCanvas, FabricImage, FabricObject, Line, FabricText, Rect } from 'fabric';
import {
  ArrowLeft, Maximize, Layout, Download, Save, Upload,
  FolderOpen, Trash2, Loader2, Plus, Minus, Check,
  DollarSign, Info, X, Wand2, Eraser, RotateCw, Undo2, Send, Crop, Maximize2, MoreVertical
} from 'lucide-react';
import SendToVendorDialog, { type VendorSendPayload } from './SendToVendorDialog';
import { logActivityOnce } from '@/lib/activity';
import {
  PX_PER_FOOT, DISPLAY_SCALE, MAX_SHEET_LENGTH_FT, MIN_SHEET_LENGTH_FT,
  EDGE_PADDING_PX, EDGE_PADDING_IN, PRICING, GRID_COLOR_MINOR, GRID_LABEL_COLOR,
  SHEET_WIDTH_OPTIONS_IN, DEFAULT_SHEET_WIDTH_IN, sheetWidthPx as widthToPx, normalizeSheetWidth,
  pxToInches, pxToFeet, inchesToPx, feetToPx,
  type PricingTier, type SheetWidthIn
} from '@/lib/gangsheet/constants';
import { calculateDPI, getDPIStatus, getImageDimensions, DPI_COLORS } from '@/lib/gangsheet/dpiUtils';
import { readImageDpiFromFile, readImageDpiFromUrl, stampPngDpi } from '@/lib/gangsheet/imageDpi';
import { packDesigns, type PackItem } from '@/lib/gangsheet/binPacking';
import { loadFabricImage } from '@tshirtbrothers/design-studio';

// Types
interface DesignSnapshot {
  imageUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  printWidthInches: number;
  printHeightInches: number;
  dpi: number;
}

interface DesignItem {
  id: string;
  name: string;
  imageUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  printWidthInches: number;
  printHeightInches: number;
  quantity: number;
  dpi: number;
  rotation?: number; // degrees, 0/90/180/270
  // Enlarged by the local Lanczos path, not the AI upscaler. The pixel count
  // went up; the detail did not. The DPI badge says so, because a resampled
  // 300 reading must not be mistaken for a genuinely 300 DPI file.
  resampled?: boolean;
  history?: DesignSnapshot[]; // stack of previous states for undo
  // Visible-art bounds as fractions of the natural image (alpha trim).
  // Many customer PNGs carry fat transparent margins; packing the visible
  // art instead of the file rectangle is what keeps sheets tight.
  trim?: { x: number; y: number; w: number; h: number };
  // Flattened white background detected (opaque image, near-white border).
  // DTF prints white as white ink, so this is almost always a mistake —
  // the row shows a warning with a one-click Remove BG fix. Cleared when
  // the customer removes the background or explicitly keeps it.
  whiteBg?: boolean;
}

// Detect a flattened white background: no meaningful transparency AND a
// mostly near-white border ring. Mirrors the server-side check in
// gangsheetStore.js so the customer sees the warning the moment they add
// the file, not after checkout. False on any failure (taint, decode).
async function detectWhiteBackground(imageUrl: string): Promise<boolean> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imageUrl;
    });
    const SIZE = 64;
    const cnv = document.createElement('canvas');
    cnv.width = SIZE; cnv.height = SIZE;
    const ctx = cnv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
    const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    let transparent = 0;
    for (let i = 0; i < SIZE * SIZE; i++) {
      if (data[i * 4 + 3]! < 32) transparent++;
    }
    if (transparent / (SIZE * SIZE) > 0.02) return false;
    let border = 0, whiteOpaque = 0;
    const check = (x: number, y: number) => {
      const o = (y * SIZE + x) * 4;
      border++;
      if (data[o]! >= 240 && data[o + 1]! >= 240 && data[o + 2]! >= 240 && data[o + 3]! >= 224) whiteOpaque++;
    };
    for (let x = 0; x < SIZE; x++) { check(x, 0); check(x, SIZE - 1); }
    for (let y = 1; y < SIZE - 1; y++) { check(0, y); check(SIZE - 1, y); }
    return whiteOpaque / border >= 0.8;
  } catch {
    return false;
  }
}

// Measure the opaque bounding box of an image (fractions of natural size).
// Samples at <=512px for speed; falls back to the full rect on any failure
// (cross-origin taint, decode error).
async function measureAlphaTrim(imageUrl: string): Promise<{ x: number; y: number; w: number; h: number } | undefined> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imageUrl;
    });
    const scale = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const cnv = document.createElement('canvas');
    cnv.width = w; cnv.height = h;
    const ctx = cnv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3]! > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return undefined; // fully transparent — leave as-is
    // One sampled-pixel bleed so we never clip a soft edge.
    minX = Math.max(0, minX - 1); minY = Math.max(0, minY - 1);
    maxX = Math.min(w - 1, maxX + 1); maxY = Math.min(h - 1, maxY + 1);
    const frac = { x: minX / w, y: minY / h, w: (maxX - minX + 1) / w, h: (maxY - minY + 1) / h };
    // JPEGs and full-bleed art trim to ~the whole rect — skip the noise.
    if (frac.w > 0.98 && frac.h > 0.98) return undefined;
    return frac;
  } catch {
    return undefined;
  }
}

// Is this failure "the AI service is down" rather than "this image is
// wrong"? The upscale route answers 502 and a sentence naming the status
// for anything transient upstream; that's the case worth offering a local
// enlarge for. A bad file or an OOM on a huge graphic is not.
function isUpstreamUnavailable(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  return /temporarily unavailable|50[234]|53\d|Replicate returned/i.test(msg);
}

// Packing dimensions for a design: the visible art size in px plus the
// offset from the file's top-left corner to the art's top-left corner.
function packDims(d: DesignItem) {
  // Server composition requires the entire source rectangle inside the film.
  // Upload already trims transparent padding; never subtract trim offsets
  // from packed coordinates because that can create negative positions.
  return { w: inchesToPx(d.printWidthInches), h: inchesToPx(d.printHeightInches), offX: 0, offY: 0 };
}

function getToken() { return localStorage.getItem('tsb_token') || ''; }
const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` });

// Umami custom event, if the tracker loaded (adblock / script failure = no-op).
// Copied idiom from DtfStorePage.tsx rather than imported — page/component
// modules in this app don't import helpers from each other.
function trackEvent(event: string, data?: Record<string, unknown>): void {
  const w = window as unknown as {
    umami?: { track: (e: string, d?: Record<string, unknown>) => void };
  };
  try { w.umami?.track(event, data); } catch { /* analytics must never break the page */ }
}

// sessionStorage stash DtfStorePage restores on mount — key + shape must
// match DtfStorePage.tsx's UPLOAD_STASH_KEY / UploadedFile exactly (see
// that file's comment on why it survives a Stripe back-button trip).
const DTF_UPLOAD_STASH_KEY = 'dtf_upload_stash';

// Mirrors server/routes/gangsheetStore.js's SHEET_CAP so the "x of 20
// sheets" copy in the My Sheets panel matches what the server enforces.
const CUSTOMER_SHEET_CAP = 20;

interface GangSheetBuilderProps {
  // 'customer' points the sheet CRUD calls at /api/gangsheet-store/sheets
  // (own-sheets-only, enforced server-side), hides admin-only panels, and
  // enables the checkout handoff. Defaults to 'admin' so the existing
  // /admin/gangsheet route needs no changes.
  mode?: 'admin' | 'customer';
}

// ─── Main Component ──────────────────────────────────────────────────────────

export default function GangSheetBuilder({ mode = 'admin' }: GangSheetBuilderProps = {}) {
  const navigate = useNavigate();
  // One-shot guard for the ?fromQuote= canvas preload.
  const fromQuoteConsumed = useRef(false);
  // The quote this sheet was laid out for, read once at mount. It rides along
  // to /admin/vendor-send so the quote's "Gang sheets ordered" step ticks
  // itself when the vendor actually receives the file.
  const fromQuoteId = useRef<string | null>(
    new URLSearchParams(window.location.search).get('fromQuote'),
  );
  const { id: sheetId } = useParams();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<FabricCanvas | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const apiBase = mode === 'customer' ? '/api/gangsheet-store/sheets' : '/api/admin/gangsheets';

  // Sheet state
  const [sheetName, setSheetName] = useState('Untitled Sheet');
  const [designs, setDesigns] = useState<DesignItem[]>([]);
  // Fresh designs for canvas event handlers registered once at init.
  const designsRef = useRef<DesignItem[]>([]);
  useEffect(() => { designsRef.current = designs; }, [designs]);
  // Canvas event handlers are registered once on mount, so they'd close
  // over stale state — these refs always point at the latest versions of
  // the size/fit machinery (assigned below, after the functions exist).
  const updateDesignSizeRef = useRef<(designId: string, widthInches: number) => void>(() => {});
  const checkFitRef = useRef<() => void>(() => {});
  const [pricingTier, setPricingTier] = useState<PricingTier>('standard');
  const [zoom, setZoom] = useState(1);
  // Gap between designs for auto-place/arrange. 0.1" was the hardcoded
  // default; Kevin wants room to widen it (cut lines, weeding room).
  const [spacingIn, setSpacingIn] = useState(0.1);
  const spacingPx = Math.round(spacingIn * 300);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [vendorDialogOpen, setVendorDialogOpen] = useState(false);
  // File-menu (Illustrator-style) + email/text share dialog — admin mode.
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [shareKind, setShareKind] = useState<null | 'email' | 'sms'>(null);
  const [shareTo, setShareTo] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  useEffect(() => {
    if (mode === 'customer') logActivityOnce('gang_sheet_builder_open');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // loading tracks a loadSheet() in flight. It must NOT gate the whole
  // render (see below): the canvas has to mount before loadSheet can
  // populate it, so starting `true` here deadlocked deep-linked /:id
  // opens into a permanent spinner (canvas waits on loading, loadSheet
  // waits on canvas).
  const [loading, setLoading] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const [dbId, setDbId] = useState<number | null>(sheetId ? parseInt(sheetId) : null);

  // UI state
  const [activePanel, setActivePanel] = useState<'upload' | 'library' | 'pricing' | null>('upload');
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [selectedDesign, setSelectedDesign] = useState<string | null>(null);
  const [sheetLengthFt, setSheetLengthFt] = useState(1);
  const [designCount, setDesignCount] = useState(0);
  const [fitError, setFitError] = useState<string | null>(null);
  const [fitNotice, setFitNotice] = useState<{ from: number; to: number } | null>(null);
  // Set when the declared sheet length exceeds what the designs need —
  // blank feet are paid-for film, so we offer a one-tap trim.
  const [trimSuggestFt, setTrimSuggestFt] = useState<number | null>(null);
  const [aiBusyId, setAiBusyId] = useState<string | null>(null);
  // Manual crop modal — which design is being cropped, the crop box as
  // fractions of the image (resolution-independent), and drag bookkeeping.
  const [cropDesignId, setCropDesignId] = useState<string | null>(null);
  const [cropRect, setCropRect] = useState({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const [cropBusy, setCropBusy] = useState(false);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const cropDragRef = useRef<{ mode: string; startX: number; startY: number; rect: { x: number; y: number; w: number; h: number } } | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // My Sheets panel (customer mode only) — list of the customer's own saved
  // sheets, fetched from the same /sheets endpoint persistSheet() writes to.
  const [mySheets, setMySheets] = useState<{ id: number; name: string; sheet_length_ft: number; status: string; preview_url?: string | null; updated_at: string }[]>([]);
  const [mySheetsOpen, setMySheetsOpen] = useState(false);
  const [mySheetsLoading, setMySheetsLoading] = useState(false);

  // Live min_ft/max_ft from the store's admin-editable settings, captured
  // alongside liveRates below. Falls back to the static constants until the
  // fetch resolves (or if it never does) — same fallback idiom as
  // effectiveRates just below.
  const [configLimits, setConfigLimits] = useState<{ minFt: number; maxFt: number }>({
    minFt: MIN_SHEET_LENGTH_FT,
    maxFt: MAX_SHEET_LENGTH_FT,
  });

  // Formerly capped at 11 ft for the CUSTOMER builder (Chrome's 2D canvas
  // area ceiling of ~268M px² made anything longer un-exportable in-browser
  // — see git history for the old "I3 recalibration" note). The customer
  // checkout handoff (handleCheckoutSheet) no longer runs canvas export at
  // all: it POSTs placement JSON to /api/gangsheet-store/compose and the
  // server renders the sheet with sharp, so the browser's canvas ceiling is
  // irrelevant to that path now. Both modes use the full store-configured
  // max_ft; the pre-checkout guard in handleCheckoutSheet still enforces it
  // (and /compose enforces it again server-side, authoritatively).
  // ADMIN mode's Export PNG button (handleExport) is UNCHANGED — it still
  // runs generateFullResExport() client-side, so its own 250M px² budget +
  // dataURL sanity check remain the real backstop for that path.
  const BUILDER_MAX_FT = configLimits.maxFt;

  /* ── Sheet width ────────────────────────────────────────────────────
     The store sells a 12", a 22" and a 34" roll. Width drives the canvas, the
     bin packer, every clamp, and the $/ft rate, so it lives here and
     everything below reads sheetWidthPx rather than a constant. */
  const [sheetWidthIn, setSheetWidthIn] = useState<SheetWidthIn>(DEFAULT_SHEET_WIDTH_IN);
  const sheetWidthPx = widthToPx(sheetWidthIn);

  // Live $/ft rates from the store's admin-editable settings — the PRICING
  // constants below are stale display copy (e.g. $6/$8/$12) that don't match
  // what /dtf actually charges (server-side rates.standard/rush/hot_rush,
  // in cents). null until the fetch resolves; effectiveRates (below) falls
  // back to PRICING only if the fetch never succeeds. Fetched in BOTH
  // modes — admin should see the true price too, since total_cost persists
  // into gang_sheets and surfaces in AdminPage's sheet list.
  //
  // Keyed by width now: each roll is a separate vendor SKU with its own
  // ladder, so a 34" sheet priced off the 22" rates would undercharge by
  // about 50%.
  const [liveRatesByWidth, setLiveRatesByWidth] =
    useState<Record<number, Record<PricingTier, number>> | null>(null);
  // Widths the store is actually selling right now. 12" and 34" can be switched
  // off in /admin, and the selector must not offer what checkout rejects.
  const [offeredWidths, setOfferedWidths] = useState<readonly number[]>(SHEET_WIDTH_OPTIONS_IN);
  // Set when the shop is closed from /admin. Layout and saving still work;
  // only the checkout handoff is held, since /dtf would refuse it anyway.
  const [closedLabel, setClosedLabel] = useState<string | null>(null);
  // The mount fetch below sets this once. A closure can end while the tab
  // stays open (the reopen date arrives, or admin reopens), so look again
  // whenever the customer comes back to the tab, and clear it when open.
  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      fetch('/api/gangsheet-store/config')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { closure?: { closed?: unknown; reopens_label?: unknown } } | null) => {
          if (!data) return;
          if (data.closure?.closed === true) {
            setClosedLabel(typeof data.closure.reopens_label === 'string'
              ? `Closed — reopens ${data.closure.reopens_label}`
              : 'Closed right now');
          } else {
            setClosedLabel(null);
          }
        })
        .catch(() => { /* keep whatever we last knew */ });
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, []);
  useEffect(() => {
    type RateShape = { standard?: unknown; rush?: unknown; hot_rush?: unknown };
    const toTiers = (r: RateShape): Record<PricingTier, number> | null => (
      !r || typeof r.standard !== 'number' || typeof r.rush !== 'number' || typeof r.hot_rush !== 'number'
        ? null
        // Server cents -> display dollars; hot_rush (server) -> hotRush
        // (PricingTier) is the only key that doesn't map 1:1.
        : { standard: r.standard / 100, rush: r.rush / 100, hotRush: r.hot_rush / 100 }
    );
    fetch('/api/gangsheet-store/config')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`config ${r.status}`))))
      .then((data: {
        rates?: RateShape; min_ft?: unknown; max_ft?: unknown;
        widths?: Array<{ in?: unknown; rates?: RateShape }>;
        closure?: { closed?: unknown; reopens_label?: unknown };
      }) => {
        if (data.closure?.closed === true) {
          setClosedLabel(typeof data.closure.reopens_label === 'string'
            ? `Closed — reopens ${data.closure.reopens_label}`
            : 'Closed right now');
        }
        const byWidth: Record<number, Record<PricingTier, number>> = {};
        // Preferred shape. Falls back to the flat `rates` key, which is
        // the 22" ladder and predates widths — an older server still
        // prices the default roll correctly instead of showing nothing.
        if (Array.isArray(data.widths)) {
          for (const w of data.widths) {
            const tiers = toTiers(w?.rates as RateShape);
            if (typeof w?.in === 'number' && tiers) byWidth[w.in] = tiers;
          }
        }
        if (!Object.keys(byWidth).length) {
          const flat = toTiers(data.rates as RateShape);
          if (!flat) throw new Error('unexpected /config shape');
          byWidth[DEFAULT_SHEET_WIDTH_IN] = flat;
        }
        setLiveRatesByWidth(byWidth);
        const widths = Object.keys(byWidth).map(Number).sort((a, b) => a - b);
        setOfferedWidths(widths);
        // A roll that was switched off while this tab was open would
        // otherwise leave the builder laying out a sheet nobody can buy.
        setSheetWidthIn((w) => (widths.includes(w) ? w : DEFAULT_SHEET_WIDTH_IN));
        // min_ft/max_ft (I2) travel with the same response but are validated
        // separately — a malformed rates shape above already threw, so a bad
        // shape here just leaves configLimits at its static-constant default
        // instead of failing the whole fetch.
        if (typeof data.min_ft === 'number' && typeof data.max_ft === 'number') {
          setConfigLimits({ minFt: data.min_ft, maxFt: data.max_ft });
        }
      })
      .catch((err) => {
        console.error('[gangsheet] failed to load live store rates — falling back to static PRICING constants:', err);
      });
  }, []);
  const liveRates = liveRatesByWidth?.[sheetWidthIn] ?? null;
  const effectiveRates: Record<PricingTier, number> = liveRates ?? {
    standard: PRICING.standard.rate,
    rush: PRICING.rush.rate,
    hotRush: PRICING.hotRush.rate,
  };

  // Library data
  const [libraryDesigns, setLibraryDesigns] = useState<{ id: number; name: string; image_url: string; category?: string }[]>([]);
  const [artLibrary, setArtLibrary] = useState<{ id: number; name: string; image_url: string }[]>([]);
  const [artLibraryQ, setArtLibraryQ] = useState('');
  useEffect(() => {
    if (mode !== 'admin') return;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/design/art-library?limit=30${artLibraryQ.trim() ? `&q=${encodeURIComponent(artLibraryQ.trim())}` : ''}`);
        if (r.ok) {
          const d = await r.json();
          setArtLibrary(d.designs || d || []);
        }
      } catch { /* optional */ }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artLibraryQ, mode]);
  const [quoteDesigns, setQuoteDesigns] = useState<{ id: string; customer_name: string; design_url: string; product_name: string; paid: boolean; fileNo: number; fileCount: number }[]>([]);
  // Art that lives outside live quotes — per-customer assets and paid
  // DTF-store orders. Fetched from /admin/library-art in one call.
  // Mockups are deliberately excluded: gang sheets take print graphics,
  // not flattened shirt previews.
  const [extraArt, setExtraArt] = useState<{
    customer_assets: { id: number; name: string; image_url: string; customer_name: string | null }[];
    dtf_orders: { id: number; customer_name: string; length_ft: number; file_url: string; thumb_url: string }[];
  }>({ customer_assets: [], dtf_orders: [] });
  // Production focus: default to art from quotes whose deposit was paid.
  const [paidQuotesOnly, setPaidQuotesOnly] = useState(true);
  // One search box filters every Library section (customer, product,
  // design name, category) client-side — all lists are already in memory.
  const [librarySearch, setLibrarySearch] = useState('');

  // ─── Canvas Initialization ──────────────────────────────────────────────

  const initCanvas = useCallback(() => {
    if (!canvasRef.current || fabricRef.current) return;

    // Phones and tablets: Fabric's default 13px corner handles are too small
    // to grab with a finger. Bigger, solid handles on touch screens only;
    // a mouse keeps the desktop defaults.
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
      Object.assign(FabricObject.ownDefaults, {
        cornerSize: 22,
        touchCornerSize: 44,
        transparentCorners: false,
        cornerStyle: 'circle',
      });
    }

    const initialHeight = feetToPx(1); // 12 inches (1 ft) — user changes via the Length input
    const canvas = new FabricCanvas(canvasRef.current, {
      width: sheetWidthPx,
      height: initialHeight,
      backgroundColor: '#ffffff',
      selection: true,
    });

    // Set initial zoom to fit viewport.
    // IMPORTANT: when using setZoom(scale), we must NOT also shrink CSS via
    // cssOnly — that would double-apply the scale (once by fabric's zoom,
    // once by CSS compression). Shrink bitmap + CSS together so zoom alone
    // handles the downscale.
    const container = containerRef.current;
    const viewportWidth = container ? container.clientWidth - 40 : 800;
    const scale = viewportWidth / sheetWidthPx;
    canvas.setZoom(scale);
    canvas.setDimensions({
      width: sheetWidthPx * scale,
      height: initialHeight * scale,
    });

    setZoom(scale);
    drawGrid(canvas, initialHeight);
    fabricRef.current = canvas;
    setCanvasReady(true);

    // Selection events
    canvas.on('selection:created', (e) => {
      const obj = e.selected?.[0];
      if ((obj as any)?.data?.designId) setSelectedDesign((obj as any).data.designId);
    });
    // Tapping design B while A is selected fires 'updated', not 'created'.
    // Without this the highlight (and the phone quick bar's Remove) stayed
    // on A.
    canvas.on('selection:updated', () => {
      const obj = canvas.getActiveObject();
      setSelectedDesign((obj as any)?.data?.designId ?? null);
    });
    canvas.on('selection:cleared', () => setSelectedDesign(null));

    // Keep the VISIBLE art inside the printable margin while dragging or
    // after a resize. Transparent file edges may hang past the margin —
    // only the opaque art is held inside.
    const clampToSheet = (e: { target?: unknown }) => {
      const obj = e.target as FabricImage | undefined;
      const designId = (obj as any)?.data?.designId;
      if (!obj || !designId) return;
      const d = designsRef.current.find((x) => x.id === designId);
      const t = d?.trim;
      const w = obj.getScaledWidth?.() || 0;
      const h = obj.getScaledHeight?.() || 0;
      const offX = t ? t.x * w : 0;
      const offY = t ? t.y * h : 0;
      const visW = t ? t.w * w : w;
      const visH = t ? t.h * h : h;
      const sheetH = canvas.getHeight() / (canvas.getZoom() || 1);
      const minLeft = EDGE_PADDING_PX - offX;
      const maxLeft = sheetWidthPx - EDGE_PADDING_PX - visW - offX;
      const minTop = EDGE_PADDING_PX - offY;
      const maxTop = Math.max(minTop, sheetH - EDGE_PADDING_PX - visH - offY);
      const left = Math.min(Math.max(obj.left || 0, minLeft), Math.max(minLeft, maxLeft));
      const top = Math.min(Math.max(obj.top || 0, minTop), maxTop);
      if (left !== obj.left || top !== obj.top) {
        obj.set({ left, top });
        obj.setCoords();
      }
    };
    canvas.on('object:moving', clampToSheet);
    canvas.on('object:modified', clampToSheet);

    // Resizing a graphic with the canvas handles must refresh the sheet
    // exactly like typing a width does (Kevin 2026-10-06): sync the new
    // size into state (all copies of the design follow), repack overlaps,
    // re-run fit — which auto-bumps the sheet length — and reprice. A
    // plain move still re-checks fit so the trim suggestion stays honest.
    const syncAfterModify = (e: { target?: unknown }) => {
      const obj = e.target as FabricImage | undefined;
      const designId = (obj as any)?.data?.designId;
      if (!obj || !designId) return;
      const d = designsRef.current.find((x) => x.id === designId);
      if (!d) return;
      const wIn = (obj.getScaledWidth?.() || 0) / inchesToPx(1);
      if (Math.abs(wIn - d.printWidthInches) > 0.02) {
        updateDesignSizeRef.current(designId, wIn);
      } else {
        checkFitRef.current();
      }
    };
    canvas.on('object:modified', syncAfterModify);

    return () => {
      canvas.dispose();
      fabricRef.current = null;
      setCanvasReady(false);
    };
  }, []);

  useEffect(() => {
    const cleanup = initCanvas();
    return () => cleanup?.();
  }, [initCanvas]);

  // ─── Grid Drawing ───────────────────────────────────────────────────────

  function drawGrid(canvas: FabricCanvas, height: number) {
    // Remove existing grid
    const objects = canvas.getObjects();
    objects.forEach(obj => {
      if ((obj as any).data?.isGrid) canvas.remove(obj);
    });

    // Horizontal foot markers — light dashed lines every 12" so customers
    // can see how much sheet each foot of length buys them.
    for (let ft = 1; ft <= pxToFeet(height); ft++) {
      const y = ft * PX_PER_FOOT;
      const line = new Line([0, y, sheetWidthPx, y], {
        stroke: '#cbd5e1',
        strokeWidth: 6,
        strokeDashArray: [50, 35],
        selectable: false,
        evented: false,
        excludeFromExport: true,
        data: { isGrid: true },
      });
      canvas.add(line);

      const label = new FabricText(`${ft} ft`, {
        left: 20,
        top: y + 10,
        fontSize: 44,
        fontWeight: 'bold',
        fill: GRID_LABEL_COLOR,
        selectable: false,
        evented: false,
        excludeFromExport: true,
        data: { isGrid: true },
      });
      canvas.add(label);
    }

    // Vertical lines (1-inch intervals, subtle)
    for (let inch = 1; inch < 22; inch++) {
      const x = inch * 300;
      const line = new Line([x, 0, x, height], {
        stroke: GRID_COLOR_MINOR,
        strokeWidth: 1,
        selectable: false,
        evented: false,
        excludeFromExport: true,
        data: { isGrid: true },
      });
      canvas.add(line);
    }

    // Border
    const border = new Line([sheetWidthPx - 1, 0, sheetWidthPx - 1, height], {
      stroke: '#d1d5db',
      strokeWidth: 2,
      selectable: false,
      evented: false,
      excludeFromExport: true,
      data: { isGrid: true },
    });
    canvas.add(border);

    // Safe-zone dashed outline: 0.25" inset from every edge.
    // Stroke is thick in canvas-units because canvas display is zoomed way down.
    const safeZone = new Rect({
      left: EDGE_PADDING_PX,
      top: EDGE_PADDING_PX,
      width: sheetWidthPx - 2 * EDGE_PADDING_PX,
      height: height - 2 * EDGE_PADDING_PX,
      fill: 'rgba(0,0,0,0)',
      stroke: '#ea580c',
      strokeWidth: 20,
      strokeDashArray: [60, 40],
      strokeUniform: true,
      selectable: false,
      evented: false,
      excludeFromExport: true,
      data: { isGrid: true },
    });
    canvas.add(safeZone);

    canvas.sendObjectToBack(border);
    canvas.renderAll();
  }

  // ─── Design Management ──────────────────────────────────────────────────

  async function addDesignToCanvas(
    imageUrl: string,
    name: string,
    targetWidthInches?: number,
    initialQuantity?: number,
    sourceDpi?: number | null,
  ) {
    const canvas = fabricRef.current;
    if (!canvas) return;

    try {
      const dims = await getImageDimensions(imageUrl);
      // If the file declared its own resolution, that IS the physical size the
      // customer authored — honour it instead of guessing. Only clamped to
      // what the roll can physically print. Without metadata we fall back to
      // the old heuristic: at least 6" so low-res graphics are still visible,
      // capped at 10" or the natural max if it's larger.
      const maxPrintableIn = sheetWidthIn - EDGE_PADDING_IN * 2;
      // Designs that arrive as a URL (Design Lab library, a past quote, a DTF
      // order, the art library) have no File to read, so fetch the stored
      // object's header. Only when we're actually going to use it — a restored
      // layout passes an explicit width and needs no lookup.
      let effectiveDpi = sourceDpi ?? null;
      if (!targetWidthInches && !effectiveDpi && /^https?:/i.test(imageUrl)) {
        effectiveDpi = await readImageDpiFromUrl(imageUrl);
      }
      let printW: number;
      if (targetWidthInches) {
        printW = targetWidthInches;
      } else if (effectiveDpi) {
        printW = Math.min(dims.width / effectiveDpi, maxPrintableIn);
      } else {
        const maxWidth = pxToInches(dims.width);
        printW = Math.max(6, Math.min(maxWidth, 10));
      }
      const printH = printW * (dims.height / dims.width);
      const dpi = calculateDPI(dims.width, printW);

      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const design: DesignItem = {
        id,
        name,
        imageUrl,
        naturalWidth: dims.width,
        naturalHeight: dims.height,
        printWidthInches: printW,
        printHeightInches: printH,
        quantity: Math.max(1, initialQuantity ?? 1),
        dpi,
      };

      setDesigns(prev => [...prev, design]);
      void measureAlphaTrim(imageUrl).then((trim) => {
        if (trim) setDesigns((prev) => prev.map((x) => (x.id === id ? { ...x, trim } : x)));
      });
      void detectWhiteBackground(imageUrl).then((flag) => {
        if (flag) setDesigns((prev) => prev.map((x) => (x.id === id ? { ...x, whiteBg: true } : x)));
      });

      const img = await loadFabricImage(imageUrl);
      // Do NOT set img.width/height on Fabric Image — it crops instead of resizes.
      // Use HTMLImageElement.naturalWidth for scale math; fabric's img.width
      // should already match this once fromURL finishes loading.
      const el = img.getElement() as HTMLImageElement;
      const natW = el?.naturalWidth || dims.width;
      const targetW = inchesToPx(printW);
      const targetH = targetW * (dims.height / dims.width);
      const scale = targetW / natW;

      // Place the new graphic after any existing graphics: try to fit it to
      // the right of the right-most existing graphic on the bottom-most row;
      // if it won't fit, start a new row below all existing content.
      const existingObjs = canvas.getObjects().filter(o => !(o as any).data?.isGrid);
      let startLeft = EDGE_PADDING_PX;
      let startTop = EDGE_PADDING_PX;
      if (existingObjs.length > 0) {
        let maxBottom = EDGE_PADDING_PX;
        let rightmostOnLastRow = EDGE_PADDING_PX;
        let lastRowTop = 0;
        for (const o of existingObjs) {
          const b = (o.top || 0) + (o.getScaledHeight?.() || 0);
          if (b > maxBottom) maxBottom = b;
        }
        // Find objects whose bottom == maxBottom (i.e. live in the last row)
        for (const o of existingObjs) {
          const b = (o.top || 0) + (o.getScaledHeight?.() || 0);
          if (Math.abs(b - maxBottom) < 2) {
            const r = (o.left || 0) + (o.getScaledWidth?.() || 0);
            if (r > rightmostOnLastRow) rightmostOnLastRow = r;
            if ((o.top || 0) > lastRowTop) lastRowTop = (o.top || 0);
          }
        }
        const candidateLeft = rightmostOnLastRow + spacingPx;
        if (candidateLeft + targetW <= sheetWidthPx - EDGE_PADDING_PX) {
          startLeft = candidateLeft;
          startTop = lastRowTop;
        } else {
          startLeft = EDGE_PADDING_PX;
          startTop = maxBottom + spacingPx;
        }
      }

      img.set({
        left: startLeft,
        top: startTop,
        scaleX: scale,
        scaleY: scale,
        data: { designId: id, natW } as any,
      });
      // Reference targetH so linting doesn't complain (also helps document intent)
      void targetH;
      console.log('[gangsheet] add', {
        name,
        printW,
        natW,
        targetW,
        scale,
        fabricWidth: img.width,
        renderedCanvasPx: natW * scale,
        sheetPx: sheetWidthPx,
        pctOfSheet: `${((natW * scale) / sheetWidthPx * 100).toFixed(1)}%`,
        existingCount: existingObjs.length,
        placedAt: { left: startLeft, top: startTop },
      });

      canvas.add(img);

      // Restoring a saved sheet: place the remaining copies now (same
      // cursor walk as updateDesignQuantity's grow branch) — that helper
      // can't be used here because it reads `designs` state, which hasn't
      // flushed yet for this design.
      const copies = Math.max(1, initialQuantity ?? 1) - 1;
      if (copies > 0) {
        const copyW = targetW;
        const copyH = targetH;
        let cursorX = startLeft + copyW + spacingPx;
        let cursorY = startTop;
        for (let i = 0; i < copies; i++) {
          if (cursorX + copyW > sheetWidthPx - EDGE_PADDING_PX) {
            cursorX = EDGE_PADDING_PX;
            cursorY += copyH + spacingPx;
          }
          // eslint-disable-next-line no-await-in-loop
          const copy = await loadFabricImage(imageUrl);
          copy.set({ left: cursorX, top: cursorY, scaleX: scale, scaleY: scale, data: { designId: id, natW } as any });
          canvas.add(copy);
          cursorX += copyW + spacingPx;
        }
      }

      canvas.setActiveObject(img);
      canvas.renderAll();
      resolveOverlaps();
      checkFit();
      recalculateSheet();
    } catch (err) {
      console.error('Failed to add design:', err);
      alert('Failed to load image. Make sure it is accessible.');
    }
  }

  function removeDesign(designId: string) {
    const canvas = fabricRef.current;
    if (!canvas) return;

    // Remove ALL fabric objects that belong to this design (including clones)
    const objs = canvas.getObjects().filter(o => (o as any).data?.designId === designId);
    for (const o of objs) canvas.remove(o);

    setDesigns(prev => prev.filter(d => d.id !== designId));
    setSelectedDesign(null);
    checkFit();
    recalculateSheet();
  }

  // Rotate the underlying image bitmap 90° clockwise and re-apply. This way
  // the fabric object's width/height actually reflects the new orientation
  // (important for bounding-box overlap detection and bin packing).
  async function rotateImage90(dataUrl: string): Promise<string> {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = () => {
        // CORS fallback: try again without crossOrigin
        const j = new Image();
        j.onload = () => resolve(j);
        j.onerror = reject;
        j.src = dataUrl;
      };
      i.src = dataUrl;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const out = document.createElement('canvas');
    out.width = h;
    out.height = w;
    const ctx = out.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.translate(h / 2, w / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(img, -w / 2, -h / 2);
    return out.toDataURL('image/png');
  }

  async function undoDesign(designId: string) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const design = designs.find((d) => d.id === designId);
    if (!design || !design.history || design.history.length === 0) return;

    const prev = design.history[design.history.length - 1]!;
    const remainingHistory = design.history.slice(0, -1);

    setDesigns((prevDesigns) => prevDesigns.map((d) => (d.id === designId ? {
      ...d,
      imageUrl: prev.imageUrl,
      naturalWidth: prev.naturalWidth,
      naturalHeight: prev.naturalHeight,
      printWidthInches: prev.printWidthInches,
      printHeightInches: prev.printHeightInches,
      dpi: prev.dpi,
      history: remainingHistory,
    } : d)));

    // Swap every fabric copy's image back to the previous one
    const oldObjs = canvas.getObjects().filter((o) => (o as any).data?.designId === designId);
    for (const old of oldObjs) {
      const img = await loadFabricImage(prev.imageUrl);
      const scale = inchesToPx(prev.printWidthInches) / prev.naturalWidth;
      img.set({
        left: old.left || 0,
        top: old.top || 0,
        scaleX: scale,
        scaleY: scale,
        data: { designId } as any,
      });
      canvas.remove(old);
      canvas.add(img);
    }
    canvas.renderAll();
    resolveOverlaps();
    checkFit();
    recalculateSheet();
    // Restored a previous bitmap — re-measure its visible-art bounds.
    void measureAlphaTrim(prev.imageUrl).then((trim) => {
      setDesigns((prevDesigns) => prevDesigns.map((x) => (x.id === designId ? { ...x, trim } : x)));
    });
  }

  async function rotateDesign(designId: string) {
    const design = designs.find((d) => d.id === designId);
    if (!design || aiBusyId) return;
    setAiBusyId(designId);
    try {
      const rotated = await rotateImage90(design.imageUrl);
      // Shrink proportionally so physical print size matches what was there
      // (rotated by 90°). Use shrinkToNewDims: old dims are WxH, new are HxW,
      // so the print width scales by (H/W).
      await applyProcessedImage(designId, rotated, true);
    } catch (err: any) {
      console.error(err);
      alert(`Rotate failed: ${err?.message || err}`);
    } finally {
      setAiBusyId(null);
    }
  }

  async function updateDesignQuantity(designId: string, qty: number) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const clamped = Math.max(1, qty);
    const design = designs.find((d) => d.id === designId);
    setDesigns(prev => prev.map(d => d.id === designId ? { ...d, quantity: clamped } : d));
    if (!design) return;

    // Keep fabric object count in sync with quantity.
    const existing = canvas.getObjects().filter(o => (o as any).data?.designId === designId) as FabricImage[];
    console.log('[gangsheet] quantity', { designId, clamped, existingCount: existing.length });
    if (existing.length === clamped) return;

    if (existing.length > clamped) {
      for (let i = existing.length - 1; i >= clamped; i--) {
        canvas.remove(existing[i]!);
      }
      canvas.renderAll();
      checkFit();
      recalculateSheet();
      return;
    }

    // Too few: create additional copies from the same image URL so CORS-tainted
    // canvases don't break clone().
    const template = existing[0];
    if (!template) return;
    // Use the LAST existing copy as our starting anchor so we don't overlap
    // copies that were already placed in previous quantity bumps.
    const anchor = existing[existing.length - 1] ?? template;
    const need = clamped - existing.length;
    const scale = (template.scaleX as number) || 1;
    const copyW = (template.getScaledWidth?.() || inchesToPx(design.printWidthInches));
    const copyH = (template.getScaledHeight?.() || inchesToPx(design.printHeightInches));

    // Start one slot to the right of the last existing copy; if that'd overflow
    // the sheet width, wrap to the next row.
    let cursorX = (anchor.left || EDGE_PADDING_PX) + copyW + spacingPx;
    let cursorY = (anchor.top || EDGE_PADDING_PX);
    if (cursorX + copyW > sheetWidthPx - EDGE_PADDING_PX) {
      cursorX = EDGE_PADDING_PX;
      cursorY += copyH + spacingPx;
    }
    for (let i = 0; i < need; i++) {
      // eslint-disable-next-line no-await-in-loop
      const img = await loadFabricImage(design.imageUrl);
      img.set({
        left: cursorX,
        top: cursorY,
        scaleX: scale,
        scaleY: scale,
        data: { designId } as any,
      });
      canvas.add(img);
      cursorX += copyW + spacingPx;
      if (cursorX + copyW > sheetWidthPx - EDGE_PADDING_PX) {
        cursorX = EDGE_PADDING_PX;
        cursorY += copyH + spacingPx;
      }
    }
    canvas.renderAll();
    resolveOverlaps();
    checkFit();
    recalculateSheet();
  }

  // Check whether all graphics fit inside the user's chosen sheet length.
  // If they overflow, the canvas is grown VISUALLY so you can see the extra
  // rows, but `sheetLengthFt` (the price/save length) is NOT changed — an
  // error banner tells you to bump the length manually.
  // declaredFt overrides the state value — updateSheetLength passes the
  // brand-new length because setSheetLengthFt hasn't re-rendered yet, and
  // reading the stale closure here used to snap the canvas straight back
  // to the old size (2ft looked identical to 1ft).
  function checkFit(declaredFt: number = sheetLengthFt, opts: { manual?: boolean } = {}) {
    const canvas = fabricRef.current;
    if (!canvas) {
      setFitError(null);
      return true;
    }
    const objects = canvas.getObjects().filter((o) => !(o as any).data?.isGrid);
    let maxY = 0;
    let overWidth = false;
    for (const obj of objects) {
      const right = (obj.left || 0) + (obj.getScaledWidth?.() || 0);
      const bottom = (obj.top || 0) + (obj.getScaledHeight?.() || 0);
      if (right > sheetWidthPx + 1) overWidth = true;
      if (bottom > maxY) maxY = bottom;
    }
    const declaredSheetPx = feetToPx(declaredFt);
    const neededPx = Math.max(declaredSheetPx, maxY + spacingPx);
    const currentBitmapHeight = canvas.getHeight();
    // Fabric's own zoom, never the React state: callers routinely run
    // setZoom() and then checkFit() in the same tick, and the `zoom`
    // closure is still the PREVIOUS value until React re-renders. Reading
    // it here re-sized the canvas with the old scale — switching 22" ->
    // 34" left a 10,200 px sheet drawn at the 22" zoom, 1,127 CSS px wide
    // inside a 777 px pane, hanging off the left edge. Same stale-closure
    // trap the declaredFt parameter above exists to dodge.
    const z = canvas.getZoom() || zoom || 1;
    const currentSheetPxHeight = currentBitmapHeight / z;
    // Grow canvas visually if needed so all copies are visible.
    if (Math.abs(neededPx - currentSheetPxHeight) > 1) {
      canvas.setDimensions({
        width: sheetWidthPx * z,
        height: neededPx * z,
      });
      drawGrid(canvas, neededPx);
      canvas.renderAll();
    }
    if (overWidth) {
      setFitError(`Graphic is wider than the ${sheetWidthIn}" sheet. Reduce the width, or switch to a wider sheet.`);
      return false;
    }
    if (maxY > declaredSheetPx + 1) {
      // Auto-bump the declared sheet length so pricing matches what fits.
      const neededFt = Math.ceil(pxToFeet(maxY + spacingPx));
      if (neededFt > BUILDER_MAX_FT) {
        setSheetLengthFt(BUILDER_MAX_FT);
        setFitError(`Designs need ${neededFt} ft but the max sheet length is ${BUILDER_MAX_FT} ft. Split into two sheets, or reduce size/quantity.`);
        return false;
      }
      setSheetLengthFt(neededFt);
      setFitNotice({ from: declaredFt, to: neededFt });
      // A manual shrink attempt that got bumped back would otherwise look
      // like a dead button — say why the sheet can't get shorter.
      if (opts.manual && neededFt > declaredFt) {
        setTrimSuggestFt(null);
        setFitError(`Designs on this sheet fill ${neededFt} ft — delete designs or reduce size/quantity to shorten it.`);
        return true;
      }
    }
    // Opposite direction: declared length longer than the content needs.
    // Never auto-shrink (the customer may want spare film) — suggest it.
    const contentFt = objects.length > 0
      ? Math.max(1, Math.ceil(pxToFeet(maxY + spacingPx)))
      : 1;
    setTrimSuggestFt(declaredFt > contentFt ? contentFt : null);
    setFitError(null);
    return true;
  }

  // Trim fully-transparent pixels around the image so the subject fills the
  // bounding box. Used after Remove BG to reclaim the empty space the
  // background occupied.
  async function autoCropTransparent(dataUrl: string, alphaThreshold = 8): Promise<string> {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = dataUrl;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const src = document.createElement('canvas');
    src.width = w;
    src.height = h;
    const sctx = src.getContext('2d');
    if (!sctx) return dataUrl;
    sctx.drawImage(img, 0, 0);
    const data = sctx.getImageData(0, 0, w, h).data;

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = data[(y * w + x) * 4 + 3];
        if (a !== undefined && a > alphaThreshold) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return dataUrl; // fully transparent — nothing to crop
    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    if (cropW === w && cropH === h) return dataUrl; // already tight
    const out = document.createElement('canvas');
    out.width = cropW;
    out.height = cropH;
    const octx = out.getContext('2d');
    if (!octx) return dataUrl;
    octx.drawImage(src, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
    return out.toDataURL('image/png');
  }

  async function uploadDataUrlToSpaces(dataUrl: string, filename: string): Promise<string> {
    // Already a hosted URL (e.g. the upscaler now returns Spaces URLs
    // directly) — nothing to upload.
    if (!dataUrl.startsWith('data:')) return dataUrl;
    try {
      const res = await fetch('/api/quotes/upload-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ imageBase64: dataUrl, filename, customerEmail: 'admin-gangsheet' }),
      });
      if (!res.ok) return dataUrl; // fall back to dataUrl if upload fails
      const data = await res.json();
      return data.url || dataUrl;
    } catch {
      return dataUrl;
    }
  }

  async function applyProcessedImage(designId: string, dataUrl: string, shrinkToNewDims = false) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    // Measure new dims
    const dims = await getImageDimensions(dataUrl);
    const design = designs.find((d) => d.id === designId);
    if (!design) return;

    // If the processed image was cropped (e.g. background removed + trimmed),
    // shrink the print width proportionally so the subject stays at its
    // original physical size — reclaiming the empty background space on
    // the gang sheet instead of stretching the subject to fill it.
    let printW = design.printWidthInches;
    if (shrinkToNewDims && design.naturalWidth > 0) {
      const widthRatio = dims.width / design.naturalWidth;
      printW = Math.max(0.5, design.printWidthInches * widthRatio);
    }
    const printH = printW * (dims.height / dims.width);
    const newDpi = calculateDPI(dims.width, printW);

    // Upload the processed image to Spaces so future AI calls can pass a URL
    // instead of a giant base64 body (which causes 413 Payload Too Large).
    const uploadedUrl = await uploadDataUrlToSpaces(dataUrl, `${design.name || 'design'}-processed.png`);

    // Save current state to history so the user can undo this AI op
    const snapshot: DesignSnapshot = {
      imageUrl: design.imageUrl,
      naturalWidth: design.naturalWidth,
      naturalHeight: design.naturalHeight,
      printWidthInches: design.printWidthInches,
      printHeightInches: design.printHeightInches,
      dpi: design.dpi,
    };

    setDesigns((prev) => prev.map((d) => (d.id === designId ? {
      ...d,
      imageUrl: uploadedUrl,
      naturalWidth: dims.width,
      naturalHeight: dims.height,
      printWidthInches: printW,
      printHeightInches: printH,
      dpi: newDpi,
      history: [...(d.history || []), snapshot].slice(-10), // keep last 10
    } : d)));

    // Replace all fabric objects tied to this design
    const oldObjs = canvas.getObjects().filter((o) => (o as any).data?.designId === designId);
    for (const old of oldObjs) {
      const img = await loadFabricImage(dataUrl);
      const scale = inchesToPx(printW) / dims.width;
      img.set({
        left: old.left || 0,
        top: old.top || 0,
        scaleX: scale,
        scaleY: scale,
        data: { designId, natW: dims.width } as any,
      });
      canvas.remove(old);
      canvas.add(img);
    }
    canvas.renderAll();
    resolveOverlaps();
    checkFit();
    recalculateSheet();
    // New bitmap (rotate/BG-removal/upscale) — re-measure visible bounds
    // and re-run the white-background check (BG removal should clear it).
    void measureAlphaTrim(dataUrl).then((trim) => {
      setDesigns((prevD) => prevD.map((x) => (x.id === designId ? { ...x, trim } : x)));
    });
    void detectWhiteBackground(dataUrl).then((flag) => {
      setDesigns((prevD) => prevD.map((x) => (x.id === designId ? { ...x, whiteBg: flag } : x)));
    });
  }

  // Cut the selected crop rect out of the design at full native resolution
  // and swap it in via the same pipeline the AI tools use (history entry,
  // Spaces upload, fabric object replacement, DPI recalc). shrink=true so
  // the kept region stays at its original physical print size.
  async function applyCrop() {
    const design = designs.find((d) => d.id === cropDesignId);
    if (!design || cropBusy) return;
    setCropBusy(true);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.crossOrigin = 'anonymous';
        i.onload = () => resolve(i);
        i.onerror = () => {
          // CORS fallback: retry without crossOrigin (toDataURL will throw
          // on a tainted canvas and we surface that below).
          const j = new Image();
          j.onload = () => resolve(j);
          j.onerror = () => reject(new Error('Could not load image'));
          j.src = design.imageUrl;
        };
        i.src = design.imageUrl;
      });
      const sx = Math.max(0, Math.round(cropRect.x * img.naturalWidth));
      const sy = Math.max(0, Math.round(cropRect.y * img.naturalHeight));
      const sw = Math.max(10, Math.min(img.naturalWidth - sx, Math.round(cropRect.w * img.naturalWidth)));
      const sh = Math.max(10, Math.min(img.naturalHeight - sy, Math.round(cropRect.h * img.naturalHeight)));
      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const dataUrl = out.toDataURL('image/png');
      setCropDesignId(null);
      await applyProcessedImage(design.id, dataUrl, true);
    } catch (err: any) {
      alert(`Crop failed: ${err?.message || err}`);
    } finally {
      setCropBusy(false);
    }
  }

  async function handleRemoveBg(designId: string) {
    const design = designs.find((d) => d.id === designId);
    if (!design || aiBusyId) return;
    setAiBusyId(designId);
    try {
      const body = design.imageUrl.startsWith('data:')
        ? { imageBase64: design.imageUrl }
        : { imageUrl: design.imageUrl };
      const res = await fetch('/api/design/remove-bg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `remove-bg request failed (${res.status})`);
      if (!data.imageBase64) throw new Error('no image returned');
      // Trim the now-transparent background space so the subject fills the image,
      // and pass shrinkToNewDims so the print width shrinks proportionally
      // (reclaiming gang-sheet space instead of stretching the subject).
      const trimmed = await autoCropTransparent(data.imageBase64);
      await applyProcessedImage(designId, trimmed, true);
    } catch (err: any) {
      console.error(err);
      alert(`Background removal failed: ${err?.message || err}`);
    } finally {
      setAiBusyId(null);
    }
  }

  // Local Lanczos enlarge. No AI, no cost, no Replicate — and no new detail
  // either, which is why the design is flagged `resampled` afterwards.
  async function resampleLocally(designId: string) {
    const design = designs.find((d) => d.id === designId);
    if (!design) return;
    setAiBusyId(designId);
    try {
      const body = design.imageUrl.startsWith('data:')
        ? { imageBase64: design.imageUrl, scale: 4 }
        : { imageUrl: design.imageUrl, scale: 4 };
      const res = await fetch('/api/design/upscale-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `resize failed (${res.status})`);
      if (!data.imageUrl) throw new Error('no image returned');
      await applyProcessedImage(designId, data.imageUrl);
      setDesigns((prev) => prev.map((d) => (d.id === designId ? { ...d, resampled: true } : d)));
    } catch (err: any) {
      console.error(err);
      alert(err?.message || 'Resize failed — try again.');
    } finally {
      setAiBusyId(null);
    }
  }

  async function handleFixDpi(designId: string) {
    const design = designs.find((d) => d.id === designId);
    if (!design || aiBusyId) return;
    setAiBusyId(designId);
    try {
      const body = design.imageUrl.startsWith('data:')
        ? { imageBase64: design.imageUrl, scale: 4 }
        : { imageUrl: design.imageUrl, scale: 4 };
      const res = await fetch('/api/design/upscale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `upscale request failed (${res.status})`);
      const result = data.imageUrl || data.imageBase64;
      if (!result) throw new Error('no image returned');
      await applyProcessedImage(designId, result);
    } catch (err: any) {
      console.error(err);
      // Replicate goes down (502/503/530 — 2026-11-17). Rather than leaving
      // the shop stuck, offer the local enlarge — but say plainly that it
      // adds pixels, not detail, so nobody reads the new DPI as real sharpness.
      const unavailable = isUpstreamUnavailable(err);
      if (unavailable) {
        setAiBusyId(null);
        const go = window.confirm(
          `${err.message}\n\nEnlarge it here instead, without AI?\n\n`
          + 'This resamples the image (Lanczos): the pixel count and the DPI '
          + 'number go up, but no new detail is invented — the art will be '
          + 'exactly as sharp as it is now, just bigger. It gets badged '
          + '"resampled" so the sheet tells the truth about it.',
        );
        if (go) await resampleLocally(designId);
        return;
      }
      // The server already says what failed and why, in a sentence. Prefixing
      // it produced "Upscaling failed: Upscaling failed: ..." followed by a
      // page of Cloudflare HTML.
      alert(err?.message || 'Upscaling failed — try again.');
    } finally {
      setAiBusyId(null);
    }
  }

  function updateDesignSize(designId: string, widthInches: number) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const clampedW = Math.max(0.5, Math.min(22, widthInches));
    const target = designs.find((d) => d.id === designId);
    if (!target) return;
    const heightInches = clampedW * (target.naturalHeight / target.naturalWidth);
    const dpi = calculateDPI(target.naturalWidth, clampedW);
    setDesigns((prev) => prev.map((d) => (d.id === designId ? { ...d, printWidthInches: clampedW, printHeightInches: heightInches, dpi } : d)));
    const objs = canvas.getObjects().filter((o) => (o as any).data?.designId === designId);
    const targetPx = inchesToPx(clampedW);
    for (const obj of objs) {
      const img = obj as FabricImage;
      const el = img.getElement?.() as HTMLImageElement | undefined;
      const natW = el?.naturalWidth || (obj as any).data?.natW || target.naturalWidth;
      const scale = targetPx / natW;
      img.set({ scaleX: scale, scaleY: scale });
      img.setCoords();
      console.log('[gangsheet] resize', {
        designId,
        clampedW,
        targetPx,
        natW,
        scale,
        renderedCanvasPx: natW * scale,
        pctOfSheet: `${((natW * scale) / sheetWidthPx * 100).toFixed(1)}%`,
      });
    }
    canvas.renderAll();
    resolveOverlaps();
    checkFit();
    recalculateSheet();
  }
  // Keep the canvas-event refs current (registered once on mount, above).
  useEffect(() => {
    updateDesignSizeRef.current = updateDesignSize;
    checkFitRef.current = () => checkFit();
  });

  // After a size change, if any two objects overlap, bin-pack everything so
  // nobody's stacked on top of each other.
  function resolveOverlaps() {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const objects = canvas.getObjects().filter(o => !(o as any).data?.isGrid);
    if (objects.length === 0) return;
    const rects = objects.map((o) => ({
      obj: o,
      left: o.left || 0,
      top: o.top || 0,
      right: (o.left || 0) + (o.getScaledWidth?.() || 0),
      bottom: (o.top || 0) + (o.getScaledHeight?.() || 0),
    }));
    let hasOverlap = rects.some(r => r.left < 0 || r.top < 0 || r.right > sheetWidthPx);
    outer: for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
          hasOverlap = true;
          break outer;
        }
      }
    }
    if (!hasOverlap) return;

    // Build pack items (one per fabric object so packer knows about all
    // copies). Pack the VISIBLE art rect, not the file rect.
    const items: PackItem[] = [];
    const dimsById: Record<string, ReturnType<typeof packDims>> = {};
    for (const d of designs) {
      dimsById[d.id] = packDims(d);
      const copies = objects.filter((o) => (o as any).data?.designId === d.id);
      for (let i = 0; i < copies.length; i++) {
        items.push({
          id: d.id + '#' + i,
          width: dimsById[d.id]!.w,
          height: dimsById[d.id]!.h,
          quantity: 1,
        });
      }
    }
    const result = packDesigns(items, sheetWidthPx, spacingPx);

    // Map placements back to fabric objects
    const byDesign: Record<string, any[]> = {};
    for (const d of designs) {
      byDesign[d.id] = objects.filter((o) => (o as any).data?.designId === d.id);
    }
    const cursors: Record<string, number> = {};
    for (const placement of result.placements) {
      const designId = placement.id.split('#')[0]!;
      cursors[designId] = (cursors[designId] ?? -1) + 1;
      const list = byDesign[designId] ?? [];
      const obj = list[cursors[designId]!];
      if (obj) {
        const dm = dimsById[designId]!;
        obj.set({ left: placement.x - dm.offX, top: placement.y - dm.offY });
        obj.setCoords();
      }
    }
    canvas.renderAll();
  }

  function updateSheetLength(ft: number) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const newFt = Math.max(configLimits.minFt, Math.min(BUILDER_MAX_FT, Math.round(ft)));
    const newHeight = feetToPx(newFt);
    // Resize both bitmap and CSS so the zoom factor alone governs display
    // scale. Fabric's zoom, not the React mirror — see checkFit.
    const z = canvas.getZoom() || zoom || 1;
    canvas.setDimensions({
      width: sheetWidthPx * z,
      height: newHeight * z,
    });
    drawGrid(canvas, newHeight);
    canvas.renderAll();
    setSheetLengthFt(newFt);
    checkFit(newFt, { manual: true });
  }

  // ─── Auto Layout ────────────────────────────────────────────────────────

  async function autoLayout() {
    const canvas = fabricRef.current;
    if (!canvas || designs.length === 0 || aiBusyId) return;

    // Orientation pass: would turning portrait designs landscape shorten
    // the sheet? Pack both ways; if landscape wins, bake a 90° turn into
    // those designs' bitmaps (house style — no live fabric rotation, so
    // exports and the server compose contract stay rotation: 0).
    const usable = sheetWidthPx - 2 * EDGE_PADDING_PX;
    const baseDims: Record<string, ReturnType<typeof packDims>> = {};
    for (const d of designs) baseDims[d.id] = packDims(d);
    const wantsSwap = (d: DesignItem) => {
      const dm = baseDims[d.id]!;
      return dm.h > dm.w && dm.h <= usable;
    };
    const packWith = (swapIds: Set<string>) => packDesigns(designs.map((d) => {
      const dm = baseDims[d.id]!;
      const swap = swapIds.has(d.id);
      return { id: d.id, width: swap ? dm.h : dm.w, height: swap ? dm.w : dm.h, quantity: d.quantity };
    }), sheetWidthPx, spacingPx);
    const swapCandidates = new Set(designs.filter(wantsSwap).map((d) => d.id));
    let rotated = new Set<string>();
    if (swapCandidates.size > 0) {
      const asIs = packWith(new Set());
      const landscape = packWith(swapCandidates);
      if (landscape.totalHeight < asIs.totalHeight - 1) rotated = swapCandidates;
    }
    if (rotated.size > 0) {
      setAiBusyId('auto-layout');
      try {
        for (const id of rotated) {
          const d = designs.find((x) => x.id === id)!;
          // eslint-disable-next-line no-await-in-loop
          const turned = await rotateImage90(d.imageUrl);
          // eslint-disable-next-line no-await-in-loop
          await applyProcessedImage(id, turned, true);
        }
      } catch (err) {
        console.error('[auto-layout] rotate pass failed, packing as-is:', err);
        rotated = new Set();
      } finally {
        setAiBusyId(null);
      }
    }

    // Final dims: rotateImage90 is a clockwise quarter-turn, so trimmed
    // size swaps and the trim offsets rotate with it. Computing locally
    // avoids racing the async state updates above.
    const dimsById: Record<string, ReturnType<typeof packDims>> = {};
    const items: PackItem[] = designs.map(d => {
      if (rotated.has(d.id)) {
        const t = d.trim;
        const rt = t ? { x: 1 - (t.y + t.h), y: t.x, w: t.h, h: t.w } : undefined;
        const rotD: DesignItem = {
          ...d,
          naturalWidth: d.naturalHeight,
          naturalHeight: d.naturalWidth,
          printWidthInches: d.printHeightInches,
          printHeightInches: d.printWidthInches,
          trim: rt,
        };
        dimsById[d.id] = packDims(rotD);
      } else {
        dimsById[d.id] = packDims(d);
      }
      return {
        id: d.id,
        width: dimsById[d.id]!.w,
        height: dimsById[d.id]!.h,
        quantity: d.quantity,
      };
    });

    const result = packDesigns(items, sheetWidthPx, spacingPx);

    // Reposition all objects. Canvas grows visually via checkFit(); the
    // user's declared sheet length (sheetLengthFt) is NOT changed — if the
    // packed layout overflows that length, the banner tells them to bump it.
    // Placements are for the visible art; the file rect hangs out by the
    // trim offset (transparent pixels overlapping is fine for DTF).
    for (const placement of result.placements) {
      const objs = canvas.getObjects().filter(o => (o as any).data?.designId === placement.id);
      const obj = objs[placement.instanceIndex] || objs[0];
      if (obj) {
        const dm = dimsById[placement.id]!;
        obj.set({ left: placement.x - dm.offX, top: placement.y - dm.offY });
        obj.setCoords();
      }
    }

    canvas.renderAll();
    checkFit();
    recalculateSheet();
  }

  // ─── Sheet Calculations ─────────────────────────────────────────────────

  function recalculateSheet() {
    const canvas = fabricRef.current;
    if (!canvas) return;

    const objects = canvas.getObjects().filter(o => !(o as any).data?.isGrid);
    let maxY = 0;
    let count = 0;
    for (const obj of objects) {
      const d = designs.find((x) => x.id === (obj as any).data?.designId);
      const t = d?.trim;
      const fullH = obj.getScaledHeight?.() || 0;
      // Visible bottom, not the file rect's bottom — transparent tails
      // shouldn't buy more sheet.
      const bottom = (obj.top || 0) + (t ? fullH * (t.y + t.h) : fullH);
      if (bottom > maxY) maxY = bottom;
      count++;
    }

    const ft = Math.max(configLimits.minFt, Math.ceil(pxToFeet(maxY + spacingPx)));
    setSheetLengthFt(prev => Math.max(prev, ft));
    setDesignCount(count);
  }

  // Mirrors constants.ts's calculateSheetCost() but reads the live rate
  // (effectiveRates) instead of the stale PRICING constant, so the ticker,
  // Cost tab, and the total_cost value persisted to gang_sheets all agree
  // with what /dtf actually charges.
  const totalCost = Math.max(MIN_SHEET_LENGTH_FT, Math.ceil(sheetLengthFt)) * effectiveRates[pricingTier];
  const costPerDesign = designCount > 0 ? totalCost / designCount : 0;

  // ─── Zoom Controls ──────────────────────────────────────────────────────

  function handleZoom(delta: number) {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const newZoom = Math.max(0.05, Math.min(1, zoom + delta));
    // Figure out the sheet's native height from the current canvas bitmap.
    // canvas.getHeight() returns the bitmap height which we want to keep
    // proportional to newZoom.
    const currentBitmapHeight = canvas.getHeight();
    const currentZoom = canvas.getZoom() || zoom || 1;
    const sheetPxHeight = currentBitmapHeight / currentZoom;
    canvas.setZoom(newZoom);
    canvas.setDimensions({
      width: sheetWidthPx * newZoom,
      height: sheetPxHeight * newZoom,
    });
    setZoom(newZoom);
  }

  function fitToWidth() {
    const container = containerRef.current;
    if (!container) return;
    const scale = (container.clientWidth - 40) / sheetWidthPx;
    handleZoom(scale - zoom);
  }

  /* ── Reflow on width change ──────────────────────────────────────────
     initCanvas() runs once and bails if a canvas already exists, so
     switching rolls has to resize the live one. Three things must happen
     together or the sheet lies about itself: the bitmap takes the new
     width, the foot grid and safe zone are redrawn at it, and anything
     now hanging off the right edge (34" -> 22") is pulled back inside
     rather than silently composed off-sheet. Zoom is refit so the whole
     width stays visible instead of the wider roll running off-screen.

     Keyed on canvasReady too: the width can resolve from /config before
     the canvas mounts, and this would otherwise no-op on a null ref. */
  useEffect(() => {
    const canvas = fabricRef.current;
    if (!canvas) return;
    const container = containerRef.current;
    const nextZoom = container ? (container.clientWidth - 40) / sheetWidthPx : zoom;
    const sheetPxHeight = canvas.getHeight() / (canvas.getZoom() || 1);

    let movedAny = false;
    for (const obj of canvas.getObjects()) {
      if ((obj as any).data?.isGrid) continue;
      const w = obj.getScaledWidth?.() || 0;
      const maxLeft = sheetWidthPx - EDGE_PADDING_PX - w;
      if ((obj.left || 0) > maxLeft) {
        obj.set({ left: Math.max(EDGE_PADDING_PX, maxLeft) });
        obj.setCoords();
        movedAny = true;
      }
    }

    canvas.setZoom(nextZoom);
    canvas.setDimensions({ width: sheetWidthPx * nextZoom, height: sheetPxHeight * nextZoom });
    drawGrid(canvas, sheetPxHeight);
    canvas.renderAll();
    setZoom(nextZoom);
    // Re-run the fit check so an graphic too wide for the narrower roll
    // surfaces its error immediately, not at checkout.
    checkFit();
    if (movedAny) {
      setFitError(`Switched to the ${sheetWidthIn}" roll — some graphics were moved back inside the sheet. Check the layout.`);
    }
    // checkFit/drawGrid are stable within a render and intentionally not
    // deps: including them would re-run this on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetWidthIn, canvasReady]);

  // ─── Export ─────────────────────────────────────────────────────────────

  // Full-res render step used by the admin "Export PNG" download
  // (handleExport). The customer checkout handoff (handleCheckoutSheet) no
  // longer calls this — it POSTs placement JSON to
  // /api/gangsheet-store/compose instead, which renders server-side with
  // sharp (see that route's PLACEMENT CONTRACT comment). This function, its
  // 250M px² budget, and the TOO_LARGE machinery below remain exactly as
  // they were for the admin export path, which still runs client-side.
  // Wrapped in try/finally so a mid-render failure (e.g. a huge sheet
  // exhausting canvas memory on a weak device) still restores the on-screen
  // zoom/grid instead of leaving the builder stuck at full-res with the
  // grid hidden.
  async function generateFullResExport(crop?: { top: number; height: number }): Promise<{ dataUrl: string; heightPx: number }> {
    const canvas = fabricRef.current;
    if (!canvas) throw new Error('Canvas not ready');

    // Hide grid
    canvas.getObjects().forEach(obj => {
      if ((obj as any).data?.isGrid) obj.set('visible', false);
    });

    // Calculate used height
    const objects = canvas.getObjects().filter(o => !(o as any).data?.isGrid);
    let maxY = 0;
    for (const obj of objects) {
      const bottom = (obj.top || 0) + (obj.getScaledHeight?.() || 0);
      if (bottom > maxY) maxY = bottom;
    }
    const exportHeight = crop ? crop.height : Math.max(PX_PER_FOOT, maxY + spacingPx);

    // Conservative canvas-area budget (I3): a canvas bigger than this risks
    // exhausting memory or silently producing a corrupt/blank PNG on weaker
    // devices/browsers. Fail fast with a message the callers below map to
    // friendly copy, instead of letting toDataURL() hang or crash the tab.
    // Segmented exports (crop) are budgeted per segment, which is what lets
    // long sheets export at all.
    if (sheetWidthPx * exportHeight > 250_000_000) {
      throw new Error('TOO_LARGE');
    }

    const savedZoom = canvas.getZoom();
    // C1: canvas.backgroundColor is opaque white (set at canvas init, ~:151)
    // so admin's on-screen editing view always has a visible page — but
    // Fabric renders that background color into toDataURL() like any other
    // pixel. DTF printing needs a transparent PNG (only the artwork prints;
    // a white rectangle behind it prints too, ruining sheets meant for dark
    // garments). Clear it for this render only; restored in the finally
    // below alongside zoom/grid so admin's on-screen view is unaffected.
    const savedBackgroundColor = canvas.backgroundColor;
    try {
      // Render at full resolution
      canvas.setZoom(1);
      canvas.setDimensions({ width: sheetWidthPx, height: exportHeight }, { cssOnly: false });
      canvas.backgroundColor = '';

      const dataUrl = canvas.toDataURL({
        format: 'png',
        multiplier: 1,
        left: 0,
        top: crop?.top ?? 0,
        width: sheetWidthPx,
        height: exportHeight,
      });
      // I3: a truncated/empty data URL means the render silently failed
      // (canvas too large for this device) rather than throwing — treat it
      // the same as the explicit size-budget check above.
      if (!dataUrl.startsWith('data:image/png;base64,') || dataUrl.length < 1000) {
        throw new Error('TOO_LARGE');
      }
      return { dataUrl, heightPx: exportHeight };
    } finally {
      // Restore zoom + grid + background regardless of success or failure
      canvas.backgroundColor = savedBackgroundColor;
      canvas.setZoom(savedZoom);
      canvas.setDimensions({
        width: sheetWidthPx * savedZoom,
        height: exportHeight * savedZoom,
      });
      canvas.getObjects().forEach(obj => {
        if ((obj as any).data?.isGrid) obj.set('visible', true);
      });
      canvas.renderAll();
    }
  }

  // Download helper shared by the single and segmented export paths.
  async function downloadDataUrl(dataUrl: string, filename: string) {
    // Chrome caps data: URLs in <a href> at ~2MB — a full-res 300dpi sheet
    // PNG blows past that and the "downloaded" file arrives corrupt/blank.
    // Convert to a Blob and download via an object URL, which has no cap.
    const blob = await (await fetch(dataUrl)).blob();
    const objUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
  }

  async function handleExport() {
    setExporting(true);
    try {
      const base = `gangsheet-${sheetName.replace(/\s+/g, '-')}`;
      const canvas = fabricRef.current;
      if (!canvas) throw new Error('Canvas not ready');
      const objects = canvas.getObjects().filter(o => !(o as any).data?.isGrid);
      let maxY = 0;
      const spans: Array<{ top: number; bottom: number }> = [];
      for (const obj of objects) {
        const top = obj.top || 0;
        const bottom = top + (obj.getScaledHeight?.() || 0);
        spans.push({ top, bottom });
        if (bottom > maxY) maxY = bottom;
      }
      const totalHeight = Math.max(PX_PER_FOOT, maxY + spacingPx);
      const SEGMENT_PX = 5 * PX_PER_FOOT;

      // The PNG is sized to the placed CONTENT, but the Length field (and
      // the price) follow whatever was typed — letting them drift silently
      // meant "1 ft / $11.99" in the toolbar while a 4 ft file downloaded.
      // Sync the declared length to the content at export time and say so,
      // so the file, the length, and the price always agree.
      const contentFt = Math.max(MIN_SHEET_LENGTH_FT, Math.ceil(totalHeight / PX_PER_FOOT));
      if (Math.ceil(sheetLengthFt) !== contentFt) {
        setSheetLengthFt(contentFt);
        alert(`Heads up: your placed designs span ${contentFt} ft (sheet length was set to ${Math.ceil(sheetLengthFt)} ft). Length and price have been updated to ${contentFt} ft to match the exported file.`);
      }

      // Filenames read in print units: 22x60inches, not 6600x18000px.
      const inches = (px: number) => Math.round(px / 300);
      if (totalHeight <= SEGMENT_PX) {
        const { dataUrl, heightPx } = await generateFullResExport();
        await downloadDataUrl(dataUrl, `${base}-part1of1-${inches(sheetWidthPx)}x${inches(heightPx)}inches-300dpi.png`);
        return;
      }

      // Sheets over 5 ft export as ≤5 ft segments (press/handling limit).
      // Each cut is nudged UP to the nearest clear horizontal band so no
      // design is ever sliced; a hard cut only happens if a single design
      // is itself taller than 5 ft.
      const segments: Array<{ top: number; height: number }> = [];
      let start = 0;
      while (start < totalHeight - 1) {
        let cut = Math.min(start + SEGMENT_PX, totalHeight);
        if (cut < totalHeight) {
          let guard = 0;
          while (guard++ < 500) {
            const crossing = spans.filter((s) => s.top < cut && s.bottom > cut);
            if (crossing.length === 0) break;
            cut = Math.min(...crossing.map((s) => s.top)) - 2;
          }
          if (cut <= start) cut = Math.min(start + SEGMENT_PX, totalHeight); // oversized design: hard cut
        }
        segments.push({ top: start, height: cut - start });
        start = cut;
      }

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        const { dataUrl } = await generateFullResExport(seg);
        await downloadDataUrl(
          dataUrl,
          `${base}-part${i + 1}of${segments.length}-${inches(sheetWidthPx)}x${inches(seg.height)}inches-300dpi.png`
        );
        // Small pause so the browser registers each download separately.
        await new Promise((r) => setTimeout(r, 400));
      }
      alert(`Sheet is ${(totalHeight / PX_PER_FOOT).toFixed(1)} ft — exported as ${segments.length} segments of up to 5 ft each. Your browser may ask permission for multiple downloads.`);
    } catch (err: any) {
      console.error('Export failed:', err);
      alert(err?.message === 'TOO_LARGE'
        ? 'This sheet is too large to export in your browser — reduce the size/quantity of graphics, or split it into two sheets.'
        : err?.name === 'SecurityError'
          ? 'One of the graphics on this sheet was loaded without CORS and is blocking export. Remove and re-add it (or re-upload the file) and try again.'
          : 'Export failed. Try again.');
    } finally {
      setExporting(false);
    }
  }

  // ─── Send to vendor (admin mode) ───────────────────────────────────────
  // Outsource the sheet to a DTF print vendor: compose server-side through
  // the same /compose pipeline checkout uses (avoids browser canvas limits),
  // then /admin/vendor-send presigns the file and emails the vendor the full
  // spec sheet. Throws with a user-facing message — SendToVendorDialog
  // displays it.
  // Shared first half of every server-side send (vendor, email, text):
  // guard, save, build placements from the live canvas, and have the server
  // compose the full-res 300 DPI PNG. Returns the composed file's key.
  async function composeSheetFile(): Promise<{ file_key: string; width_px: number; height_px: number; sheet_id: number | null }> {
    if (designs.length === 0) throw new Error('Add at least one design first');
    const canvas = fabricRef.current;
    if (!canvas) throw new Error('Canvas not ready — try again');
    // Same guard as checkout: a design still on a data: URL was never
    // persisted anywhere the server can fetch it from.
    const unfinished = designs.find((d) => d.imageUrl.startsWith('data:'));
    if (unfinished) throw new Error(`"${unfinished.name}" didn't finish uploading — delete it and re-add it, then try again.`);
    // Best-effort save so the layout survives if compose/send fails partway.
    // A brand-new sheet gets its row created here — the returned id matters
    // because this render's dbId state is stale until the next render.
    let savedId: number | null = dbId;
    try {
      savedId = (await persistSheet('exported', { stampUrl: false })) ?? dbId;
    } catch (err) {
      console.error('Sheet save before send failed (non-fatal):', err);
    }
    const designById = new Map(designs.map((d) => [d.id, d]));
    const placements = canvas.getObjects()
      .filter((obj) => !(obj as any).data?.isGrid)
      .map((obj) => {
        const designId = (obj as any).data?.designId as string | undefined;
        const design = designId ? designById.get(designId) : undefined;
        if (!design) return null;
        return {
          image_url: design.imageUrl,
          left: Math.round(obj.left || 0),
          top: Math.round(obj.top || 0),
          width: Math.round(obj.getScaledWidth?.() || 0),
          height: Math.round(obj.getScaledHeight?.() || 0),
          rotation: 0, // see PLACEMENT CONTRACT comment below
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);
    if (placements.length === 0) throw new Error('Add at least one design first');

    const composeRes = await fetch('/api/gangsheet-store/compose', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ placements, width_in: sheetWidthIn }),
    });
    const composeData = await composeRes.json().catch(() => ({}));
    if (!composeRes.ok) throw new Error(composeData.error || 'Could not compose the sheet — try again');
    return { ...composeData, sheet_id: savedId };
  }

  // File > Email Sheet… / Text Sheet… — compose the full-res file server-side,
  // then have the server presign a 7-day link and deliver it.
  async function handleShareSend() {
    if (!shareKind || !shareTo.trim()) return;
    setShareBusy(true);
    setShareMsg(null);
    try {
      const composeData = await composeSheetFile();
      const id = composeData.sheet_id;
      if (!id) throw new Error('Could not save the sheet — try again');
      const res = await fetch(`${apiBase}/${id}/send`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          file_key: composeData.file_key,
          [shareKind === 'email' ? 'email' : 'phone']: shareTo.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Send failed — try again');
      setShareMsg('ok');
      window.setTimeout(() => { setShareKind(null); setShareMsg(null); setShareTo(''); }, 1500);
    } catch (err: any) {
      setShareMsg(err?.message || 'Send failed — try again');
    } finally {
      setShareBusy(false);
    }
  }

  // File > Save a Copy — duplicate the saved row and open the copy.
  async function handleDuplicateSheet() {
    try {
      const id = (await persistSheet('draft', { stampUrl: false })) ?? dbId;
      if (!id) throw new Error('Save failed');
      const res = await fetch(`${apiBase}/${id}/duplicate`, { method: 'POST', headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Copy failed');
      navigate(`/admin/gangsheet/${data.id}`);
    } catch (err: any) {
      alert(err?.message || 'Copy failed');
    }
  }

  async function handleVendorSend({ vendor_name, vendor_email, note }: VendorSendPayload) {
    const composeData = await composeSheetFile();

    const sendRes = await fetch('/api/gangsheet-store/admin/vendor-send', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        file_key: composeData.file_key,
        sheet_id: dbId,
        sheet_name: sheetName,
        vendor_name,
        vendor_email,
        note,
        designs: designs.map((d) => ({ name: d.name, quantity: d.quantity, printWidthInches: d.printWidthInches })),
        quote_id: fromQuoteId.current || undefined,
      }),
    });
    const sendData = await sendRes.json().catch(() => ({}));
    if (!sendRes.ok) throw new Error(sendData.error || 'Vendor email failed — try again');
  }

  // ─── Checkout handoff (customer mode only) ─────────────────────────────
  // SERVER-SIDE COMPOSITION (iOS Safari fix): this used to run the same
  // full-res canvas export as the Export PNG download (generateFullResExport,
  // via canvas.toDataURL() at 6,600px x up to 39,600px = 250M+ px²), then
  // uploaded the resulting PNG. iOS Safari's canvas backing-store limit sits
  // well below that ceiling, so the export silently produced a blank/
  // truncated image on every iPhone — every iPhone checkout failed. Now the
  // phone sends WHERE each design goes (placement JSON), not pixels; the
  // server renders the sheet with sharp and returns a file_key exactly like
  // /upload did. Flow: build placements from the live canvas -> POST
  // /api/gangsheet-store/compose -> write the DtfStorePage upload stash
  // (same key/shape it reads on mount) -> navigate to /dtf so the customer
  // picks turnaround + checks out there.
  //
  // PLACEMENT CONTRACT — must match the server route's contract exactly
  // (documented in full on server/routes/gangsheetStore.js's POST /compose):
  //   Each placement's left/top/width/height is the design's FINAL on-sheet
  //   bounding box (post-rotation), rotation is 0/90/180/270 (default 0).
  //   This builder never applies a live fabric.js rotation transform — turns
  //   go through rotateImage90()/applyProcessedImage() above, which bake the
  //   turn into the image bitmap itself and re-upload it before the object
  //   ever lands on the canvas (no `.angle` use anywhere in this file) — so
  //   every placement built here always has rotation: 0.
  async function handleCheckoutSheet() {
    if (mode !== 'customer' || checkingOut) return;
    // I5: nothing to compose/checkout with an empty sheet.
    if (designs.length === 0) {
      setCheckoutError('Add at least one design first');
      return;
    }
    // White-background designs the customer hasn't fixed or explicitly
    // kept: one last confirm before money changes hands. The flag also
    // rides server-side onto the order for the admin queue.
    const whiteBgNames = designs.filter((d) => d.whiteBg).map((d) => d.name);
    if (whiteBgNames.length > 0) {
      const ok = window.confirm(
        `Heads up: ${whiteBgNames.join(', ')} ${whiteBgNames.length === 1 ? 'has' : 'have'} a solid white background. ` +
        'DTF prints white areas as white ink on your garment. ' +
        'Click Cancel to go back and use "Remove background", or OK to print it exactly as shown.'
      );
      if (!ok) return;
    }
    // I2: catch an over-length sheet BEFORE burning a round-trip on a compose
    // request that would just get rejected — checkFit() already keeps
    // sheetLengthFt in sync with what's actually placed, so this reuses that
    // same figure against the live store ceiling.
    if (Math.ceil(sheetLengthFt) > BUILDER_MAX_FT) {
      setCheckoutError(
        `Designs need ${Math.ceil(sheetLengthFt)} ft but the max sheet length is ${BUILDER_MAX_FT} ft. Split into two sheets, or reduce size/quantity.`
      );
      return;
    }
    const canvas = fabricRef.current;
    if (!canvas) {
      setCheckoutError('Canvas not ready — try again');
      return;
    }
    // Repair out-of-bounds saved/manual placements before composing.
    resolveOverlaps();
    if (!checkFit()) {
      setCheckoutError("Artwork does not fit the selected film. Choose a wider roll or split the order.");
      return;
    }
    // handleFileUpload's upload-to-Spaces call can fail (network blip, the
    // /api/quotes/upload-design endpoint erroring) and fall back to using
    // the local data: URL directly so the design still shows on the canvas.
    // That design was never actually persisted anywhere the server can
    // fetch it from — /compose's SSRF allowlist correctly rejects non-https
    // URLs (see server/routes/gangsheetStore.js's isAllowedDesignImageUrl),
    // so catch it here first with guidance the customer can act on, instead
    // of a round-trip just to get the server's generic 400 back.
    const unfinishedUpload = designs.find((d) => d.imageUrl.startsWith('data:'));
    if (unfinishedUpload) {
      setCheckoutError(`"${unfinishedUpload.name}" didn't finish uploading — delete it and re-add it, then check out again.`);
      return;
    }
    setCheckingOut(true);
    setCheckoutError(null);
    trackEvent('dtf-builder-checkout');
    try {
      // Best-effort: persist the sheet as 'exported' up front so the layout
      // isn't lost if the compose call below fails partway through.
      // stampUrl: false — this can be the FIRST save of a brand-new sheet
      // (dbId still null), and persistSheet's URL-stamp navigate() would
      // otherwise remount the whole builder (DtfBuilderPage keys
      // GangSheetBuilder by the :id param) mid-checkout. The row still gets
      // its id via setDbId either way — only the URL/history write is
      // skipped.
      try {
        await persistSheet('exported', { stampUrl: false });
      } catch (err) {
        console.error('Sheet save before checkout failed (non-fatal):', err);
      }

      const designById = new Map(designs.map((d) => [d.id, d]));
      const placements = canvas.getObjects()
        .filter((obj) => !(obj as any).data?.isGrid)
        .map((obj) => {
          const designId = (obj as any).data?.designId as string | undefined;
          const design = designId ? designById.get(designId) : undefined;
          // An object with no matching design (shouldn't happen, but the
          // designId/data tagging is best-effort client state) is skipped
          // rather than failing the whole checkout — see the null filter
          // below.
          if (!design) return null;
          return {
            image_url: design.imageUrl,
            left: Math.round(obj.left || 0),
            top: Math.round(obj.top || 0),
            width: Math.round(obj.getScaledWidth?.() || 0),
            height: Math.round(obj.getScaledHeight?.() || 0),
            rotation: 0, // see PLACEMENT CONTRACT comment above
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (placements.length === 0) {
        throw new Error('Add at least one design first');
      }

      const composeRes = await fetch('/api/gangsheet-store/compose', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ placements, width_in: sheetWidthIn }),
      });
      const composeData = await composeRes.json().catch(() => ({}));
      if (!composeRes.ok) throw new Error(composeData.error || 'Could not compose your sheet — try again');

      // Screen-resolution snapshot of the sheet so /dtf can SHOW the
      // customer what they're buying. Captured at the on-screen canvas
      // size (a few hundred px wide) — trivially within iOS canvas
      // limits, unlike the full-res export. Best-effort: a preview
      // failure must never block checkout.
      let preview: string | null = null;
      try {
        canvas.discardActiveObject();
        canvas.getObjects().forEach((o) => { if ((o as any).data?.isGrid) o.set('visible', false); });
        canvas.renderAll();
        const cap = 480 / Math.max(1, canvas.getWidth());
        preview = canvas.toDataURL({ format: 'jpeg', quality: 0.85, multiplier: Math.min(1, cap) });
        if (preview.length > 1_500_000) preview = null; // sessionStorage quota safety
      } catch { preview = null; }
      finally {
        canvas.getObjects().forEach((o) => { if ((o as any).data?.isGrid) o.set('visible', true); });
        canvas.renderAll();
      }

      const stash = {
        file_key: composeData.file_key,
        width_px: composeData.width_px,
        height_px: composeData.height_px,
        // The roll this sheet was built on. /dtf prices and labels from
        // it; without it a 34" sheet showed the 22" rate there.
        width_in: sheetWidthIn,
        fileName: `${sheetName || 'Untitled Sheet'}.png`,
        at: Date.now(),
        ...(preview ? { preview } : {}),
      };
      // M2: if the stash write fails (private-mode sessionStorage etc.), the
      // handoff has nothing to hand off — surface it and stop here instead
      // of navigating to /dtf with no restorable upload. A quota failure
      // WITH the preview gets one retry without it first.
      try {
        sessionStorage.setItem(DTF_UPLOAD_STASH_KEY, JSON.stringify(stash));
      } catch {
        try {
          const { preview: _p, ...slim } = stash as typeof stash & { preview?: string };
          sessionStorage.setItem(DTF_UPLOAD_STASH_KEY, JSON.stringify(slim));
        } catch {
          throw new Error('Could not prepare checkout handoff — try again, or use the Upload lane on the DTF page with an exported PNG.');
        }
      }

      navigate('/dtf?from=builder');
    } catch (err: any) {
      setCheckoutError(err?.message || 'Checkout failed. Try again.');
    } finally {
      setCheckingOut(false);
    }
  }

  // ─── Save / Load ───────────────────────────────────────────────────────

  // Shared create-or-update, used by both the Save button (status 'draft')
  // and the checkout handoff (status 'exported'). Throws with the server's
  // error message on failure (e.g. the customer 20-sheet cap) instead of
  // swallowing it, so callers can surface something more useful than
  // "Save failed".
  async function persistSheet(status: 'draft' | 'exported', { stampUrl = true }: { stampUrl?: boolean } = {}): Promise<number | null> {
    // Persist a SLIM design list. The in-memory DesignItem carries `history`
    // (undo snapshots) and can carry a base64 data-URL imageUrl when the
    // add-time upload fell back — serializing those made the save payload
    // tens of MB, which on a phone connection looks like Save hanging
    // forever (and can 413 the server's 10 MB JSON limit).
    const persistable = [] as Array<Omit<DesignItem, 'history'>>;
    for (const d of designs) {
      const { history: _history, ...slim } = d;
      if (slim.imageUrl.startsWith('data:')) {
        // One retry to get it hosted; if that fails, refuse fast with
        // guidance instead of shipping megabytes.
        const hosted = await uploadDataUrlToSpaces(slim.imageUrl, slim.name);
        if (hosted.startsWith('data:')) {
          throw new Error(`"${d.name}" hasn't finished uploading — check your connection, then delete and re-add it.`);
        }
        slim.imageUrl = hosted;
        setDesigns(prev => prev.map(p => (p.id === d.id ? { ...p, imageUrl: hosted } : p)));
      }
      persistable.push(slim);
    }
    // Small JPEG thumbnail of the sheet for the saved-sheets lists. Grid
    // objects are excludeFromExport, so this is just the artwork on white.
    // Best-effort: a preview failure must never block the save.
    let previewUrl: string | null = null;
    try {
      const canvas = fabricRef.current;
      if (canvas && designs.length > 0) {
        const mult = 440 / (sheetWidthPx * (canvas.getZoom() || 1));
        const jpeg = canvas.toDataURL({ format: 'jpeg', quality: 0.72, multiplier: mult });
        const hosted = await uploadDataUrlToSpaces(jpeg, `${sheetName || 'sheet'}-preview.jpg`);
        if (!hosted.startsWith('data:')) previewUrl = hosted;
      }
    } catch { /* thumbnail only */ }

    const body = {
      name: sheetName,
      sheet_length_ft: sheetLengthFt,
      width_in: sheetWidthIn,
      pricing_tier: pricingTier,
      total_cost: totalCost,
      designs: persistable,
      status,
      preview_url: previewUrl,
    };

    // A slim payload should be quick; if the network is genuinely dead,
    // fail with a message instead of spinning forever.
    const saveTimeout = () => ({ signal: AbortSignal.timeout(30_000) });
    if (dbId) {
      const res = await fetch(`${apiBase}/${dbId}`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(body), ...saveTimeout() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Save failed');
      if (mode === 'customer') refreshMySheets();
      return dbId;
    } else {
      const res = await fetch(apiBase, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ name: sheetName }), ...saveTimeout() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Save failed');
      setDbId(data.id);
      const res2 = await fetch(`${apiBase}/${data.id}`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(body), ...saveTimeout() });
      const data2 = await res2.json().catch(() => ({}));
      if (!res2.ok) throw new Error(data2.error || 'Save failed');
      // I1: stamp the new row's id into the URL so a page refresh (or a
      // return visit) resolves sheetId -> dbId the same way any other saved
      // sheet does, instead of falling back to dbId === null and minting a
      // second row for what's really the same sheet. Customer-mode only —
      // the admin /admin/gangsheet route predates this fix and isn't in
      // scope for this pass. stampUrl: false (checkout's best-effort save)
      // skips this — see the call site's comment for why.
      if (mode === 'customer' && stampUrl) {
        navigate(`/dtf/builder/${data.id}`, { replace: true });
      }
      if (mode === 'customer') refreshMySheets();
      return data.id ?? null;
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      await persistSheet('draft');
      // Visible confirmation — a silent success on the icon-only mobile
      // button reads as "nothing happened".
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (err: any) {
      const msg = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? 'Save timed out — check your connection and try again.'
        : err?.message || 'Save failed';
      alert(msg);
    }
    finally { setSaving(false); }
  }

  async function loadSheet() {
    if (!sheetId) return;
    setLoading(true);
    try {
      const res = await fetch(`${apiBase}/${sheetId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error('Not found');
      const data = await res.json();
      setSheetName(data.name);
      setPricingTier(data.pricing_tier || 'standard');
      // Restore the roll BEFORE the designs go on: addDesignToCanvas
      // clamps each graphic to the sheet width, so loading a 34" layout
      // onto a still-22" canvas would squeeze it as it rebuilt.
      // normalizeSheetWidth covers rows saved before widths existed
      // (null -> 22) and any value we no longer sell.
      setSheetWidthIn(normalizeSheetWidth(data.width_in));
      if (data.designs && Array.isArray(data.designs)) {
        // Rebuild the design list THROUGH addDesignToCanvas (it appends its
        // own fresh entries) — pre-seeding state with the saved rows here
        // produced duplicate list entries whose stale ids matched nothing
        // on the canvas.
        for (const d of data.designs) {
          await addDesignToCanvas(d.imageUrl, d.name, d.printWidthInches, d.quantity);
        }
      }
    } catch { alert('Failed to load sheet'); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    // Wait for the fabric canvas to actually exist — gating on
    // fabricRef.current inside a [sheetId]-only effect silently skipped
    // the load whenever the effect ran before canvas init (every deep-
    // linked open), leaving the old full-screen spinner up forever.
    if (sheetId && canvasReady) loadSheet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetId, canvasReady]);

  // ─── My Sheets (customer mode) ──────────────────────────────────────────

  async function refreshMySheets() {
    if (mode !== 'customer') return;
    setMySheetsLoading(true);
    try {
      const res = await fetch('/api/gangsheet-store/sheets', { headers: { Authorization: `Bearer ${getToken()}` } });
      if (res.ok) setMySheets(await res.json());
    } catch {
      // Best-effort — the panel just keeps showing whatever it last had.
    } finally {
      setMySheetsLoading(false);
    }
  }

  useEffect(() => {
    refreshMySheets();
  }, []);

  async function handleDeleteSheet(id: number) {
    if (!confirm("Delete this sheet? This can't be undone.")) return;
    try {
      const res = await fetch(`/api/gangsheet-store/sheets/${id}`, { method: 'DELETE', headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { alert(data.error || 'Delete failed'); return; }
      setMySheets((prev) => prev.filter((s) => s.id !== id));
      // Deleting the sheet currently open in the builder — send the user
      // back to a blank builder rather than leaving them editing a row that
      // no longer exists (the next Save would 404 against a stale dbId).
      if (dbId === id) navigate('/dtf/builder');
    } catch {
      alert('Delete failed');
    }
  }

  // ─── File Upload ────────────────────────────────────────────────────────

  // Trim fully-transparent padding from an upload so the placed element's
  // bounding box matches the visible art instead of the source file's
  // canvas (Kevin 2026-09-10: "crop the image to the actual size of image,
  // not a square that always has to be cropped"). Only ALPHA is trimmed —
  // an opaque white background may be intentional for DTF, so fully-opaque
  // images pass through untouched.
  async function trimTransparentPadding(dataUrl: string): Promise<string> {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('decode failed'));
        i.src = dataUrl;
      });
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h || w * h > 64_000_000) return dataUrl; // too large to scan in-browser
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return dataUrl;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, w, h).data;
      const THRESH = 8; // alpha at/below this counts as empty padding
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if ((data[(y * w + x) * 4 + 3] ?? 0) > THRESH) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return dataUrl; // fully transparent — don't touch
      if (minX === 0 && minY === 0 && maxX === w - 1 && maxY === h - 1) return dataUrl;
      const PAD = 2; // tiny margin so anti-aliased edges aren't shaved
      const sx = Math.max(0, minX - PAD), sy = Math.max(0, minY - PAD);
      const tw = Math.min(w, maxX + 1 + PAD) - sx, th = Math.min(h, maxY + 1 + PAD) - sy;
      if (tw <= 0 || th <= 0) return dataUrl;
      const out = document.createElement('canvas');
      out.width = tw; out.height = th;
      out.getContext('2d')!.drawImage(c, sx, sy, tw, th, 0, 0, tw, th);
      return out.toDataURL('image/png');
    } catch {
      return dataUrl; // trimming is best-effort — never block an upload
    }
  }

  async function handleFileUpload(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      // Read the authored DPI from the ORIGINAL bytes. trimTransparentPadding
      // below re-encodes through a <canvas>, which strips the PNG pHYs chunk /
      // JPEG JFIF density — so after that point the resolution is gone.
      const sourceDpi = await readImageDpiFromFile(file);
      const reader = new FileReader();
      reader.onload = async () => {
        const trimmed = await trimTransparentPadding(reader.result as string);
        // Re-stamp the authored DPI the canvas just dropped, so the copy that
        // lands in the Design Lab library still knows its own print size when
        // someone re-imports it months from now. Trimming removes empty pixels,
        // which changes the physical size but not the resolution.
        const dataUrl = sourceDpi ? stampPngDpi(trimmed, sourceDpi) : trimmed;
        // Upload to DO Spaces
        try {
          const uploadRes = await fetch('/api/quotes/upload-design', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
              imageBase64: dataUrl,
              filename: file.name,
              customerEmail: 'admin-gangsheet',
            }),
          });
          if (uploadRes.ok) {
            const { url } = await uploadRes.json();
            await addDesignToCanvas(url, file.name.replace(/\.[^.]+$/, ''), undefined, undefined, sourceDpi);
          } else {
            // Use data URL directly as fallback
            await addDesignToCanvas(dataUrl, file.name.replace(/\.[^.]+$/, ''), undefined, undefined, sourceDpi);
          }
        } catch {
          await addDesignToCanvas(dataUrl, file.name.replace(/\.[^.]+$/, ''), undefined, undefined, sourceDpi);
        }
      };
      reader.readAsDataURL(file);
    }
  }

  // ─── Library Fetch ──────────────────────────────────────────────────────

  useEffect(() => {
    // Both endpoints below are admin-only server-side (403 for a customer
    // token) — the Design Lab library and the reprint-from-quotes list are
    // internal admin tooling, not something a customer account can see.
    if (mode === 'customer') return;

    fetch('/api/admin/designs-library', { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => r.ok ? r.json() : [])
      .then(setLibraryDesigns)
      .catch(() => {});

    fetch('/api/quotes', { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => r.ok ? r.json() : [])
      .then((quotes: { id: number; customer_name: string; design_url: string | null; extra_design_urls?: string[] | null; source_upload_urls?: string[] | null; items?: { design_url?: string | null }[] | null; product_name: string; status: string; accepted_at?: string | null }[]) => {
        // Keep every quote with artwork available (re-prints, reorders),
        // but tag deposit-paid ones (accepted/completed = deposit taken)
        // so the panel can default to production-ready work. EVERY file
        // attached to a quote gets its own entry — primary design, extra
        // designs, raw source uploads, and per-line-item art on
        // multi-item quotes — deduped by URL.
        const entries: { id: string; customer_name: string; design_url: string; product_name: string; paid: boolean; fileNo: number; fileCount: number }[] = [];
        for (const q of quotes) {
          const files = [...new Set([
            q.design_url,
            ...(Array.isArray(q.extra_design_urls) ? q.extra_design_urls : []),
            ...(Array.isArray(q.source_upload_urls) ? q.source_upload_urls : []),
            ...(Array.isArray(q.items) ? q.items.map((it) => it?.design_url) : []),
          ].filter((u): u is string => typeof u === 'string' && u.length > 0))];
          const paid = Boolean(q.accepted_at) || q.status === 'accepted' || q.status === 'completed';
          files.forEach((url, i) => entries.push({
            id: `${q.id}:${i}`,
            customer_name: q.customer_name,
            design_url: url,
            product_name: q.product_name,
            paid,
            fileNo: i + 1,
            fileCount: files.length,
          }));
        }
        setQuoteDesigns((prev) => [...entries, ...prev.filter((e) => e.id.startsWith('arch-'))]);

        // ?fromQuote=<id> — opened from a quote's "Price on Gang Sheet"
        // action: drop every file attached to that quote straight onto the
        // canvas so the admin can lay out and price the DTF job without
        // hunting the library. One-shot per mount.
        const fromQuote = new URLSearchParams(window.location.search).get('fromQuote');
        if (fromQuote && !fromQuoteConsumed.current) {
          fromQuoteConsumed.current = true;
          const mine = entries.filter((e) => e.id.startsWith(`${fromQuote}:`));
          (async () => {
            for (const e of mine) {
              await addDesignToCanvas(e.design_url, `${e.customer_name} — file ${e.fileNo}/${e.fileCount}`);
            }
          })();
        }
      })
      .catch(() => {});

    // Art from outside live quotes: invoice graphics, customer asset
    // library, paid DTF orders, and archived quotes' files (which
    // /api/quotes hides). Archived entries merge into User Graphics.
    fetch('/api/gangsheet-store/admin/library-art', { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => r.ok ? r.json() : null)
      .then((d: {
        customer_assets: { id: number; name: string; image_url: string; customer_name: string | null }[];
        dtf_orders: { id: number; customer_name: string; length_ft: number; file_url: string; thumb_url: string }[];
        archived_quotes: { id: number; customer_name: string; design_url: string | null; extra_design_urls?: string[] | null; source_upload_urls?: string[] | null; item_design_urls?: string[] | null; product_name: string; status: string; accepted_at?: string | null }[];
      } | null) => {
        if (!d) return;
        setExtraArt({ customer_assets: d.customer_assets || [], dtf_orders: d.dtf_orders || [] });
        const archivedEntries: typeof quoteDesigns = [];
        for (const q of d.archived_quotes || []) {
          const files = [...new Set([
            q.design_url,
            ...(Array.isArray(q.extra_design_urls) ? q.extra_design_urls : []),
            ...(Array.isArray(q.source_upload_urls) ? q.source_upload_urls : []),
            ...(Array.isArray(q.item_design_urls) ? q.item_design_urls : []),
          ].filter((u): u is string => typeof u === 'string' && u.length > 0))];
          const paid = Boolean(q.accepted_at) || q.status === 'accepted' || q.status === 'completed';
          files.forEach((url, i) => archivedEntries.push({
            id: `arch-${q.id}:${i}`,
            customer_name: q.customer_name,
            design_url: url,
            product_name: `${q.product_name} (archived)`,
            paid,
            fileNo: i + 1,
            fileCount: files.length,
          }));
        }
        setQuoteDesigns((prev) => [...prev.filter((e) => !e.id.startsWith('arch-')), ...archivedEntries]);
      })
      .catch(() => {});
  }, [mode]);

  // ─── Render ─────────────────────────────────────────────────────────────

  return (
    <div className="h-screen [height:100dvh] flex flex-col bg-gray-100">
      {/* loadSheet overlay — must not unmount the tree (the canvas below
          has to exist for loadSheet to populate it). */}
      {loading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/70">
          <Loader2 className="w-8 h-8 animate-spin text-orange-500" />
        </div>
      )}
      {/* ── Toolbar ────────────────────────────────────────────────────── */}
      <header className="bg-white border-b border-gray-200 px-4 py-2 flex items-center gap-3 flex-shrink-0 z-10">
        <button onClick={() => navigate(mode === 'customer' ? '/dtf' : '/admin?section=gangsheet')} className="text-gray-500 hover:text-gray-700 flex items-center gap-1 text-sm">
          <ArrowLeft className="w-4 h-4" /> <span className="hidden md:inline">{mode === 'customer' ? 'Back to shop' : 'Gang Sheets'}</span>
        </button>
        <div className="hidden md:block w-px h-6 bg-gray-200" />

        {/* Illustrator-style File menu (admin) — open/save/copy/export/share */}
        {mode === 'admin' && (
          <div className="relative hidden md:block">
            <button
              onClick={() => setFileMenuOpen((o) => !o)}
              className={`text-sm font-medium px-2.5 py-1 rounded ${fileMenuOpen ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
            >
              File
            </button>
            {fileMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setFileMenuOpen(false)} />
                <div className="absolute left-0 top-full mt-1 w-64 bg-white border border-gray-200 rounded-lg shadow-xl z-40 py-1.5 text-sm">
                  {([
                    { label: 'New Sheet', action: () => navigate('/admin/gangsheet') },
                    { label: 'Open… (Sheets Folder)', action: () => navigate('/admin?section=gangsheet') },
                    { divider: true },
                    { label: 'Save', action: () => void handleSave() },
                    { label: 'Save a Copy', action: () => void handleDuplicateSheet() },
                    { divider: true },
                    { label: 'Export PNG · 300 DPI', action: () => void handleExport() },
                    { label: 'Email Sheet…', action: () => setShareKind('email') },
                    { label: 'Text Sheet…', action: () => setShareKind('sms') },
                  ] as Array<{ label?: string; action?: () => void; divider?: boolean }>).map((item, i) =>
                    item.divider ? (
                      <div key={i} className="my-1 border-t border-gray-100" />
                    ) : (
                      <button
                        key={i}
                        onClick={() => { setFileMenuOpen(false); item.action?.(); }}
                        className="w-full text-left px-4 py-1.5 text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                      >
                        {item.label}
                      </button>
                    )
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Phone menu (admin): the File menu and Send to Vendor are hidden
            below md. No Export here: full-res client export fails on iOS. */}
        {mode === 'admin' && (
          <div className="relative md:hidden order-last">
            <button
              onClick={() => setFileMenuOpen((o) => !o)}
              aria-label="More actions"
              className={`p-2 rounded-lg ${fileMenuOpen ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {fileMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setFileMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-1 w-56 bg-white border border-gray-200 rounded-lg shadow-xl z-40 py-1.5 text-sm">
                  {([
                    { label: 'New sheet', action: () => navigate('/admin/gangsheet') },
                    { label: 'Open (sheets folder)', action: () => navigate('/admin?section=gangsheet') },
                    { label: 'Save a copy', action: () => void handleDuplicateSheet() },
                    { label: 'Email sheet…', action: () => setShareKind('email') },
                    { label: 'Text sheet…', action: () => setShareKind('sms') },
                    { label: 'Send to vendor…', action: () => setVendorDialogOpen(true), disabled: exporting || designs.length === 0 },
                  ] as Array<{ label: string; action: () => void; disabled?: boolean }>).map((item) => (
                    <button
                      key={item.label}
                      disabled={item.disabled}
                      onClick={() => { setFileMenuOpen(false); item.action(); }}
                      className="w-full text-left px-4 py-2.5 text-gray-700 hover:bg-orange-50 hover:text-orange-700 disabled:opacity-40"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Sheet name */}
        <input
          type="text" value={sheetName}
          onChange={e => setSheetName(e.target.value)}
          className="text-sm font-semibold text-gray-900 bg-transparent border-b border-transparent hover:border-gray-300 focus:border-orange-500 focus:outline-none px-1 py-0.5 flex-1 min-w-0 md:flex-none md:w-56"
          style={{ fontSize: '16px' }}
        />

        <div className="flex-1" />

        {/* Zoom */}
        <div className="hidden sm:flex items-center gap-1 bg-gray-100 rounded-lg px-2 py-1">
          <button onClick={() => handleZoom(-0.02)} className="p-1 hover:bg-gray-200 rounded"><Minus className="w-3 h-3" /></button>
          <span className="text-xs font-mono w-10 text-center">{Math.round(zoom * 100 / DISPLAY_SCALE)}%</span>
          <button onClick={() => handleZoom(0.02)} className="p-1 hover:bg-gray-200 rounded"><Plus className="w-3 h-3" /></button>
          <button onClick={fitToWidth} className="p-1 hover:bg-gray-200 rounded" title="Fit to width"><Maximize className="w-3 h-3" /></button>
        </div>

        {/* Auto layout + spacing between designs */}
        <button onClick={autoLayout} className="hidden sm:flex items-center gap-1 px-3 py-1.5 bg-blue-50 text-blue-700 text-xs font-medium rounded-lg hover:bg-blue-100">
          <Layout className="w-3 h-3" /> Auto-fit layout
        </button>
        <label className="hidden sm:flex items-center gap-1.5 text-xs text-gray-600" title="Gap between designs when auto-placing/arranging — re-run Auto Layout after changing">
          Gap
          <select
            value={spacingIn}
            onChange={(e) => setSpacingIn(Number(e.target.value))}
            className="border border-gray-300 rounded-lg px-1.5 py-1 text-xs bg-white"
          >
            <option value={0.1}>0.1&quot;</option>
            <option value={0.25}>0.25&quot;</option>
            <option value={0.5}>0.5&quot;</option>
            <option value={0.75}>0.75&quot;</option>
          </select>
        </label>

        {/* Info badges */}
        <div className="hidden md:flex items-center gap-3 text-xs text-gray-500">
          <span>{designCount} designs</span>
          <span>{sheetLengthFt}ft</span>
          {/* M3: never show a fallback-priced dollar figure to a customer —
              only the live store rate, or '—' until it resolves. Admin may
              still see the static-fallback price if the live fetch fails. */}
          <span className="font-bold text-green-700">
            {mode === 'customer' && !liveRates ? '—' : `$${totalCost.toFixed(2)}`}
          </span>
        </div>

        <div className="hidden md:block w-px h-6 bg-gray-200" />

        {/* Actions */}
        <button onClick={handleSave} disabled={saving} className="hidden md:flex items-center gap-1 px-3 py-1.5 bg-gray-900 text-white text-xs font-medium rounded-lg hover:bg-gray-800 disabled:opacity-50">
          <Save className="w-3 h-3" /> {saving ? '...' : 'Save'}
        </button>
        <button onClick={handleExport} disabled={exporting || checkingOut} className="hidden md:flex items-center gap-1 px-3 py-1.5 bg-orange-500 text-white text-xs font-medium rounded-lg hover:bg-orange-600 disabled:opacity-50">
          <Download className="w-3 h-3" /> {exporting ? '...' : 'Export PNG'}
        </button>
        {mode === 'admin' && (
          <button
            onClick={() => setVendorDialogOpen(true)}
            disabled={exporting || designs.length === 0}
            className="hidden md:flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white text-xs font-medium rounded-lg hover:bg-green-700 disabled:opacity-50"
          >
            <Send className="w-3 h-3" /> Send to Vendor
          </button>
        )}
        {mode === 'customer' && (
          <button
            onClick={handleCheckoutSheet}
            disabled={checkingOut || exporting || !liveRates || !!closedLabel}
            className="hidden md:flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white text-xs font-medium rounded-lg hover:bg-green-700 disabled:opacity-50"
          >
            <DollarSign className="w-3 h-3" />
            {closedLabel ?? (checkingOut ? 'Preparing…' : !liveRates ? 'Loading current pricing…' : 'Checkout this sheet')}
          </button>
        )}
      </header>

      <SendToVendorDialog
        open={vendorDialogOpen}
        onClose={() => setVendorDialogOpen(false)}
        onSend={handleVendorSend}
        subject={`${sheetName || 'Untitled Sheet'} — ${sheetWidthIn}in × ${sheetLengthFt}ft`}
      />

      {/* File > Email/Text Sheet dialog — sends a 7-day presigned link to the
          full-res 300 DPI PNG (composed server-side, same file the vendor
          send uses). */}
      {/* Crop modal — drag the box or its corners; fractions of the image
          so the math is resolution-independent. Apply crops at native px. */}
      {cropDesignId && (() => {
        const design = designs.find((d) => d.id === cropDesignId);
        if (!design) return null;
        const MIN = 0.03;
        const startDrag = (mode: string) => (e: React.PointerEvent) => {
          e.preventDefault();
          e.stopPropagation();
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          cropDragRef.current = { mode, startX: e.clientX, startY: e.clientY, rect: { ...cropRect } };
        };
        const onMove = (e: React.PointerEvent) => {
          const drag = cropDragRef.current;
          const el = cropImgRef.current;
          if (!drag || !el || el.clientWidth === 0 || el.clientHeight === 0) return;
          const dx = (e.clientX - drag.startX) / el.clientWidth;
          const dy = (e.clientY - drag.startY) / el.clientHeight;
          let { x, y, w, h } = drag.rect;
          if (drag.mode === 'move') {
            x = Math.min(Math.max(0, x + dx), 1 - w);
            y = Math.min(Math.max(0, y + dy), 1 - h);
          } else {
            if (drag.mode.includes('w')) { const nx = Math.max(0, Math.min(x + dx, x + w - MIN)); w += x - nx; x = nx; }
            if (drag.mode.includes('e')) { w = Math.max(MIN, Math.min(1 - x, w + dx)); }
            if (drag.mode.includes('n')) { const ny = Math.max(0, Math.min(y + dy, y + h - MIN)); h += y - ny; y = ny; }
            if (drag.mode.includes('s')) { h = Math.max(MIN, Math.min(1 - y, h + dy)); }
          }
          setCropRect({ x, y, w, h });
        };
        const endDrag = () => { cropDragRef.current = null; };
        const pct = (v: number) => `${v * 100}%`;
        const handleCls = 'absolute w-3.5 h-3.5 bg-white border-2 border-orange-500 rounded-full';
        return (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl shadow-2xl p-4 w-auto max-w-3xl">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-gray-900">Crop — {design.name}</h3>
                <button onClick={() => { if (!cropBusy) setCropDesignId(null); }} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
              </div>
              <div
                className="relative inline-block select-none touch-none max-w-full"
                onPointerMove={onMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <img
                  ref={cropImgRef}
                  src={design.imageUrl}
                  alt={design.name}
                  draggable={false}
                  className="block max-w-full max-h-[60vh] rounded"
                  style={{ background: 'repeating-conic-gradient(#e5e7eb 0% 25%, #ffffff 0% 50%) 0 / 16px 16px' }}
                />
                {/* Shade everything outside the crop box */}
                <div className="absolute bg-black/50 pointer-events-none" style={{ left: 0, top: 0, right: 0, height: pct(cropRect.y) }} />
                <div className="absolute bg-black/50 pointer-events-none" style={{ left: 0, top: pct(cropRect.y + cropRect.h), right: 0, bottom: 0 }} />
                <div className="absolute bg-black/50 pointer-events-none" style={{ left: 0, top: pct(cropRect.y), width: pct(cropRect.x), height: pct(cropRect.h) }} />
                <div className="absolute bg-black/50 pointer-events-none" style={{ left: pct(cropRect.x + cropRect.w), top: pct(cropRect.y), right: 0, height: pct(cropRect.h) }} />
                {/* Crop box */}
                <div
                  className="absolute border-2 border-orange-500 cursor-move"
                  style={{ left: pct(cropRect.x), top: pct(cropRect.y), width: pct(cropRect.w), height: pct(cropRect.h) }}
                  onPointerDown={startDrag('move')}
                >
                  <div className={`${handleCls} -left-2 -top-2 cursor-nwse-resize`} onPointerDown={startDrag('nw')} />
                  <div className={`${handleCls} -right-2 -top-2 cursor-nesw-resize`} onPointerDown={startDrag('ne')} />
                  <div className={`${handleCls} -left-2 -bottom-2 cursor-nesw-resize`} onPointerDown={startDrag('sw')} />
                  <div className={`${handleCls} -right-2 -bottom-2 cursor-nwse-resize`} onPointerDown={startDrag('se')} />
                </div>
              </div>
              <div className="flex items-center justify-between mt-3">
                <p className="text-[11px] text-gray-500">
                  {Math.round(cropRect.w * design.naturalWidth)} × {Math.round(cropRect.h * design.naturalHeight)} px
                </p>
                <div className="flex gap-2">
                  <button onClick={() => setCropDesignId(null)} disabled={cropBusy}
                    className="text-xs px-3 py-1.5 rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-50">Cancel</button>
                  <button onClick={applyCrop} disabled={cropBusy}
                    className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-orange-600 text-white font-semibold hover:bg-orange-700 disabled:opacity-50">
                    {cropBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Crop className="w-3 h-3" />}
                    Apply Crop
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {shareKind && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => { if (!shareBusy) { setShareKind(null); setShareMsg(null); } }}>
          <div className="bg-white rounded-xl shadow-2xl p-5 w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-bold text-gray-900 mb-1">{shareKind === 'email' ? 'Email this sheet' : 'Text this sheet'}</h3>
            <p className="text-xs text-gray-500 mb-3">Sends a download link to the full-resolution 300 DPI PNG. The link works for 7 days.</p>
            <input
              autoFocus
              type={shareKind === 'email' ? 'email' : 'tel'}
              placeholder={shareKind === 'email' ? 'name@example.com' : '(555) 123-4567'}
              value={shareTo}
              onChange={(e) => setShareTo(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleShareSend(); }}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-3 focus:outline-none focus:border-orange-500"
            />
            {shareMsg && (
              <p className={`text-xs mb-3 ${shareMsg === 'ok' ? 'text-green-700' : 'text-red-600'}`}>
                {shareMsg === 'ok' ? 'Sent ✓' : shareMsg}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setShareKind(null); setShareMsg(null); }}
                disabled={shareBusy}
                className="px-3 py-1.5 text-xs font-medium text-gray-600 rounded-lg hover:bg-gray-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleShareSend()}
                disabled={shareBusy || !shareTo.trim()}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-orange-500 rounded-lg hover:bg-orange-600 disabled:opacity-50"
              >
                {shareBusy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === 'customer' && (
        <div className="hidden sm:block bg-orange-50 border-b border-orange-100 text-orange-800 text-xs px-4 py-1.5 flex-shrink-0">
          Design your gang sheet — $/ft updates as you go
        </div>
      )}

      {/* ── My Sheets (customer mode only) ──────────────────────────────── */}
      {mode === 'customer' && (
        <div className="border-b border-gray-200 bg-white flex-shrink-0">
          <button
            onClick={() => setMySheetsOpen((o) => !o)}
            className="w-full flex items-center justify-between px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50"
          >
            <span className="flex items-center gap-1">
              <FolderOpen className="w-3.5 h-3.5" /> My sheets ({mySheets.length} of {CUSTOMER_SHEET_CAP})
            </span>
            <span>{mySheetsOpen ? '▲' : '▼'}</span>
          </button>
          {mySheetsOpen && (
            <div className="max-h-48 overflow-y-auto border-t border-gray-100 px-4 py-2">
              {mySheetsLoading && <p className="text-xs text-gray-400 py-2">Loading…</p>}
              {!mySheetsLoading && mySheets.length === 0 && (
                <p className="text-xs text-gray-400 py-2">No saved sheets yet.</p>
              )}
              {!mySheetsLoading && mySheets.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-gray-50 last:border-0">
                  {s.preview_url && <img src={s.preview_url} alt="" className="w-8 h-8 object-cover object-top rounded border border-gray-200 flex-shrink-0" />}
                  <span className="truncate flex-1">
                    {s.name} · {s.sheet_length_ft}ft · {new Date(s.updated_at).toLocaleDateString()}
                  </span>
                  <button onClick={() => navigate(`/dtf/builder/${s.id}`)} className="font-semibold text-orange-600 hover:underline flex-shrink-0">
                    Open
                  </button>
                  <button onClick={() => handleDeleteSheet(s.id)} className="font-semibold text-red-500 hover:underline flex-shrink-0">
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Main Content ───────────────────────────────────────────────── */}
      <div className="flex flex-1 overflow-hidden">
        {/* ── Canvas Area ──────────────────────────────────────────────── */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {fitNotice && !fitError && (
            <div role="status" className="bg-blue-50 border-b border-blue-200 text-blue-900 text-xs px-3 py-2 flex flex-wrap items-center gap-2 flex-shrink-0">
              <span className="flex-1">All copies need more film. Length increased from {fitNotice.from} ft to {fitNotice.to} ft. Artwork size and quantity unchanged.</span>
              <button onClick={() => { setFitNotice(null); void autoLayout(); }} className="rounded-lg bg-blue-700 px-3 py-2 font-bold text-white">Auto-fit layout</button>
              <button onClick={() => setFitNotice(null)} className="px-2 py-2">Dismiss</button>
            </div>
          )}
          {fitError && (
            <div className="bg-red-50 border-b border-red-200 text-red-800 text-sm px-4 py-2 flex items-center gap-2 flex-shrink-0">
              <span className="font-semibold">⚠ Doesn't fit:</span>
              <span className="flex-1 min-w-0">{fitError}</span>
              <button onClick={() => setFitError(null)} className="text-red-500 hover:text-red-700 text-xs">Dismiss</button>
            </div>
          )}
          {!fitError && trimSuggestFt != null && trimSuggestFt < sheetLengthFt && (
            <div className="bg-amber-50 border-b border-amber-200 text-amber-900 text-sm px-4 py-2 flex flex-wrap items-center gap-2 flex-shrink-0">
              <span className="flex-1 min-w-[12rem]">
                💡 Your designs fit in <strong>{trimSuggestFt} ft</strong> — you&apos;re paying for {sheetLengthFt} ft
                ({sheetLengthFt - trimSuggestFt} ft blank).
              </span>
              <button
                onClick={() => { updateSheetLength(trimSuggestFt); setTrimSuggestFt(null); }}
                className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-bold text-white hover:bg-amber-700"
              >
                Trim to {trimSuggestFt} ft
              </button>
              <button onClick={() => setTrimSuggestFt(null)} className="text-amber-500 hover:text-amber-700 text-xs">Keep {sheetLengthFt} ft</button>
            </div>
          )}
          {checkoutError && (
            <div className="bg-red-50 border-b border-red-200 text-red-800 text-sm px-4 py-2 flex items-center gap-2 flex-shrink-0">
              <span className="font-semibold">⚠ Checkout:</span>
              <span className="flex-1 min-w-0">{checkoutError}</span>
              <button onClick={() => setCheckoutError(null)} className="text-red-500 hover:text-red-700 text-xs">Dismiss</button>
            </div>
          )}
          <div
            ref={containerRef}
            className="flex-1 overflow-auto bg-gray-200 p-5 flex justify-center"
            onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
            onDrop={e => { e.preventDefault(); handleFileUpload(e.dataTransfer.files); }}
          >
            <div className="inline-block shadow-2xl">
              <canvas ref={canvasRef} />
            </div>
          </div>
        </div>

        {/* ── Sidebar (desktop right-side / mobile bottom drawer) ────── */}
        {mobilePanelOpen && (
          <div className="fixed inset-0 bg-black/50 z-30 md:hidden" onClick={() => setMobilePanelOpen(false)} />
        )}
        <div className={`
          bg-white border-gray-200 flex flex-col overflow-hidden flex-shrink-0
          md:w-80 md:border-l md:static md:flex md:translate-y-0
          fixed bottom-0 left-0 right-0 z-40 rounded-t-2xl border-t max-h-[80vh] transition-transform
          ${mobilePanelOpen ? 'translate-y-0' : 'translate-y-full md:translate-y-0'}
        `}>
          {/* Mobile drawer handle + close */}
          <div className="flex items-center justify-between px-3 pt-2 md:hidden">
            <div className="w-10 h-1 rounded-full bg-gray-300 mx-auto" />
            <button onClick={() => setMobilePanelOpen(false)} className="p-1 text-gray-400 hover:text-gray-600 absolute right-2 top-2">
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Tabs — Library is admin-only (Design Lab + reprint-from-quotes
              both 403 on a customer token server-side), so it's simply not
              offered as a tab in customer mode. */}
          <div className="flex border-b border-gray-200">
            {[
              { key: 'upload' as const, icon: Upload, label: 'Upload' },
              ...(mode === 'admin' ? [{ key: 'library' as const, icon: FolderOpen, label: 'Library' }] : []),
              { key: 'pricing' as const, icon: DollarSign, label: 'Cost' },
            ].map(tab => (
              <button
                key={tab.key}
                onClick={() => setActivePanel(tab.key)}
                className={`flex-1 flex items-center justify-center gap-1 py-2.5 text-xs font-medium transition ${
                  activePanel === tab.key ? 'text-orange-600 border-b-2 border-orange-500' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <tab.icon className="w-3.5 h-3.5" /> {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {/* Upload Panel */}
            {activePanel === 'upload' && (
              <div className="space-y-4">
                <label className="flex flex-col items-center gap-2 border-2 border-dashed border-gray-200 rounded-xl p-6 cursor-pointer hover:border-orange-400 hover:bg-orange-50 transition">
                  <Upload className="w-8 h-8 text-gray-300" />
                  <span className="text-sm font-medium text-gray-500">
                    <span className="md:hidden">Tap to add your designs</span>
                    <span className="hidden md:inline">Drop designs here or click to upload</span>
                  </span>
                  <span className="text-[10px] text-gray-400">PNG, JPG, SVG · 300 DPI recommended</span>
                  <span className="text-[10px] text-gray-400">PNGs with transparent backgrounds print clean; JPGs print their full rectangle.</span>
                  <input type="file" multiple accept=".png,.jpg,.jpeg,.svg,.webp,.tiff" className="hidden"
                    onChange={e => handleFileUpload(e.target.files)} />
                </label>

                {/* Sheet size controls */}
                <div className="bg-gray-50 rounded-xl p-3 space-y-2">
                  <p className="text-xs font-semibold text-gray-500 uppercase">Sheet Size</p>
                  {/* Width first: it changes the canvas and the $/ft, so
                      picking it after laying designs out means a reflow.
                      Only rendered when there's an actual choice — one
                      roll on offer should read as a fact, not a control. */}
                  {offeredWidths.length > 1 && (
                    <div>
                      <span className="text-xs text-gray-600">Width</span>
                      <div className={`mt-1 grid ${offeredWidths.length > 2 ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}>
                        {offeredWidths.map((w) => {
                          const active = w === sheetWidthIn;
                          const rate = liveRatesByWidth?.[w]?.[pricingTier];
                          return (
                            <button
                              key={w}
                              type="button"
                              onClick={() => setSheetWidthIn(normalizeSheetWidth(w))}
                              className={`rounded-lg border px-2 py-1.5 text-center transition ${
                                active
                                  ? 'border-orange-500 bg-orange-50 text-orange-700'
                                  : 'border-gray-200 bg-white text-gray-600 hover:border-orange-300'
                              }`}
                            >
                              <span className="block text-xs font-bold">{w}&quot;</span>
                              <span className="block text-[10px] opacity-80">
                                {rate != null ? `$${rate.toFixed(2)}/ft` : '—/ft'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-600">
                      Length (ft)
                      <span className="ml-1.5 text-[10px] font-semibold text-orange-600 bg-orange-50 px-1.5 py-0.5 rounded-full">{configLimits.minFt}–{BUILDER_MAX_FT} ft</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button onClick={() => updateSheetLength(sheetLengthFt - 1)} className="w-9 h-9 md:w-6 md:h-6 rounded bg-white border border-gray-200 text-gray-600 flex items-center justify-center text-sm md:text-xs hover:bg-gray-100">−</button>
                      <input
                        type="number"
                        min={configLimits.minFt}
                        max={BUILDER_MAX_FT}
                        value={sheetLengthFt}
                        onChange={(e) => updateSheetLength(parseInt(e.target.value) || configLimits.minFt)}
                        className="w-14 px-2 py-1 text-xs text-center border border-gray-200 rounded focus:outline-none focus:border-orange-500"
                      />
                      <button onClick={() => updateSheetLength(sheetLengthFt + 1)} className="w-9 h-9 md:w-6 md:h-6 rounded bg-white border border-gray-200 text-gray-600 flex items-center justify-center text-sm md:text-xs hover:bg-gray-100">+</button>
                    </div>
                  </label>
                  <p className="text-[10px] text-gray-400">{sheetWidthIn}&quot; wide · length {configLimits.minFt}–{BUILDER_MAX_FT} ft, sold in 1 ft (12&quot;) steps. Length grows automatically when copies need more film. Auto-fit arranges copies without shrinking artwork.</p>
                </div>

                {/* Design list */}
                {designs.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-gray-500 uppercase">Designs on Sheet ({designs.length})</p>
                    {designs.map(d => {
                      // A Lanczos enlarge raises the DPI number without
                      // adding a single real pixel of detail, so it never
                      // gets to wear the green "Print Ready" badge — it
                      // reads "resampled" at best, in amber.
                      const status = d.resampled
                        ? (getDPIStatus(d.dpi) === 'danger' ? 'danger' : 'warning')
                        : getDPIStatus(d.dpi);
                      const colors = DPI_COLORS[status];
                      return (
                        <div key={d.id} className={`p-2 rounded-lg border ${selectedDesign === d.id ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>
                          <div className="flex items-center gap-2">
                            <img src={d.imageUrl} alt="" className="w-10 h-10 object-contain rounded bg-gray-50 flex-shrink-0" />
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-semibold text-gray-900 truncate">{d.name}</p>
                              <span className={`inline-block text-[9px] font-bold px-1.5 py-0.5 rounded mt-0.5 ${colors.bg} ${colors.text}`}>
                                {d.dpi} DPI · {d.resampled ? 'Resampled, not sharper' : colors.label}
                              </span>
                            </div>
                            <button onClick={() => removeDesign(d.id)} aria-label={`Remove ${d.name}`} className="p-2 -m-1 md:p-0 md:m-0 text-red-400 hover:text-red-600 flex-shrink-0">
                              <Trash2 className="w-4 h-4 md:w-3.5 md:h-3.5" />
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-2 mt-2">
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[10px] text-gray-500 font-medium">Width (in)</span>
                              <input
                                type="number"
                                min={0.5}
                                max={22}
                                step={0.25}
                                value={d.printWidthInches.toFixed(2)}
                                onChange={(e) => updateDesignSize(d.id, parseFloat(e.target.value) || 0)}
                                className="w-full px-2 py-1 text-xs border border-gray-200 rounded focus:outline-none focus:border-orange-500"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[10px] text-gray-500 font-medium">Height (in)</span>
                              <input
                                type="number"
                                min={0.5}
                                max={200}
                                step={0.25}
                                value={d.printHeightInches.toFixed(2)}
                                onChange={(e) => {
                                  const h = parseFloat(e.target.value) || 0;
                                  // Aspect stays locked — height edits drive width.
                                  updateDesignSize(d.id, h * (d.naturalWidth / d.naturalHeight));
                                }}
                                className="w-full px-2 py-1 text-xs border border-gray-200 rounded focus:outline-none focus:border-orange-500"
                              />
                            </label>
                          </div>
                          <label className="flex flex-col gap-0.5 mt-2">
                            <span className="text-[10px] text-gray-500 font-medium">Quantity</span>
                            <div className="flex items-center gap-1">
                              <button onClick={() => updateDesignQuantity(d.id, d.quantity - 1)} className="w-9 h-9 md:w-6 md:h-6 rounded bg-gray-100 text-gray-600 flex items-center justify-center text-sm md:text-xs hover:bg-gray-200">−</button>
                              <input
                                type="number"
                                min={1}
                                value={d.quantity}
                                onChange={(e) => updateDesignQuantity(d.id, parseInt(e.target.value) || 1)}
                                className="flex-1 min-w-0 px-1 py-1 text-xs text-center border border-gray-200 rounded focus:outline-none focus:border-orange-500"
                              />
                              <button onClick={() => updateDesignQuantity(d.id, d.quantity + 1)} className="w-9 h-9 md:w-6 md:h-6 rounded bg-gray-100 text-gray-600 flex items-center justify-center text-sm md:text-xs hover:bg-gray-200">+</button>
                            </div>
                          </label>
                          {d.whiteBg && (
                            <div className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2">
                              <p className="text-[11px] font-semibold text-red-700">
                                ⚠ Solid white background detected
                              </p>
                              <p className="mt-0.5 text-[11px] text-red-600">
                                DTF prints exactly what you see — white areas will print as white ink on your garment.
                              </p>
                              <div className="mt-1.5 flex gap-2">
                                <button
                                  onClick={() => handleRemoveBg(d.id)}
                                  disabled={aiBusyId === d.id}
                                  className="flex-1 flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                                >
                                  {aiBusyId === d.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Eraser className="w-3 h-3" />}
                                  Remove background
                                </button>
                                <button
                                  onClick={() => setDesigns((prev) => prev.map((x) => (x.id === d.id ? { ...x, whiteBg: false } : x)))}
                                  disabled={aiBusyId === d.id}
                                  className="text-[11px] px-2 py-1.5 rounded-lg text-red-600 hover:bg-red-100"
                                  title="The white background is intentional — keep it"
                                >
                                  Keep it
                                </button>
                              </div>
                            </div>
                          )}
                          <div className="flex gap-2 mt-2">
                            {/* Enhance tools open to customers (Kevin,
                                2026-09-07) so art gets print-ready before it
                                reaches the press: AI background removal and
                                4x upscale for low-DPI files. The endpoints
                                are metered; rate limiting stays a server
                                concern. */}
                            {(
                              <>
                                <button
                                  onClick={() => handleRemoveBg(d.id)}
                                  disabled={aiBusyId === d.id}
                                  className="flex-1 flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-purple-50 text-purple-700 hover:bg-purple-100 disabled:opacity-50"
                                  title="Use AI to remove the background"
                                >
                                  {aiBusyId === d.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Eraser className="w-3 h-3" />}
                                  Remove BG
                                </button>
                                <button
                                  onClick={() => handleFixDpi(d.id)}
                                  disabled={aiBusyId === d.id}
                                  className="flex-1 flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                  title="Use AI to upscale 4× and fix low DPI"
                                >
                                  {aiBusyId === d.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                                  Fix DPI
                                </button>
                                {/* The non-AI path, always available — and
                                    the only one that works when Replicate is
                                    down. Labelled "Enlarge", never "fix":
                                    it makes the file bigger, not better. */}
                                <button
                                  onClick={() => void resampleLocally(d.id)}
                                  disabled={aiBusyId === d.id}
                                  className="flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-gray-50 text-gray-600 hover:bg-gray-100 disabled:opacity-50"
                                  title="Enlarge 4× locally (Lanczos, no AI, free) — adds pixels, not detail"
                                >
                                  {aiBusyId === d.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Maximize2 className="w-3 h-3" />}
                                  Enlarge
                                </button>
                              </>
                            )}
                            <button
                              onClick={() => { setCropRect({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }); setCropDesignId(d.id); }}
                              disabled={aiBusyId === d.id}
                              className="flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
                              title="Crop the image"
                            >
                              <Crop className="w-3 h-3" />
                            </button>
                            <button
                              onClick={() => rotateDesign(d.id)}
                              disabled={aiBusyId === d.id}
                              className="flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
                              title="Rotate 90° (swap vertical/horizontal)"
                            >
                              {aiBusyId === d.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCw className="w-3 h-3" />}
                            </button>
                            {(d.history?.length || 0) > 0 && (
                              <button
                                onClick={() => undoDesign(d.id)}
                                disabled={aiBusyId === d.id}
                                className="flex items-center justify-center gap-1 text-[11px] px-2 py-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                                title={`Undo last AI edit (${d.history?.length} available)`}
                              >
                                <Undo2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Library Panel — admin-only, see tab-list comment above */}
            {activePanel === 'library' && mode === 'admin' && (() => {
              const q = librarySearch.trim().toLowerCase();
              const matches = (...fields: (string | null | undefined)[]) =>
                !q || fields.some((f) => (f || '').toLowerCase().includes(q));
              const filteredQuoteDesigns = quoteDesigns.filter((d) => matches(d.customer_name, d.product_name));
              const filteredAssets = extraArt.customer_assets.filter((a) => matches(a.customer_name, a.name));
              const filteredDtf = extraArt.dtf_orders.filter((o) => matches(o.customer_name, `#${o.id}`));
              const filteredLab = libraryDesigns.filter((d) => matches(d.name, d.category));
              // Group Design Lab items by category (alphabetical; 'general'/empty last)
              const grouped: Record<string, typeof libraryDesigns> = {};
              for (const d of filteredLab) {
                const cat = (d.category || 'general').toLowerCase();
                if (!grouped[cat]) grouped[cat] = [];
                grouped[cat].push(d);
              }
              const categoryKeys = Object.keys(grouped).sort((a, b) => {
                if (a === 'general') return 1;
                if (b === 'general') return -1;
                return a.localeCompare(b);
              });
              const catLabel = (key: string) => key.replace(/\b\w/g, (c) => c.toUpperCase());

              return (
                <div className="space-y-4">
                  {/* Search across every section below */}
                  <div className="relative">
                    <input
                      type="search"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder="Search customer, product, design…"
                      className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 pr-8 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-orange-400"
                    />
                    {librarySearch && (
                      <button type="button" aria-label="Clear search"
                        onClick={() => setLibrarySearch('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">✕</button>
                    )}
                  </div>

                  {/* Customer / user graphics first — defaults to quotes
                      with a paid deposit so production sheets get built
                      from committed work; toggle shows everything. */}
                  <div>
                    {(() => {
                      // An active search means the admin is hunting a specific
                      // job — don't let the deposit-paid default hide it
                      // (unpaid quotes are exactly what needs pricing).
                      const shown = paidQuotesOnly && !q ? filteredQuoteDesigns.filter((qd) => qd.paid) : filteredQuoteDesigns;
                      return (
                        <>
                          <div className="flex items-center justify-between mb-2">
                            <p className="text-xs font-semibold text-gray-500 uppercase">User Graphics ({shown.length})</p>
                            <button type="button" onClick={() => setPaidQuotesOnly((v) => !v)}
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full transition ${
                                paidQuotesOnly ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'
                              }`}>
                              {paidQuotesOnly ? '💰 Deposit paid' : 'All quotes'}
                            </button>
                          </div>
                          {shown.length === 0 ? (
                            <p className="text-xs text-gray-400 text-center py-4">
                              {paidQuotesOnly ? 'No deposit-paid quotes with artwork' : 'No customer designs'}
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {shown.map(q => (
                                <button key={q.id} onClick={async () => { await addDesignToCanvas(q.design_url, `${q.customer_name} - ${q.product_name}${q.fileCount > 1 ? ` (file ${q.fileNo})` : ''}`); setActivePanel('upload'); setMobilePanelOpen(false); }}
                                  className="w-full flex items-center gap-2 p-2 rounded-lg border border-gray-200 hover:border-orange-400 transition text-left">
                                  <img src={q.design_url} alt="" className="w-10 h-10 object-contain rounded bg-gray-50 flex-shrink-0" />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-gray-900 truncate">{q.customer_name}</p>
                                    <p className="text-[10px] text-gray-400 truncate">
                                      {q.product_name}{q.fileCount > 1 ? ` · file ${q.fileNo}/${q.fileCount}` : ''}
                                    </p>
                                  </div>
                                  {q.paid && <span className="text-[9px] font-bold text-green-600 shrink-0">💰</span>}
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Per-customer private asset library */}
                  {filteredAssets.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Customer Assets ({filteredAssets.length})</p>
                      <div className="grid grid-cols-3 gap-2">
                        {filteredAssets.map((a) => (
                          <button key={a.id} onClick={async () => { await addDesignToCanvas(a.image_url, a.customer_name ? `${a.customer_name} - ${a.name}` : a.name); setActivePanel('upload'); setMobilePanelOpen(false); }}
                            className="bg-gray-50 rounded-lg border border-gray-200 overflow-hidden hover:border-orange-400 hover:shadow-md transition p-1"
                            title={`${a.customer_name || ''} ${a.name}`.trim()}>
                            <img src={a.image_url} alt={a.name} className="w-full aspect-square object-contain" />
                            <p className="text-[9px] text-gray-500 truncate mt-0.5">{a.customer_name || a.name}</p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Paid DTF-store orders — whole composed sheets, useful
                      for reprints. Presigned links last 7 days, so add the
                      design fresh rather than relying on an old saved sheet. */}
                  {filteredDtf.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">DTF Orders ({filteredDtf.length})</p>
                      <div className="space-y-2">
                        {filteredDtf.map((o) => (
                          <button key={o.id} onClick={async () => { await addDesignToCanvas(o.file_url, `${o.customer_name} - DTF order #${o.id}`); setActivePanel('upload'); setMobilePanelOpen(false); }}
                            className="w-full flex items-center gap-2 p-2 rounded-lg border border-gray-200 hover:border-orange-400 transition text-left">
                            <img src={o.thumb_url} alt="" className="w-10 h-10 object-contain rounded bg-gray-50 flex-shrink-0"
                              onError={(e) => { (e.target as HTMLImageElement).style.visibility = 'hidden'; }} />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-gray-900 truncate">{o.customer_name}</p>
                              <p className="text-[10px] text-gray-400 truncate">DTF order #{o.id} · {o.length_ft}ft sheet</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Design Lab grouped by category */}
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Design Lab ({filteredLab.length})</p>
                    {filteredLab.length === 0 ? (
                      <p className="text-xs text-gray-400 text-center py-4">No saved designs</p>
                    ) : (
                      <div className="space-y-3">
                        {categoryKeys.map((cat) => {
                          const items = grouped[cat] ?? [];
                          return (
                            <div key={cat}>
                              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1.5">{catLabel(cat)} ({items.length})</p>
                              <div className="grid grid-cols-3 gap-2">
                                {items.map((d) => (
                                  <button key={d.id} onClick={async () => { await addDesignToCanvas(d.image_url, d.name); setActivePanel('upload'); setMobilePanelOpen(false); }}
                                    className="aspect-square bg-gray-50 rounded-lg border border-gray-200 overflow-hidden hover:border-orange-400 hover:shadow-md transition p-1"
                                    title={d.name}>
                                    <img src={d.image_url} alt={d.name} className="w-full h-full object-contain" />
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* TSB Art Library */}
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Art Library</p>
                    <input
                      value={artLibraryQ}
                      onChange={(e) => setArtLibraryQ(e.target.value)}
                      placeholder="Search TSB art…"
                      className="w-full mb-2 rounded-lg border border-gray-200 px-2 py-1.5 text-xs focus:outline-none focus:border-orange-500"
                    />
                    {artLibrary.length === 0 ? (
                      <p className="text-xs text-gray-400 text-center py-4">No art found</p>
                    ) : (
                      <div className="grid grid-cols-3 gap-2">
                        {artLibrary.map((a) => (
                          <button key={a.id} onClick={async () => { await addDesignToCanvas(a.image_url, a.name); setActivePanel('upload'); setMobilePanelOpen(false); }}
                            className="aspect-square bg-gray-50 rounded-lg border border-gray-200 overflow-hidden hover:border-orange-400 hover:shadow-md transition p-1"
                            title={a.name}>
                            <img src={a.image_url} alt={a.name} className="w-full h-full object-contain" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Pricing Panel */}
            {activePanel === 'pricing' && (
              <div className="space-y-4">
                <p className="text-xs font-semibold text-gray-500 uppercase">KolorMatrix Pricing</p>

                {/* Tier selector — label/desc stay the static PRICING copy
                    (brief-approved: they don't map cleanly onto /config's
                    "promises" strings), but the $/ft figure is always the
                    live store rate. */}
                <div className="space-y-2">
                  {(Object.keys(PRICING) as PricingTier[]).map((key) => {
                    const tier = PRICING[key];
                    return (
                      <button key={key} onClick={() => setPricingTier(key)}
                        className={`w-full text-left p-3 rounded-xl border-2 transition ${
                          pricingTier === key ? 'border-orange-500 bg-orange-50' : 'border-gray-200 hover:border-gray-300'
                        }`}>
                        <div className="flex justify-between items-center">
                          <span className="text-sm font-semibold text-gray-900">{tier.label}</span>
                          <span className="text-sm font-bold text-orange-600">
                            {mode === 'customer' && !liveRates ? '—/ft' : `$${effectiveRates[key].toFixed(2)}/ft`}
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-500 mt-0.5">{tier.desc}</p>
                      </button>
                    );
                  })}
                </div>

                {/* Cost breakdown */}
                <div className="bg-gray-50 rounded-xl p-4 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">Sheet Length</span>
                    <span className="font-bold text-gray-900">{sheetLengthFt} ft</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">Rate</span>
                    <span className="text-gray-900">
                      {mode === 'customer' && !liveRates ? '—/ft' : `$${effectiveRates[pricingTier].toFixed(2)}/ft`}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">Designs</span>
                    <span className="text-gray-900">{designCount}</span>
                  </div>
                  <div className="border-t border-gray-200 pt-2 flex justify-between">
                    <span className="text-sm font-semibold text-gray-900">Total Cost</span>
                    <span className="text-lg font-black text-green-700">
                      {mode === 'customer' && !liveRates ? '—' : `$${totalCost.toFixed(2)}`}
                    </span>
                  </div>
                  {designCount > 0 && (
                    <div className="flex justify-between text-xs text-gray-500">
                      <span>Cost per design</span>
                      <span className="font-semibold">
                        {mode === 'customer' && !liveRates ? '—' : `$${costPerDesign.toFixed(2)}`}
                      </span>
                    </div>
                  )}
                </div>

                {/* Sheet dimensions */}
                <div className="bg-blue-50 rounded-xl p-3 text-xs text-blue-700">
                  <p className="font-semibold mb-1"><Info className="w-3 h-3 inline mr-1" />Sheet Specs</p>
                  <p>Width: {sheetWidthIn}&quot; ({sheetWidthPx.toLocaleString()}px at 300 DPI)</p>
                  <p>Length: {sheetLengthFt}ft ({(sheetLengthFt * 12).toFixed(0)}" / {(sheetLengthFt * PX_PER_FOOT).toLocaleString()}px)</p>
                  <p>Resolution: 300 DPI (print-ready)</p>
                </div>
              </div>
            )}
          </div>

          {/* Mobile continue — once a design is on the sheet, the next step
              is an explicit button instead of hunting for the ✕. */}
          {designs.length > 0 && (
            <div className="md:hidden flex-shrink-0 border-t border-gray-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <button
                onClick={() => setMobilePanelOpen(false)}
                className="w-full rounded-lg bg-orange-500 py-3 text-sm font-bold text-white active:bg-orange-600"
              >
                Continue — view your sheet
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Mobile: selected design quick actions ────────────────────── */}
      {selectedDesign && !mobilePanelOpen && (() => {
        const sel = designs.find((d) => d.id === selectedDesign);
        if (!sel) return null;
        return (
          <div className="md:hidden bg-orange-50 border-t border-orange-200 px-3 py-2 flex items-center gap-2 flex-shrink-0">
            <span className="flex-1 min-w-0 truncate text-xs text-gray-700">
              <span className="font-semibold">{sel.name}</span> · {sel.printWidthInches.toFixed(1)}&quot; × {sel.printHeightInches.toFixed(1)}&quot;
            </span>
            <button
              onClick={() => { setActivePanel('upload'); setMobilePanelOpen(true); }}
              className="px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-semibold rounded-lg flex-shrink-0"
            >
              Size &amp; qty
            </button>
            <button
              onClick={() => removeDesign(sel.id)}
              aria-label={`Remove ${sel.name}`}
              className="p-2 bg-white border border-red-200 text-red-500 rounded-lg flex-shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        );
      })()}

      {/* ── Mobile Bottom Bar ──────────────────────────────────────────── */}
      <div className="md:hidden bg-white border-t border-gray-200 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] flex items-center gap-2 flex-shrink-0">
        <button
          onClick={() => { setActivePanel('upload'); setMobilePanelOpen(true); }}
          className="flex items-center gap-1 px-3 py-2 bg-orange-500 text-white text-xs font-bold rounded-lg whitespace-nowrap flex-shrink-0"
        >
          <Plus className="w-3 h-3" /> Add
        </button>
        <button onClick={autoLayout} className="flex items-center gap-1 px-3 py-2 bg-blue-50 text-blue-700 text-xs font-medium rounded-lg whitespace-nowrap flex-shrink-0">
          <Layout className="w-3 h-3" /> Auto-fit
        </button>
        <button
          onClick={handleSave}
          disabled={saving}
          aria-label="Save sheet"
          className={`flex items-center gap-1 px-3 py-2 text-white text-xs font-medium rounded-lg disabled:opacity-70 flex-shrink-0 transition-colors ${justSaved ? 'bg-green-600' : 'bg-gray-900'}`}
        >
          {saving
            ? <Loader2 className="w-3 h-3 animate-spin" />
            : justSaved
              ? <Check className="w-3 h-3" />
              : <Save className="w-3 h-3" />}
          {saving ? 'Saving' : justSaved ? 'Saved' : 'Save'}
        </button>
        <span className="flex-1 text-center text-xs font-bold text-green-700 whitespace-nowrap">
          {mode === 'customer' && !liveRates ? '—' : `$${totalCost.toFixed(2)}`}
        </span>
        {mode === 'customer' ? (
          <button
            onClick={handleCheckoutSheet}
            disabled={checkingOut || exporting || !liveRates || !!closedLabel}
            className="px-3 py-2 bg-green-600 text-white text-xs font-medium rounded-lg whitespace-nowrap flex-shrink-0 disabled:opacity-50"
          >
            {closedLabel ? 'Closed' : checkingOut ? '...' : !liveRates ? 'Loading…' : 'Checkout'}
          </button>
        ) : null}
        {/* No Export on the mobile bar in either mode: full-res client-side
            export (6,600px-wide canvas) exceeds iOS Safari's canvas limits —
            it just spins and fails. Admin exports happen on desktop; customer
            checkout composes server-side. */}
      </div>
    </div>
  );
}
