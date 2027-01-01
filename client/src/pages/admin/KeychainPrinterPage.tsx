// The 2027 keychain — type a name and a link, see it, print it.
//
// The printer is on the shop Wi-Fi, so this page can't talk to it. It queues
// the print through /api/admin/keychain-printer; a helper on the shop Mac
// picks it up, builds the model, and sends it to the printer. The status
// strip at the top says whether that Mac and the printer are ready.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Printer, Loader2, KeyRound, CheckCircle2, AlertTriangle, XCircle, Download } from 'lucide-react';
import {
  fetchKeychainQr, fetchKeychainPrinter, printKeychain, cancelKeychainJob, linkKeychainPrinter, downloadKeychainFile,
  type KeychainQr, type KeychainJob, type KeychainPrinterLink,
} from '@/lib/api';
import { KEY_OUTLINE } from './keychainKeyShape';
import { TICKET_OUTLINE, TICKET_ART } from './keychainTicketShape';

const MAX_NAME = 32;

// Keychain face in millimetres — the same numbers the model is built from
// (~/3dprints/keychain-2027-tracker/keychain_rect.py on the shop Mac).
const W = 103, H = 38.1;

// Filament colours on offer — same list the server accepts (KEYCHAIN_COLORS in
// server/lib/keychainQr.js). The keychain prints bottom-up in four bands, one
// filament each, so each band can be its own colour.
const KEYCHAIN_COLORS: Record<string, { label: string; hex: string }> = {
  black:  { label: 'Black',  hex: '#151515' },
  white:  { label: 'White',  hex: '#f4f2ec' },
  beige:  { label: 'Beige',  hex: '#d8c3a0' },
  gray:   { label: 'Gray',   hex: '#8a8d91' },
  red:    { label: 'Red',    hex: '#c8102e' },
  orange: { label: 'Orange', hex: '#f26a1b' },
  yellow: { label: 'Yellow', hex: '#f2c230' },
  gold:   { label: 'Gold',   hex: '#c9a227' },
  green:  { label: 'Green',  hex: '#1f8a4c' },
  blue:   { label: 'Blue',   hex: '#1f5fbf' },
  navy:   { label: 'Navy',   hex: '#1b2a4a' },
  purple: { label: 'Purple', hex: '#6b3fa0' },
  pink:   { label: 'Pink',   hex: '#e86aa6' },
  brown:  { label: 'Brown',  hex: '#6b4a2b' },
};
type Band = 'top' | 'face' | 'middle' | 'back';
type BandColors = Record<Band, string>;
const DEFAULT_COLORS: BandColors = { back: 'black', middle: 'white', face: 'beige', top: 'black' };

