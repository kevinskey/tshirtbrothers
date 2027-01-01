// The keychain designer: the three designs, their live previews, and the
// name / QR / colour fields. Shared by the admin printer page
// (/admin/keychain-printer) and the store product (/thank-you-gift), so a
// customer sees exactly what the shop will print.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeychainQr } from '@/lib/api';
import { KEY_OUTLINE, KEY_ART } from '@/pages/admin/keychainKeyShape';
import { TICKET_OUTLINE, TICKET_ART } from '@/pages/admin/keychainTicketShape';

export const MAX_NAME = 32;
const NAVY = '#1f2a44';

// Keychain face in millimetres — the same numbers the model is built from
// (~/3dprints/keychain-2027-tracker/keychain_rect.py on the shop Mac).
const W = 103, H = 38.1;

// Filament colours on offer — same list the server accepts (KEYCHAIN_COLORS in
// server/lib/keychainQr.js). The keychain prints bottom-up in four bands, one
// filament each, so each band can be its own colour.
export const KEYCHAIN_COLORS: Record<string, { label: string; hex: string }> = {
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
export type Band = 'top' | 'face' | 'middle' | 'back';
export type BandColors = Record<Band, string>;
export const DEFAULT_COLORS: BandColors = { back: 'black', middle: 'white', face: 'beige', top: 'black' };

// The designs. 'sold-key' is a thin key-shaped tag in two colours (the key and
// its lettering) with a 25 mm tap sticker sealed inside; it has no back/middle band.
export type Style = '2027' | 'sold-key' | 'africa-ticket';
export const STYLES: { key: Style; label: string; blurb: string; colors: BandColors; bands: Band[]; size: string; minutes: number; nameLabel: string }[] = [
  { key: '2027', label: '2027 tag', blurb: 'AirTag + tap-disc pockets',
    colors: DEFAULT_COLORS, bands: ['top', 'face', 'middle', 'back'],
    size: 'Actual size 4.06 × 1.5 in, just under half an inch thick. The name is cut through the bar.', minutes: 45, nameLabel: 'Name on the bar' },
  { key: 'sold-key', label: 'Key design', blurb: 'Key with ring loop, tap sticker inside',
    colors: { back: 'gold', middle: 'gold', face: 'gold', top: 'black' }, bands: ['top', 'face'],
    size: 'Actual size 5.4 × 1.8 in (the blade is 0.7 in tall), about an eighth of an inch thick. A 25 mm tap sticker is sealed inside the round head.', minutes: 22, nameLabel: 'Business name' },
  { key: 'africa-ticket', label: 'African ticket', blurb: '2027 up the side, ticket stub QR',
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
const TICKET_NAME = { x0: 24.5, x1: 76, yc: 20, cap1: 8, oneMin: 5, cap2: 6.2, gap: 2.2, capRatio: 0.578 };
const TICKET_FONT = "Herculanum, 'Trattatello', 'Papyrus', fantasy";
const TICKET_QR = { x: 81.25, y: 6.25, w: 27.5 };
// Where the name sits on the key's blade (mm, origin at the head centre) — same as keychain_key.py.
// The name box on the blade, under the teeth (y is down here). The name is sized as big as fits it.
const KEY_NAME = { x0: 27.5, x1: 102.5, y0: -5.15, y1: 7.7, gapRatio: 0.3, fill: 0.97 };
const KEY_QR = { x: -13.75, y: -13.75, w: 27.5 };
const KEY_VIEW = { x: -33, w: 142 };        // left edge (the ring loop) and width of the key's drawings
const THIN_T = 3, RAISED_T = 0.8;           // the thin designs: body thickness and raised lettering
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
export function filamentPlan(c: BandColors): { start: string; changes: string[] } {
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

export interface NameLayout { lines: string[]; cap: number; long: boolean }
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

/** A soft top-light over a flat colour, so the thin designs read as moulded plastic, not a sticker. */
function Sheen({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity={0.3} />
        <stop offset="0.45" stopColor="#fff" stopOpacity={0} />
        <stop offset="1" stopColor="#000" stopOpacity={0.22} />
      </linearGradient>
    </defs>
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
    <svg viewBox={`${KEY_VIEW.x} -26 ${KEY_VIEW.w} 52`} className="w-full h-auto" role="img" aria-label="Key tag preview">
      <Sheen id="kc-sheen-key" />
      <path d={KEY_OUTLINE} transform="translate(0.7 1)" fill="#00000040" fillRule="evenodd" />
      <path d={KEY_OUTLINE} fill={key} stroke="#00000055" strokeWidth={0.25} fillRule="evenodd" />
      <path d={KEY_OUTLINE} fill="url(#kc-sheen-key)" fillRule="evenodd" />
      <path d={KEY_ART} fill={ink} fillRule="evenodd" />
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

/** The African ticket: year and borders from the model, the name in the middle, QR in the stub. */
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
      <Sheen id="kc-sheen-ticket" />
      <path d={TICKET_OUTLINE} fill={face} stroke="#00000055" strokeWidth={0.25} fillRule="evenodd" />
      <path d={TICKET_OUTLINE} fill="url(#kc-sheen-ticket)" fillRule="evenodd" />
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

/** Edge-on view of a thin design: the body, with the raised lettering standing on top. */
function ThinEdge({ colors, x, w, raised }: { colors: BandColors; x: number; w: number; raised: [number, number][] }) {
  return (
    <svg viewBox={`${x} -2.5 ${w} 8`} className="w-full h-auto" role="img" aria-label="Edge view">
      {raised.map(([a, b]) => <rect key={a} x={a} y={-RAISED_T} width={b - a} height={RAISED_T} fill={hexOf(colors.top)} />)}
      <rect x={x + 0.8} y={0} width={w - 1.6} height={THIN_T} rx={0.6} fill={hexOf(colors.face)} stroke="#00000055" strokeWidth={0.2} />
    </svg>
  );
}

/** The back of a thin design: flat, in the body colour (the front, mirrored). */
function ThinBack({ outline, colors, viewBox, mid }: { outline: string; colors: BandColors; viewBox: string; mid: number }) {
  return (
    <svg viewBox={viewBox} className="w-full h-auto" role="img" aria-label="Back view">
      <g transform={`translate(${2 * mid} 0) scale(-1 1)`}>
        <path d={outline} fill={hexOf(colors.face)} stroke="#00000055" strokeWidth={0.25} fillRule="evenodd" />
      </g>
    </svg>
  );
}

/** The back of the 2027 tag: the two press-in lids, AirTag and tap disc. */
function TagBack({ colors }: { colors: BandColors }) {
  const back = hexOf(colors.back);
  const ink = contrast(back, '#ffffff') > 3 ? '#ffffffaa' : '#000000aa';
  const lids = [{ cx: W - 33.1, r: 17.45, label: 'AirTag' }, { cx: W - 83.1, r: 16.5, label: 'Tap disc' }];
  return (
    <svg viewBox={`-2 -2 ${W + 4} ${H + 4}`} className="w-full h-auto" role="img" aria-label="Back view">
      <rect width={W} height={H} rx={3} fill={back} stroke="#555" strokeWidth={0.25} />
      <circle cx={W - HOLE.x} cy={HOLE.y} r={HOLE.r} fill="#8c8f94" stroke="#555" strokeWidth={0.2} />
      {lids.map((l) => (
        <g key={l.label}>
          <circle cx={l.cx} cy={H / 2} r={l.r} fill="none" stroke={ink} strokeWidth={0.5} />
          <text x={l.cx} y={H / 2 + 1.6} textAnchor="middle" fontSize={4.6} fontFamily={NAME_FONT} fill={ink}>{l.label}</text>
        </g>
      ))}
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

export interface KeychainDesignInit { name?: string; qrText?: string; style?: Style; colors?: BandColors }

/** The design being edited, with everything worked out from it. */
export function useKeychainDesign(fetchQr: (text: string) => Promise<KeychainQr>, init: KeychainDesignInit = {}) {
  const [name, setName] = useState(init.name ?? 'TSHIRT BROTHERS');
  const [qrText, setQrText] = useState(init.qrText ?? 'https://tshirtbrothers.com');
  const [qr, setQr] = useState<KeychainQr | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [style, setStyle] = useState<Style>(init.style ?? '2027');
  const [colors, setColors] = useState<BandColors>(init.colors ?? (STYLES.find((s) => s.key === init.style) ?? STYLES[0]!).colors);
  const fetchRef = useRef(fetchQr);
  fetchRef.current = fetchQr;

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
  const sameTopFace = colors.top === colors.face;
  const qrContrast = contrast(hexOf(colors.top), hexOf(colors.face));

  // QR preview follows the typing, a beat behind.
  useEffect(() => {
    const text = qrText.trim();
    if (!text) { setQr(null); setQrError(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      fetchRef.current(text)
        .then((q) => { if (!stale) { setQr(q); setQrError(null); } })
        .catch((err: unknown) => { if (!stale) { setQr(null); setQrError(err instanceof Error ? err.message : 'Could not make the QR code'); } });
    }, 300);
    return () => { stale = true; clearTimeout(t); };
  }, [qrText]);

  const qrCurrent = !!qr && qr.text === qrText.trim();
  const designOk = !!cleanName && cleanName.length <= MAX_NAME && !nameTooSmall && !sameTopFace && qrCurrent;
  /** Switch design; each design starts in its own colours. */
  const pickStyle = (key: Style) => {
    if (key === style) return;
    setStyle(key);
    setColors((STYLES.find((s) => s.key === key) ?? STYLES[0]!).colors);
  };
  /** Replace the whole design, e.g. with a customer's order. */
  const load = (next: { name: string; qrText: string; style: Style; colors: BandColors }) => {
    setName(next.name); setQrText(next.qrText); setStyle(next.style); setColors(next.colors);
  };
  return {
    name, setName, qrText, setQrText, qr, qrError, style, pickStyle, colors, setColors, load,
    cleanName, styleInfo, isKey, isTicket, thin, layout, nameTooSmall, sameTopFace, qrContrast, qrCurrent, designOk,
  };
}
export type KeychainDesign = ReturnType<typeof useKeychainDesign>;

/** The preview card: the keychain on a navy stage. */
export function KeychainStage({ d }: { d: KeychainDesign }) {
  const { qr, colors, styleInfo, isKey, isTicket, layout, qrCurrent } = d;
  const viewLabel = 'mt-0.5 text-center text-[9px] font-bold uppercase tracking-widest text-gray-300';
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-2 lg:p-4 shadow-md">
      <div className="rounded-xl px-3 py-2 lg:p-5" style={{ background: `radial-gradient(ellipse at 50% 35%, #33456e 0%, ${NAVY} 70%)` }}>
        <div className="max-w-md mx-auto lg:max-w-none">
          {isKey ? (
            <KeyPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
          ) : isTicket ? (
            <TicketPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
          ) : (
            <>
              <KeychainPreview qr={qrCurrent ? qr : null} layout={layout} colors={colors} />
            </>
          )}
          {/* The side and the back, small, under the front. */}
          <div className="mt-1.5 lg:mt-3 grid grid-cols-2 gap-3 items-end">
            <div>
              {isKey ? <ThinEdge colors={colors} x={KEY_VIEW.x} w={KEY_VIEW.w} raised={[[-22, 22], [KEY_NAME.x0, KEY_NAME.x1]]} />
                : isTicket ? <ThinEdge colors={colors} x={-2} w={116} raised={[[3, 76], [79, 110.5]]} />
                  : <EdgePreview colors={colors} />}
              <div className={viewLabel}>Edge</div>
            </div>
            <div>
              {isKey ? <ThinBack outline={KEY_OUTLINE} colors={colors} viewBox={`${KEY_VIEW.x} -26 ${KEY_VIEW.w} 52`} mid={KEY_VIEW.x + KEY_VIEW.w / 2} />
                : isTicket ? <ThinBack outline={TICKET_OUTLINE} colors={colors} viewBox="-2 -2 116 44" mid={56} />
                  : <TagBack colors={colors} />}
              <div className={viewLabel}>Back{isKey || isTicket ? ' (plain)' : ''}</div>
            </div>
          </div>
        </div>
      </div>
      <p className="hidden lg:block mt-3 text-xs text-gray-500">
        {styleInfo.size} Screen fonts and colours are close, not exact.
        {qrCurrent && qr && <> QR squares will be {qr.moduleMm} mm wide.</>}
      </p>
    </div>
  );
}

/** Design picker, name, QR link and colours. `styles` limits the designs on offer. */
export function KeychainFields({ d, styles, onTouched }: { d: KeychainDesign; styles?: typeof STYLES; onTouched?: () => void }) {
  const {
    name, setName, qrText, setQrText, qrError, style, pickStyle, colors, setColors,
    cleanName, styleInfo, isKey, isTicket, thin, layout, nameTooSmall, sameTopFace, qrContrast,
  } = d;
  return (
    <>
      <div>
        <div className="block text-xs font-black uppercase tracking-widest mb-1.5 text-[#1f2a44]">Design</div>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Design">
          {(styles ?? STYLES).map((s) => (
            <button key={s.key} type="button" role="radio" aria-checked={style === s.key}
              onClick={() => { if (style !== s.key) { pickStyle(s.key); onTouched?.(); } }}
              className={`text-left rounded-xl border px-3 py-2 transition ${style === s.key ? 'border-orange-500 ring-2 ring-orange-500 bg-orange-50' : 'border-gray-300 hover:border-orange-300'}`}>
              <div className="text-sm font-semibold text-gray-900">{s.label}</div>
              <div className="text-xs text-gray-500">{s.blurb}</div>
            </button>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor="kc-name" className="block text-xs font-black uppercase tracking-widest mb-1.5 text-[#1f2a44]">{styleInfo.nameLabel}</label>
        <input id="kc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
          className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm uppercase focus:border-orange-500 focus:ring-1 focus:ring-orange-500 focus:outline-none" />
        <div className={`mt-1 text-xs ${cleanName.length > MAX_NAME || nameTooSmall ? 'text-red-600' : 'text-gray-500'}`}>
          {cleanName.length > MAX_NAME
            ? `Too long by ${cleanName.length - MAX_NAME}.`
            : nameTooSmall
              ? 'Too long to engrave clearly. Shorten it, or add a space so it can break onto two lines.'
              : `Prints in capitals, ${layout.cap.toFixed(1)} mm tall${layout.lines.length === 2 ? ', on two lines' : ''}. ${isKey ? 'Sized to fill the blade, on one line or two.' : thin ? 'Long names go onto two lines.' : 'Long names get a longer bar, then a second line.'}`}
        </div>
      </div>
      <div>
        <label htmlFor="kc-qr" className="block text-xs font-black uppercase tracking-widest mb-1.5 text-[#1f2a44]">QR code opens</label>
        <input id="kc-qr" value={qrText} onChange={(e) => setQrText(e.target.value)} placeholder="https://…"
          className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 focus:outline-none" />
        <div className={`mt-1 text-xs ${qrError ? 'text-red-600' : 'text-gray-500'}`}>
          {qrError ?? 'A web link, or any short text. Shorter links print as bigger, easier-to-scan squares.'}
        </div>
      </div>

      <div>
        <div className="block text-xs font-black uppercase tracking-widest mb-1.5 text-[#1f2a44]">Colours</div>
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
                      onClick={() => { setColors((cur) => ({ ...cur, [band.key]: key })); onTouched?.(); }}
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
          <button onClick={() => { setColors(styleInfo.colors); onTouched?.(); }} className="mt-2 text-xs text-gray-500 hover:text-black underline">Back to the original colours</button>
        )}
      </div>
    </>
  );
}