// The designs. 'sold-key' is a thin key-shaped tag in two colours (the key and
// its lettering) with a 25 mm tap sticker sealed inside; it has no back/middle band.
type Style = '2027' | 'sold-key' | 'africa-ticket';
const STYLES: { key: Style; label: string; blurb: string; colors: BandColors; bands: Band[]; size: string; minutes: number; nameLabel: string }[] = [
  { key: '2027', label: '2027 tag', blurb: 'AirTag + tap-disc pockets',
    colors: DEFAULT_COLORS, bands: ['top', 'face', 'middle', 'back'],
    size: 'Actual size 4.06 × 1.5 in, just under half an inch thick. The name is cut through the bar.', minutes: 45, nameLabel: 'Name on the bar' },
  { key: 'sold-key', label: 'Key design', blurb: 'Thin key shape, tap sticker inside',
    colors: { back: 'gold', middle: 'gold', face: 'gold', top: 'black' }, bands: ['top', 'face'],
    size: 'Actual size 5.1 × 1.8 in (the blade is 0.7 in tall), about an eighth of an inch thick. A 25 mm tap sticker is sealed inside the round head.', minutes: 22, nameLabel: 'Business name' },
  { key: 'africa-ticket', label: 'African ticket', blurb: 'Acacia tree, ticket stub QR',
    colors: { back: 'orange', middle: 'orange', face: 'orange', top: 'black' }, bands: ['top', 'face'],
    size: 'Actual size 4.4 × 1.6 in, about an eighth of an inch thick. A 25 mm tap sticker is sealed inside behind the QR code.', minutes: 28, nameLabel: 'Business name' },
];
const KEY_BAND_LABELS: Partial<Record<Band, { label: string; hint: string }>> = {
  top: { label: 'Lettering and QR', hint: 'the raised parts' },
  face: { label: 'Key', hint: 'the whole key' },
};
const TICKET_BAND_LABELS: Partial<Record<Band, { label: string; hint: string }>> = {
  top: { label: 'Artwork, lettering and QR', hint: 'the raised parts' },
  face: { label: 'Ticket', hint: 'the whole ticket' },
};
// The ticket's name area (mm, origin top-left) and lettering — same as keychain_ticket.py.
// Herculanum ships with macOS; other devices fall back to a similar-width face for the preview.
const TICKET_NAME = { x0: 29.5, x1: 76, yc: 20, cap1: 8, oneMin: 5, cap2: 6.2, gap: 2.2, capRatio: 0.578 };
const TICKET_FONT = "Herculanum, 'Trattatello', 'Papyrus', fantasy";
const TICKET_QR = { x: 81.25, y: 6.25, w: 27.5 };
// Where the name sits on the key's blade (mm, origin at the head centre) — same as keychain_key.py.
// The name box on the blade, under the teeth (y is down here). The name is sized as big as fits it.
const KEY_NAME = { x0: 25, x1: 102.5, y0: -5.15, y1: 7.7, gapRatio: 0.3, fill: 0.97 };
const KEY_QR = { x: -12.75, y: -13.75, w: 27.5 };
const BANDS: { key: Band; label: string; hint: string }[] = [
  { key: 'top',    label: 'Numbers, name bar and QR', hint: 'the raised parts' },
  { key: 'face',   label: 'Face',                     hint: 'the woven front, and the name letters' },
  { key: 'middle', label: 'Middle',                   hint: 'the stripe around the edge' },
  { key: 'back',   label: 'Back',                     hint: 'the back and the two lids' },
];
const hexOf = (key: string) => KEYCHAIN_COLORS[key]?.hex ?? '#151515';
const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** The weave grooves: the face colour in shadow (lighter instead when the face is very dark). */
function grooveOf(hex: string): string {
  const [r, g, b] = rgbOf(hex);
  const dark = r + g + b < 150;
  return `rgb(${[r, g, b].map((v) => Math.round(dark ? v + (255 - v) * 0.28 : v * 0.78)).join(',')})`;
}
/** WCAG contrast ratio — how easily a phone camera tells the QR from the face. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = rgbOf(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** The filament changes, in print order (back first). Neighbouring bands in the same colour need no change. */
function filamentPlan(c: BandColors): { start: string; changes: string[] } {
  const order = [c.back, c.middle, c.face, c.top];
  return { start: order[0]!, changes: order.slice(1).filter((col, i) => col !== order[i]) };
}
const DIGITS = { x: 13.5, w: 48.7, top: 4, h: 21.1 };
const BAR = { x: 2.5, bottom: 35.6, w: 59.7, longW: 64.7, h: 7, twoH: 11.5 };
const QR = { zone: 68.2, zoneW: 32.3, x: 70.6, y: 5.3, w: 27.5 };
const HOLE = { x: 6.1, y: 6.1, r: 2.5 };

// How the name sits in the bar — the same rules the model uses (name_layout in
// keychain_rect.py), so what shows here is what gets engraved:
//   1. one line of full-size capitals in a bar as wide as the 2027;
//   2. a longer name stretches the bar out to the QR square, then the letters shrink;
//   3. if that would make them smaller than 3.4 mm and there is a space to
//      break at, it goes on two lines in a taller bar and the 2027 gets shorter.
const NAME_FONT = 'Arial, Helvetica, sans-serif';
const ARIAL_CAP = 0.716;       // capital height as a share of the font size
const NAME_CAP = 4.25, NAME_PAD = 1.5, ONE_LINE_MIN = 3.4, TWO_CAP = 3.9, TWO_GAP = 1.3;
const MIN_CAP = 2.6;           // thinner than this will not engrave cleanly

let measureCtx: CanvasRenderingContext2D | null = null;
/** Width of `text` in bold Arial, in font-size units. */
function measureName(text: string, font: string = `bold 200px ${NAME_FONT}`): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 0.7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width / 200;
}

interface NameLayout { lines: string[]; cap: number; long: boolean }
function nameLayout(
  text: string, normalW: number = BAR.w, longW: number = BAR.longW,
  cap1: number = NAME_CAP, oneMin: number = ONE_LINE_MIN, capTwo: number = TWO_CAP,
  font?: string, capRatio: number = ARIAL_CAP,
): NameLayout {
  const nameWidth = (t: string) => measureName(t, font);
  if (!text) return { lines: [''], cap: cap1, long: false };
  const capFor = (w: number, room: number) => ((room - 2 * NAME_PAD) / w) * capRatio;
  const whole = nameWidth(text);
  if (capFor(whole, normalW) >= cap1) return { lines: [text], cap: cap1, long: false };
  const cap = Math.min(cap1, capFor(whole, longW));
  const one = { lines: [text], cap, long: true };
  const spaces = [...text].flatMap((ch, i) => (ch === ' ' ? [i] : []));
  if (cap >= oneMin || spaces.length === 0) return one;
  let best: [string, string] = ['', '']; let bestW = Infinity;
  for (const i of spaces) {
    const a = text.slice(0, i), b = text.slice(i + 1);
    const w = Math.max(nameWidth(a), nameWidth(b));
    if (w < bestW) { bestW = w; best = [a, b]; }
  }
  const cap2 = Math.min(capTwo, capFor(bestW, longW));
  return cap2 > cap ? { lines: best, cap: cap2, long: true } : one;
}

function KeychainPreview({ qr, layout, colors }: { qr: KeychainQr | null; layout: NameLayout; colors: BandColors }) {
  const BEIGE = hexOf(colors.face), BLACK = hexOf(colors.top), GROOVE = grooveOf(BEIGE);
  const two = layout.lines.length === 2;
  const barH = two ? BAR.twoH : BAR.h;
  const barW = layout.long ? BAR.longW : BAR.w;
  const barY = BAR.bottom - barH;
  const digitsH = two ? H - 5 - barH - 3.5 : DIGITS.h;
  const fontSize = layout.cap / ARIAL_CAP;
  const lineYs = two
    ? [barY + barH / 2 - (layout.cap + TWO_GAP) / 2, barY + barH / 2 + (layout.cap + TWO_GAP) / 2]
    : [barY + barH / 2];

  const mod = qr ? QR.w / qr.size : 0;
  return (
    <svg viewBox={`-2 -2 ${W + 4} ${H + 4}`} className="w-full h-auto" role="img" aria-label="Keychain preview">
      <defs>
        <pattern id="kc-weave" width="9" height="9" patternUnits="userSpaceOnUse" x="-1.25" y="-0.45">
          {[0, 1, 2].map((k) => (
            <g key={k} fill={BEIGE}>
              <rect x={0.225} y={0.225 + k * 1.5} width={4.05} height={1.05} />
              <rect x={4.725} y={4.725 + k * 1.5} width={4.05} height={1.05} />
              <rect x={4.725 + k * 1.5} y={0.225} width={1.05} height={4.05} />
              <rect x={0.225 + k * 1.5} y={4.725} width={1.05} height={4.05} />
            </g>
          ))}
        </pattern>
        <clipPath id="kc-field"><rect x={1.2} y={1.2} width={W - 2.4} height={H - 2.4} rx={1.8} /></clipPath>
      </defs>
      <rect x={0.6} y={0.8} width={W} height={H} rx={3} fill="#00000030" />
      <rect width={W} height={H} rx={3} fill={BEIGE} stroke="#555" strokeWidth={0.25} />
      <g clipPath="url(#kc-field)">
        <rect width={W} height={H} fill={GROOVE} />
        <rect width={W} height={H} fill="url(#kc-weave)" />
      </g>
      {/* smooth beige wherever something sits on the face */}
      <rect x={QR.zone} y={(H - QR.zoneW) / 2} width={QR.zoneW} height={QR.zoneW} fill={BEIGE} />
      <circle cx={HOLE.x} cy={HOLE.y} r={HOLE.r + 1.6} fill={BEIGE} />
      <rect x={BAR.x - 0.6} y={barY - 0.6} width={barW + 1.2} height={barH + 1.2} rx={1.8} fill={BEIGE} />
      <circle cx={HOLE.x} cy={HOLE.y} r={HOLE.r} fill="#8c8f94" stroke="#555" strokeWidth={0.2} />
      <text
        transform={`translate(${DIGITS.x} ${DIGITS.top + digitsH}) scale(1 ${digitsH / DIGITS.h})`}
        textLength={DIGITS.w} lengthAdjust="spacingAndGlyphs"
        fontFamily="Impact, 'Haettenschweiler', 'Arial Narrow Bold', sans-serif" fontSize={26.7}
        fill={BLACK} stroke={BEIGE} strokeWidth={1.2} strokeLinejoin="round" paintOrder="stroke"
      >2027</text>
      <rect x={BAR.x} y={barY} width={barW} height={barH} rx={1.2} fill={BLACK} />
      {layout.lines.map((line, i) => (
        <text
          key={i} x={BAR.x + barW / 2} y={lineYs[i]! + layout.cap / 2} textAnchor="middle"
          fontFamily={NAME_FONT} fontWeight={700} fontSize={fontSize} fill={BEIGE}
        >{line}</text>
      ))}
      {qr ? qr.rows.map((row, r) => row.split('').map((v, c) => (v === '1'
        ? <rect key={`${r}-${c}`} x={QR.x + c * mod} y={QR.y + r * mod} width={mod + 0.03} height={mod + 0.03} fill={BLACK} />
        : null)))
        : <text x={QR.x + QR.w / 2} y={H / 2 + 1} textAnchor="middle" fontSize={3} fill="#7a6a4c">QR code</text>}
    </svg>
  );
}

/** Key design: the biggest one- or two-line layout that fits the name box (name_fit in keychain_key.py). */
function keyNameFit(text: string): NameLayout {
  const w = (KEY_NAME.x1 - KEY_NAME.x0) * KEY_NAME.fill, h = KEY_NAME.y1 - KEY_NAME.y0;
  const width = (t: string) => Math.max(measureName(t) / ARIAL_CAP, 0.01);    // per mm of capital height
  if (!text) return { lines: [''], cap: h, long: false };
  let best: NameLayout = { lines: [text], cap: Math.min(h, w / width(text)), long: false };
  [...text].forEach((ch, i) => {
    if (ch !== ' ') return;
    const a = text.slice(0, i), b = text.slice(i + 1);
    const cap = Math.min(h / (2 + KEY_NAME.gapRatio), w / Math.max(width(a), width(b)));
    if (cap > best.cap) best = { lines: [a, b], cap, long: false };
  });
  return best;
}

/** The key-shaped tag: QR in the head, the name raised along the blade. */
function KeyPreview({ qr, layout, colors }: { qr: KeychainQr | null; layout: NameLayout; colors: BandColors }) {
  const key = hexOf(colors.face), ink = hexOf(colors.top);
  const two = layout.lines.length === 2;
  const xc = (KEY_NAME.x0 + KEY_NAME.x1) / 2, yc = (KEY_NAME.y0 + KEY_NAME.y1) / 2;
  const gap = layout.cap * KEY_NAME.gapRatio;
  const lineYs = two ? [yc - (layout.cap + gap) / 2, yc + (layout.cap + gap) / 2] : [yc];
  const mod = qr ? KEY_QR.w / qr.size : 0;
  return (
    <svg viewBox="-26 -26 135 52" className="w-full h-auto" role="img" aria-label="Key tag preview">
      <path d={KEY_OUTLINE} transform="translate(0.6 0.8)" fill="#00000030" fillRule="evenodd" />
      <path d={KEY_OUTLINE} fill={key} stroke="#555" strokeWidth={0.25} fillRule="evenodd" />
      {layout.lines.map((line, i) => (
        <text key={i} x={xc} y={lineYs[i]! + layout.cap / 2} textAnchor="middle"
          fontFamily={NAME_FONT} fontWeight={700} fontSize={layout.cap / ARIAL_CAP} fill={ink}>{line}</text>
      ))}
      {qr ? qr.rows.map((row, r) => row.split('').map((v, c) => (v === '1'
        ? <rect key={`${r}-${c}`} x={KEY_QR.x + c * mod} y={KEY_QR.y + r * mod} width={mod + 0.03} height={mod + 0.03} fill={ink} />
        : null)))
        : <text x={KEY_QR.x + KEY_QR.w / 2} y={1} textAnchor="middle" fontSize={3} fill={ink} opacity={0.6}>QR code</text>}
    </svg>
  );
}

/** The African ticket: tree and borders from the model, the name in the middle, QR in the stub. */
function TicketPreview({ qr, layout, colors }: { qr: KeychainQr | null; layout: NameLayout; colors: BandColors }) {
  const face = hexOf(colors.face), ink = hexOf(colors.top);
  const two = layout.lines.length === 2;
  const xc = (TICKET_NAME.x0 + TICKET_NAME.x1) / 2;
  const lineYs = two
    ? [TICKET_NAME.yc - (layout.cap + TICKET_NAME.gap) / 2, TICKET_NAME.yc + (layout.cap + TICKET_NAME.gap) / 2]
    : [TICKET_NAME.yc];
  const mod = qr ? TICKET_QR.w / qr.size : 0;
  return (
    <svg viewBox="-2 -2 116 44" className="w-full h-auto" role="img" aria-label="Ticket tag preview">
      <path d={TICKET_OUTLINE} transform="translate(0.6 0.8)" fill="#00000030" fillRule="evenodd" />
      <path d={TICKET_OUTLINE} fill={face} stroke="#555" strokeWidth={0.25} fillRule="evenodd" />
      <path d={TICKET_ART} fill={ink} fillRule="evenodd" />
      {layout.lines.map((line, i) => (
        <text key={i} x={xc} y={lineYs[i]! + layout.cap / 2} textAnchor="middle"
          fontFamily={TICKET_FONT} fontSize={layout.cap / TICKET_NAME.capRatio} fill={ink} stroke={ink} strokeWidth={0.3}>{line}</text>
      ))}
      {qr ? qr.rows.map((row, r) => row.split('').map((v, c) => (v === '1'
        ? <rect key={`${r}-${c}`} x={TICKET_QR.x + c * mod} y={TICKET_QR.y + r * mod} width={mod + 0.03} height={mod + 0.03} fill={ink} />
        : null)))
        : <text x={TICKET_QR.x + TICKET_QR.w / 2} y={21} textAnchor="middle" fontSize={3} fill={ink} opacity={0.6}>QR code</text>}
    </svg>
  );
}

/** Edge-on view: the four bands stacked as they print. */
function EdgePreview({ colors }: { colors: BandColors }) {
  return (
    <svg viewBox="-1 -1 105 14.5" className="w-full h-auto" role="img" aria-label="Edge view">
      <rect x={13.5} y={0} width={48.7} height={1.2} fill={hexOf(colors.top)} />
      <rect x={70.6} y={0.6} width={27.5} height={0.6} fill={hexOf(colors.top)} />
      <rect x={0} y={1.2} width={W} height={1} fill={hexOf(colors.face)} />
      <rect x={0} y={2.2} width={W} height={8.8} fill={hexOf(colors.middle)} />
      <rect x={0} y={11} width={W} height={1.2} fill={hexOf(colors.back)} />
      <rect x={0} y={1.2} width={W} height={11} fill="none" stroke="#555" strokeWidth={0.2} />
    </svg>
  );
}

const STATUS: Record<KeychainJob['status'], { label: string; cls: string }> = {
  queued:    { label: 'Waiting for the shop Mac', cls: 'bg-amber-100 text-amber-800' },
  building:  { label: 'Building',                 cls: 'bg-blue-100 text-blue-800' },
  printing:  { label: 'Printing',                 cls: 'bg-blue-100 text-blue-800' },
  done:      { label: 'Printed',                  cls: 'bg-green-100 text-green-800' },
  failed:    { label: 'Failed',                   cls: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled',                cls: 'bg-gray-100 text-gray-600' },
  expired:   { label: 'Not printed',              cls: 'bg-gray-100 text-gray-600' },
};

function readiness(link: KeychainPrinterLink | null): { ok: boolean; short: string; title: string; body: string } {
  if (!link) return { ok: false, short: 'Checking…', title: 'Checking the printer…', body: '' };
  if (!link.linked) return { ok: false, short: 'Not linked', title: 'No Mac is linked to the printer yet', body: 'Link the shop Mac below before printing.' };
  if (!link.online) return { ok: false, short: 'Mac offline', title: 'The shop Mac is not connected', body: 'It has to be awake and on the same Wi-Fi as the printer.' };
  if (!link.printer?.reachable) return { ok: false, short: 'Printer off', title: 'The shop Mac cannot reach the printer', body: 'Check that the printer is switched on.' };
  if (link.printer.busy) return { ok: false, short: link.printer.progress != null ? `Busy ${link.printer.progress}%` : 'Busy', title: 'The printer is busy', body: link.printer.progress != null ? `Current print is ${link.printer.progress}% done.` : '' };
  return { ok: true, short: 'Ready', title: 'Printer ready', body: 'The shop Mac is connected and the printer is free.' };
}

export default function KeychainPrinterPage() {
  const [name, setName] = useState('TSHIRT BROTHERS');
  const [qrText, setQrText] = useState('https://tshirtbrothers.com');
  const [qr, setQr] = useState<KeychainQr | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [style, setStyle] = useState<Style>('2027');
  const [colors, setColors] = useState<BandColors>(DEFAULT_COLORS);
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  // A "Save file" job we are waiting on; its zip downloads by itself once the shop Mac has built it.
  const [awaitingFile, setAwaitingFile] = useState<number | null>(null);
  const downloaded = useRef<Set<number>>(new Set());
  const [link, setLink] = useState<KeychainPrinterLink | null>(null);
  const [jobs, setJobs] = useState<KeychainJob[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState('');
  const [showLink, setShowLink] = useState(false);

  const cleanName = name.replace(/\s+/g, ' ').trim().toUpperCase();
  const styleInfo = STYLES.find((s) => s.key === style) ?? STYLES[0]!;
  const isKey = style === 'sold-key';
  const isTicket = style === 'africa-ticket';
  const thin = isKey || isTicket;      // two colours, tap sticker sealed inside
  const ticketNameW = TICKET_NAME.x1 - TICKET_NAME.x0 + 2 * NAME_PAD;
  const layout = useMemo(
    () => (isKey ? keyNameFit(cleanName)
      : isTicket ? nameLayout(cleanName, ticketNameW, ticketNameW, TICKET_NAME.cap1, TICKET_NAME.oneMin, TICKET_NAME.cap2, `200px ${TICKET_FONT}`, TICKET_NAME.capRatio)
        : nameLayout(cleanName)),
    [cleanName, isKey, isTicket, ticketNameW],
  );
  const nameTooSmall = layout.cap < MIN_CAP;
  // What happens at the printer, in order. The key starts in its own colour,
  // stops for the tap sticker, then for the lettering colour.
  const plan = thin
    ? { start: colors.face, changes: colors.top === colors.face ? [] : [colors.top] }
    : filamentPlan(colors);
  const stops = (thin ? 1 : 0) + plan.changes.length;
  const sameTopFace = colors.top === colors.face;
  const qrContrast = contrast(hexOf(colors.top), hexOf(colors.face));
  const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', then ')}, then ${items[items.length - 1]}`);

  const load = useCallback(async () => {
    try {
      const data = await fetchKeychainPrinter();
      setLink(data.link); setJobs(data.jobs); setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(t);
  }, [load]);

  // QR preview follows the typing, a beat behind.
  useEffect(() => {
    const text = qrText.trim();
    if (!text) { setQr(null); setQrError(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      fetchKeychainQr(text)
        .then((q) => { if (!stale) { setQr(q); setQrError(null); } })
        .catch((err: unknown) => { if (!stale) { setQr(null); setQrError(err instanceof Error ? err.message : 'Could not make the QR code'); } });
    }, 300);
    return () => { stale = true; clearTimeout(t); };
  }, [qrText]);

  const ready = readiness(link);
  const active = jobs.find((j) => j.mode !== 'file' && (j.status === 'queued' || j.status === 'building' || j.status === 'printing'));

  const qrCurrent = !!qr && qr.text === qrText.trim();
  const designOk = !!cleanName && cleanName.length <= MAX_NAME && !nameTooSmall && !sameTopFace && qrCurrent;
  const canSave = designOk && !!link?.online && !saving && awaitingFile == null;
  const canPrint = ready.ok && !active && !!cleanName && cleanName.length <= MAX_NAME && !nameTooSmall && !sameTopFace && qrCurrent && confirmed && !sending;

  async function onPrint() {
    setSending(true);
    try {
      await printKeychain({ name: cleanName, qrText: qrText.trim(), colors, confirmed, style });
      toast.success('Sent. The shop Mac will start the printer in about a minute.');
      setConfirmed(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not send the print');
    } finally {
      setSending(false);
    }
  }

  async function onDownload(id: number) {
    try { await downloadKeychainFile(id); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Download failed'); }
  }

  async function onSave() {
    setSaving(true);
    try {
      const { job } = await printKeychain({ name: cleanName, qrText: qrText.trim(), colors, confirmed: false, mode: 'file', style });
      setAwaitingFile(job.id);
      toast.success('Building the file on the shop Mac. It will download in a few seconds.');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not build the file');
    } finally {
      setSaving(false);
    }
  }

  // The file we asked for: download it once it is ready, or stop waiting if it failed.
  useEffect(() => {
    if (awaitingFile == null) return;
    const job = jobs.find((j) => j.id === awaitingFile);
    if (!job) return;
    if (job.has_file && job.status === 'done') {
      setAwaitingFile(null);
      if (!downloaded.current.has(job.id)) { downloaded.current.add(job.id); void onDownload(job.id); }
    } else if (job.status === 'failed' || job.status === 'expired' || job.status === 'cancelled') {
      setAwaitingFile(null);
      toast.error(job.detail ?? 'The file could not be built.');
    }
  }, [jobs, awaitingFile]);

  async function onCancel(id: number) {
    try { await cancelKeychainJob(id); toast.success('Cancelled'); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Could not cancel'); }
    await load();
  }

  async function onLink() {
    try {
      await linkKeychainPrinter(pairingCode);
      toast.success('Linked. It will show as connected within a few seconds.');
      setPairingCode(''); setShowLink(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not link');
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 border-t-4 border-orange-500">
      <div className="max-w-5xl mx-auto px-4 py-8">
        <div className="mb-6">
          <div className="flex items-center justify-between gap-2 mb-1">
            <Link to="/admin" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-black">
              <ArrowLeft className="w-4 h-4" /> Admin
            </Link>
            {/* Printer status, kept small in the corner; tap it for the details and to link a Mac. */}
            <button onClick={() => setShowLink((v) => !v)} aria-expanded={showLink} title={ready.title}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${ready.ok ? 'border-green-300 bg-green-50 text-green-800' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${ready.ok ? 'bg-green-500' : 'bg-amber-500'}`} />
              {ready.short}
            </button>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Printer className="w-6 h-6 text-orange-500" /> Keychain Printer
          </h1>
          <p className="text-sm text-gray-500">Pick a design, set the name, the QR code and the colours, then send it to the 3D printer.</p>
        </div>

        {loadError && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{loadError}</div>
        )}

        {showLink && (
          <div className="mb-6 rounded-lg border border-gray-200 bg-white p-4">
            <div className="flex items-start gap-2 mb-3 pb-3 border-b border-gray-100">
              {ready.ok ? <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5" /> : <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5" />}
              <div>
                <div className="text-sm font-semibold text-gray-900">{ready.title}</div>
                {ready.body && <div className="text-sm text-gray-600">{ready.body}</div>}
              </div>
            </div>
            <div className="text-sm font-semibold text-gray-900 mb-1 flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5" /> {link?.linked ? 'Re-link the shop Mac' : 'Link the shop Mac'}</div>
            <p className="text-sm text-gray-600 mb-3">
              On the Mac that sits on the printer&rsquo;s Wi-Fi, run{' '}
              <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">~/3dprints/keychain-agent/agent.py pair</code>{' '}
              in Terminal and paste the code it prints. Linking a new Mac unlinks the old one.
            </p>
            <div className="flex gap-2">
              <input value={pairingCode} onChange={(e) => setPairingCode(e.target.value)} placeholder="Pairing code"
                className="flex-1 border border-gray-300 rounded-md px-3 py-2 text-sm font-mono" />
              <button onClick={() => void onLink()} disabled={!pairingCode.trim()}
                className="px-4 py-2 rounded-md bg-black text-white text-sm font-semibold disabled:opacity-40">Link</button>
            </div>
          </div>
        )}

        <div className="grid lg:grid-cols-5 gap-6">
          {/* The preview stays on screen while the options scroll: pinned to the
              top on a phone, beside the options on a wide screen. */}
          <div className="lg:col-span-3 sticky top-0 z-10 self-start -mx-4 px-4 py-2 bg-gray-50 lg:mx-0 lg:px-0 lg:py-0 lg:top-4 lg:bg-transparent">
            <div className="rounded-lg border border-gray-200 bg-white p-2 lg:p-4 shadow-sm lg:shadow-none">
              <div className="rounded-md bg-[#bfc3ca] px-3 py-2 lg:p-4">
                <div className="max-w-md mx-auto lg:max-w-none">
                  {isKey ? (
                    <KeyPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
                  ) : isTicket ? (
                    <TicketPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
                  ) : (
                    <>
                      <KeychainPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
                      <div className="mt-1 lg:mt-3 text-[11px] text-gray-700">Edge view</div>
                      <EdgePreview colors={colors} />
                    </>
                  )}
                </div>
              </div>
              <p className="hidden lg:block mt-3 text-xs text-gray-500">
                {styleInfo.size} Screen fonts and colours are close, not exact.
                {qrCurrent && qr && <> QR squares will be {qr.moduleMm} mm wide.</>}
              </p>
            </div>
          </div>

          <div className="lg:col-span-2 rounded-lg border border-gray-200 bg-white p-4 space-y-4">
            <div>
              <div className="block text-sm font-semibold text-gray-900 mb-1">Design</div>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Design">
                {STYLES.map((s) => (
                  <button key={s.key} type="button" role="radio" aria-checked={style === s.key}
                    onClick={() => { if (style !== s.key) { setStyle(s.key); setColors(s.colors); setConfirmed(false); } }}
                    className={`text-left rounded-md border px-3 py-2 ${style === s.key ? 'border-orange-500 ring-1 ring-orange-500 bg-orange-50' : 'border-gray-300 hover:border-gray-400'}`}>
                    <div className="text-sm font-semibold text-gray-900">{s.label}</div>
                    <div className="text-xs text-gray-500">{s.blurb}</div>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor="kc-name" className="block text-sm font-semibold text-gray-900 mb-1">{styleInfo.nameLabel}</label>
              <input id="kc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm uppercase" />
              <div className={`mt-1 text-xs ${cleanName.length > MAX_NAME || nameTooSmall ? 'text-red-600' : 'text-gray-500'}`}>
                {cleanName.length > MAX_NAME
                  ? `Too long by ${cleanName.length - MAX_NAME}.`
                  : nameTooSmall
                    ? 'Too long to engrave clearly. Shorten it, or add a space so it can break onto two lines.'
                    : `Prints in capitals, ${layout.cap.toFixed(1)} mm tall${layout.lines.length === 2 ? ', on two lines' : ''}. ${isKey ? 'Sized to fill the blade, on one line or two.' : thin ? 'Long names go onto two lines.' : 'Long names get a longer bar, then a second line.'}`}
              </div>
            </div>
            <div>
              <label htmlFor="kc-qr" className="block text-sm font-semibold text-gray-900 mb-1">QR code opens</label>
              <input id="kc-qr" value={qrText} onChange={(e) => setQrText(e.target.value)} placeholder="https://…"
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
              <div className={`mt-1 text-xs ${qrError ? 'text-red-600' : 'text-gray-500'}`}>
                {qrError ?? 'A web link, or any short text. Shorter links print as bigger, easier-to-scan squares.'}
              </div>
            </div>

            <div>
              <div className="block text-sm font-semibold text-gray-900 mb-1">Colours</div>
              <div className="space-y-3">
                {BANDS.filter((b) => styleInfo.bands.includes(b.key)).map((b) => (isKey ? { ...b, ...KEY_BAND_LABELS[b.key] } : isTicket ? { ...b, ...TICKET_BAND_LABELS[b.key] } : b)).map((band) => (
                  <div key={band.key}>
                    <div className="text-sm text-gray-800">
                      {band.label}: <span className="font-semibold">{KEYCHAIN_COLORS[colors[band.key]]?.label}</span>
                      <span className="text-xs text-gray-500"> &middot; {band.hint}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label={band.label}>
                      {Object.entries(KEYCHAIN_COLORS).map(([key, c]) => {
                        const on = colors[band.key] === key;
                        return (
                          <button key={key} type="button" role="radio" aria-checked={on} aria-label={c.label} title={c.label}
                            onClick={() => { setColors((cur) => ({ ...cur, [band.key]: key })); setConfirmed(false); }}
                            className={`w-7 h-7 rounded-full border ${on ? 'border-gray-900 ring-2 ring-orange-500 ring-offset-2' : 'border-gray-400 hover:scale-110'} transition`}
                            style={{ backgroundColor: c.hex }} />
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              {sameTopFace ? (
                <div className="mt-2 text-xs text-red-600">The numbers and the face are the same colour, so nothing would show. Pick two different colours.</div>
              ) : qrContrast < 3 ? (
                <div className="mt-2 text-xs text-amber-700">These two colours are close, so phones may struggle to scan the QR code. A dark colour on a light face (or the reverse) scans best.</div>
              ) : null}
              {JSON.stringify(colors) !== JSON.stringify(styleInfo.colors) && (
                <button onClick={() => { setColors(styleInfo.colors); setConfirmed(false); }} className="mt-2 text-xs text-gray-500 hover:text-black underline">Back to the original colours</button>
              )}
            </div>

            <div className="rounded-md bg-gray-50 border border-gray-200 p-3 text-xs text-gray-600">
              <div className="font-semibold text-gray-900 mb-1">This print needs you at the printer</div>
              {stops === 0
                ? `It prints start to finish in ${plan.start}, with no filament changes. About ${styleInfo.minutes} minutes.`
                : thin
                  ? `It starts in ${plan.start} and pauses a few minutes in: drop a 25 mm tap sticker into the round pocket, sticky side down, and press resume (no sticker? just resume).${plan.changes.length ? ` It pauses once more near the end to change to ${plan.changes[0]}.` : ''} About ${styleInfo.minutes} minutes of printing, plus the stops.`
                  : `It starts in ${plan.start}, then pauses ${plan.changes.length === 1 ? 'once' : plan.changes.length === 2 ? 'twice' : 'three times'} for a filament change: ${list(plan.changes)}. Load the colour and press resume on the printer each time. About ${styleInfo.minutes} minutes of printing, plus the changes.`}
            </div>

            <label className="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
              <span>The print bed is clear and {plan.start} filament is loaded.</span>
            </label>

            <button onClick={() => void onPrint()} disabled={!canPrint}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-orange-500 hover:bg-orange-600 text-white font-semibold disabled:opacity-40 disabled:hover:bg-orange-500">
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} Print keychain
            </button>
            <button onClick={() => void onSave()} disabled={!canSave}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-900 font-semibold disabled:opacity-40">
              {saving || awaitingFile != null ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Save file
            </button>
            <div className="text-xs text-gray-500">
              Save file downloads a zip without printing: the print-ready file for the K1 Max, a colour 3MF and the STL{thin ? '' : 's'}.
              {link && !link.online && ' It needs the shop Mac connected, because that is where the file is built.'}
            </div>
            {!canPrint && !sending && (
              <div className="text-xs text-gray-500">
                {active ? 'A keychain is already on its way to the printer.'
                  : !ready.ok ? ready.title + '.'
                  : sameTopFace ? 'Pick two different colours for the numbers and the face.'
                  : !qrCurrent || !cleanName || cleanName.length > MAX_NAME || nameTooSmall ? 'Fix the name and QR code above.'
                  : 'Tick the box once the bed is clear.'}
              </div>
            )}
          </div>
        </div>

        <h2 className="mt-8 mb-2 text-sm font-semibold text-gray-900">Recent prints</h2>
        <div className="rounded-lg border border-gray-200 bg-white divide-y divide-gray-100">
          {jobs.length === 0 && <div className="px-4 py-6 text-sm text-gray-500">Nothing printed from here yet.</div>}
          {jobs.map((j) => (
            <div key={j.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[200px]">
                <div className="text-sm font-semibold text-gray-900">{j.name}{j.style !== '2027' && <span className="font-normal text-gray-500"> &middot; {STYLES.find((s) => s.key === j.style)?.label}</span>}</div>
                <div className="text-xs text-gray-500 break-all">{j.qr_text}</div>
                {j.detail && <div className="text-xs text-gray-600 mt-0.5">{j.detail}</div>}
              </div>
              <div className="text-xs text-gray-500">{new Date(j.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
              <span className={`text-xs font-semibold px-2 py-1 rounded-full ${STATUS[j.status].cls}`}>
                {j.mode === 'file' && j.status === 'done' ? 'File ready' : STATUS[j.status].label}{j.status === 'printing' && j.progress != null ? ` ${j.progress}%` : ''}
              </span>
              {j.has_file && (
                <button onClick={() => void onDownload(j.id)} className="text-xs text-gray-700 hover:text-black inline-flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> File
                </button>
              )}
              {j.status === 'queued' && (
                <button onClick={() => void onCancel(j.id)} className="text-xs text-red-600 hover:text-red-800 inline-flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" /> Cancel
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
