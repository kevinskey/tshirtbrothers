import { useState, useRef, useEffect, useLayoutEffect, useCallback, lazy, Suspense } from 'react';
import { Link, useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAdmin as isAdminUser } from '@/lib/session';
import {
  useFabricRendererFlag,
  LayersPanel,
  useUndoRedo,
  FontPicker,
  TextEffectsPanel,
  CropModal,
  EraserModal,
  DimensionReadout,
  HoldRepeatButton,
} from '@tshirtbrothers/design-studio';
import type { FabricRendererBridgeHandle } from '@tshirtbrothers/design-studio';
import Seo from '@/components/Seo';
import { toast } from 'sonner';
import { measureTextWidthPct, recenteredX } from '@/lib/textMeasure';
import { hapticLight, hapticMedium, hapticSnap, hapticWarn, hapticSuccess } from '@/lib/haptics';
import { imprintAreaFor, imprintRectPct, imprintLabel } from '@/lib/printAreas';
import { logActivityOnce } from '@/lib/activity';
import { generateDesignImage } from '@/services/deepseek';
import { useStoreBrand } from '@/hooks/useStoreBrand';
import { isCgcHost } from '@/cgc/lib/brand';
// Filter definitions, CSS previews, SVG defs, and pixel baking live in the
// shared lib so on-canvas previews and baked print output stay in sync.
import {
  IMAGE_FILTERS,
  imageFilterCss,
  ImageFilterDefs,
  bakeImageFilter,
  type ImageFilterName,
} from '@/lib/imageFilters';

// Lazy-load the bridge so opentype.js + wawoff2 + Fabric stay out of the
// main bundle. The full Fabric chunk only downloads when ?canvas=fabric
// is set in the URL — every other visitor pays nothing for it.
const FabricRendererBridge = lazy(() =>
  import('@tshirtbrothers/design-studio/bridge').then((m) => ({
    default: m.FabricRendererBridge,
  })),
);
import {
  ArrowLeft,
  Upload,
  Type,
  Image,
  Shirt,
  Trash2,
  Search,
  ChevronDown,
  Save,
  X,
  Loader2,
  Move,
  Sparkles,
  Undo2,
  Redo2,
  Square,
  Circle,
  Triangle,
  Minus,
  Star,
  Heart,
  AlignCenter,
  Crop as CropIcon,
  Tag,
  Rotate3d,
} from 'lucide-react';
import Design3DPreview, { tightCrop, wrapShapeFor } from '@/components/Design3DPreview';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface DesignElement {
  id: string;
  // 'shape' added for geometric primitives (rect, circle, triangle, line,
  // star, heart). Reuses `color` for fill, `strokeColor`/`strokeWidth` for
  // outline. shapeType picks which SVG primitive to render.
  type: 'image' | 'text' | 'shape';
  shapeType?: ShapeType;
  // Optional explicit height (% of canvas height). Shapes and images use it
  // for free (non-uniform) corner-drag sizing; an image with height set is
  // stretched to fill the box instead of keeping its natural aspect. Text
  // ignores it — text height derives from fontSize × lineHeight, with
  // vertical stretch expressed via stretchY instead.
  height?: number;
  // Text-only vertical glyph stretch (scaleY multiplier, default 1). Set by
  // free corner-drag so text can be squashed / stretched off its natural
  // aspect. Applied as a CSS transform on the element wrapper.
  stretchY?: number;
  // Which side of the garment this element belongs to. Optional for
  // backwards-compat: any saved design from before this field existed has
  // no side stored, and we treat that as 'front'.
  side?: 'front' | 'back' | 'sleeve' | 'sleeve_left';
  x: number; // percent
  y: number; // percent
  width: number; // percent
  content: string; // text string or image data URL
  fontSize?: number;
  color?: string;
  fontFamily?: string;
  rotation?: number;
  textAlign?: 'left' | 'center' | 'right';
  outline?: boolean;
  textShape?: TextShapeName;
  shapeIntensity?: number; // 0-100
  letterSpacing?: number; // em units
  lineHeight?: number; // multiplier, e.g. 1.2
  wordSpacing?: number; // em units
  borderRadius?: number; // 0-50 percent
  opacity?: number; // 0-1
  filter?: ImageFilterName;
  // 'multiply' blends the element into the product photo so fabric
  // texture — folds, seams, hoodie drawcords — shows through the print.
  blend?: 'normal' | 'multiply';
  // Phase 2 PR #14: text effects (Fabric-only painting; round-trip safe).
  shadow?: { offsetX: number; offsetY: number; blur: number; color: string };
  strokeColor?: string;
  strokeWidth?: number;
  // Shape-only: when explicitly false the fill is treated as 'none' so the
  // user gets a true outline-only shape. Defaults to true (filled).
  fillEnabled?: boolean;
  gradient?: { colorA: string; colorB: string; angle: number };
}

type TextShapeName = 'normal' | 'curve' | 'arch' | 'bridge' | 'valley' | 'pinch' | 'bulge' | 'perspective' | 'pointed' | 'downward' | 'upward' | 'cone' | 'circle' | 'circle-bottom';


const TEXT_SHAPES: { name: TextShapeName; label: string }[] = [
  { name: 'normal', label: 'NORMAL' },
  { name: 'curve', label: 'CURVE' },
  { name: 'arch', label: 'ARCH' },
  { name: 'bridge', label: 'BRIDGE' },
  { name: 'valley', label: 'VALLEY' },
  { name: 'pinch', label: 'PINCH' },
  { name: 'bulge', label: 'BULGE' },
  { name: 'perspective', label: 'PERSPECTIVE' },
  { name: 'pointed', label: 'POINTED' },
  { name: 'downward', label: 'DOWNWARD' },
  { name: 'upward', label: 'UPWARD' },
  { name: 'cone', label: 'CONE' },
  { name: 'circle', label: 'CIRCLE' },
  { name: 'circle-bottom', label: 'CIRCLE ↓' },
];

/* SVG paths for text shapes (viewBox 0 0 200 100) */
function getShapePath(shape: TextShapeName, intensity: number): string {
  const i = intensity / 100; // 0-1
  const d = Math.round(40 * i); // deflection amount
  switch (shape) {
    case 'curve': return `M 10,${50 + d} Q 100,${50 - d * 2} 190,${50 + d}`;
    case 'arch': return `M 10,${50 + d} Q 100,${50 - d * 2} 190,${50 + d}`;
    case 'bridge': return `M 10,${50 - d} Q 60,${50 + d} 100,${50 - d} Q 140,${50 + d} 190,${50 - d}`;
    case 'valley': return `M 10,${50 - d} Q 100,${50 + d * 2} 190,${50 - d}`;
    case 'pinch': return `M 10,${50 + d} Q 60,50 100,${50 + d} Q 140,50 190,${50 + d}`;
    case 'bulge': return `M 10,50 Q 60,${50 - d} 100,50 Q 140,${50 - d} 190,50`;
    case 'perspective': return `M 10,${50 + d} L 190,${50 - d}`;
    case 'pointed': return `M 10,${50 + d} L 100,${50 - d} L 190,${50 + d}`;
    case 'downward': return `M 10,${50 - d} Q 100,${50 + d * 2} 190,${50 - d}`;
    case 'upward': return `M 10,${50 + d} Q 100,${50 - d * 2} 190,${50 + d}`;
    case 'cone': return `M 10,${50 + d} L 100,${50 - d * 1.5} L 190,${50 + d}`;
    case 'circle': {
      const r = 40 + (i * 30);
      return `M 100,${100 - r} A ${r},${r} 0 1,1 99.99,${100 - r}`;
    }
    case 'circle-bottom': {
      const r2 = 40 + (i * 30);
      return `M 100,${100 + r2} A ${r2},${r2} 0 1,0 99.99,${100 + r2}`;
    }
    default: return 'M 10,50 L 190,50';
  }
}

// Text stroke, resolved once for every renderer.
//
// Precedence copied verbatim from hydrateLegacy.convertPlainText: a real
// stroke (strokeColor + strokeWidth) wins, and the legacy `outline` boolean
// keeps its old 1px translucent-black look when the new fields aren't set,
// so designs saved before this round-trip unchanged. Mirroring that rule
// rather than re-deciding it is the point — Fabric paints the saved mockups
// and the production art, and a studio that disagreed with it would show
// customers one thing and print another.
//
// `width` is returned in the same 800-unit reference space as fontSize;
// callers scale it exactly as they scale fontSize.
function resolveTextStroke(el: { outline?: boolean; strokeColor?: string; strokeWidth?: number }):
  { color: string; width: number } | null {
  const useRealStroke =
    typeof el.strokeWidth === 'number' && el.strokeWidth > 0 && !!el.strokeColor;
  if (useRealStroke) return { color: el.strokeColor as string, width: el.strokeWidth as number };
  if (el.outline) return { color: 'rgba(0,0,0,0.5)', width: 1 };
  return null;
}

// Default thickness when the outline is first switched on, as a share of the
// font size. 8% reads as a varsity/collegiate border at jersey sizes without
// closing up the counters on tighter faces.
const DEFAULT_STROKE_RATIO = 0.08;

// Thickness ceiling, as a percentage of font size. Well past a varsity
// border and into heavy cartoon/bubble territory, which is the point — the
// old 20% cap stopped short of looks people actually ask for. Note the
// stroke is centred on the glyph outline with the fill painted over it, so
// the visible border outside the letter is about half this number.
const MAX_STROKE_PCT = 100;

/** Turning the outline on/off. Enabling writes a real stroke rather than the
 *  legacy boolean alone, so the Fabric renderer (which paints the saved
 *  mockup and the production art) and the studio agree on what was asked for. */
function outlineTogglePatch(el: DesignElement): Partial<DesignElement> {
  if (resolveTextStroke(el)) {
    // Clear the legacy flag too, or an old design would keep its 1px shadow
    // after the user explicitly switched the outline off.
    return { outline: false, strokeWidth: 0, strokeColor: undefined };
  }
  return {
    outline: true,
    strokeColor: el.strokeColor ?? defaultStrokeColor(el.color),
    strokeWidth: Math.max(1, Math.round((el.fontSize ?? 24) * DEFAULT_STROKE_RATIO)),
  };
}

/** Black on light text, white on dark — so switching the outline on is
 *  visible straight away rather than painting black onto a dark shirt. */
function defaultStrokeColor(textColor: string | undefined): string {
  const hex = (textColor ?? '#ffffff').replace('#', '');
  if (hex.length !== 6) return '#000000';
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#000000';
  // Rec. 601 luma: cheap, and good enough to answer "is this light or dark".
  return (0.299 * r + 0.587 * g + 0.114 * b) > 140 ? '#000000' : '#ffffff';
}

function ShapedText({ text, shape, intensity, fontSize, color, fontFamily, outline, strokeColor, strokeWidth, letterSpacing, wordSpacing }: {
  text: string; shape: TextShapeName; intensity: number;
  fontSize: number; color: string; fontFamily: string; outline?: boolean;
  strokeColor?: string; strokeWidth?: number;
  letterSpacing?: number; wordSpacing?: number;
}) {
  if (shape === 'normal') return null; // handled by regular span
  // Include spacing in the ID so React re-creates the <textPath> when the
  // spacing changes (some browsers don't re-layout text-on-a-path when
  // letter-spacing is updated in place).
  const pathId = `shape-${shape}-${intensity}-${text.length}-${letterSpacing ?? 0}-${wordSpacing ?? 0}`;
  const path = getShapePath(shape, intensity);
  const isCircle = shape === 'circle' || shape === 'circle-bottom';
  const scaledSize = isCircle ? fontSize * 0.35 : fontSize * 0.5;
  const vb = isCircle ? '0 0 200 200' : '0 0 200 100';
  // Convert em-based spacing to SVG user units. letterSpacing = extra
  // space between every character; wordSpacing = extra space between
  // words (applied to space glyphs on top of letterSpacing).
  const letterDx = (letterSpacing ?? 0) * scaledSize;
  const wordDx = (wordSpacing ?? 0) * scaledSize;
  const textStyle: React.CSSProperties = {};
  const stroke = resolveTextStroke({ outline, strokeColor, strokeWidth });
  if (stroke) {
    textStyle.stroke = stroke.color;
    // Shaped text is drawn at scaledSize rather than fontSize, so the stroke
    // has to be scaled by the same ratio or an arched word would carry a
    // visibly heavier border than the same word set straight.
    textStyle.strokeWidth = stroke.width * (scaledSize / fontSize);
    // Stroke first, fill on top: a centred stroke otherwise eats half its
    // width out of the glyph and thin faces lose their counters.
    textStyle.paintOrder = 'stroke fill';
    textStyle.strokeLinejoin = 'round';
  }
  // Render each character as its own <tspan> with an explicit dx offset —
  // this is the only reliable way to control spacing on text following a
  // path across Chrome, Safari and Firefox (SVG letter-spacing is spotty
  // inside textPath).
  const chars = Array.from(text);
  return (
    <svg viewBox={vb} className="w-full" style={{ overflow: 'visible' }}>
      <defs>
        <path id={pathId} d={path} fill="none" />
      </defs>
      <text
        fill={color}
        fontFamily={fontFamily}
        fontSize={scaledSize}
        fontWeight="700"
        textAnchor="middle"
        style={textStyle}
      >
        <textPath href={`#${pathId}`} startOffset="50%">
          {chars.map((ch, i) => {
            // First character has no leading offset. Subsequent characters
            // get letter spacing, and if the *previous* char was a space we
            // add word spacing on top.
            let dx = 0;
            if (i > 0) {
              dx = letterDx;
              if (chars[i - 1] === ' ') dx += wordDx;
            }
            return (
              <tspan key={i} dx={dx || undefined}>{ch === ' ' ? '\u00A0' : ch}</tspan>
            );
          })}
        </textPath>
      </text>
    </svg>
  );
}

/**
 * SVG primitives for the geometric Shapes feature. All use a 0 0 100 100
 * viewBox so they fill whatever bounding box the parent absolute-div
 * provides — same scaling story as <img w-full> for image elements.
 *
 * Shape paths are defined here once and consumed by the on-canvas SVG
 * renderer below; the handleSaveToLibrary export uses an equivalent
 * Canvas-2D path (kept in sync by hand — small enough that abstracting
 * isn't worth it).
 */
const SHAPE_VIEWBOX_STAR = '50,5 61.3,38.4 96.4,38.4 67.6,60.5 78.5,93.9 50,73.6 21.5,93.9 32.4,60.5 3.6,38.4 38.7,38.4';
const SHAPE_VIEWBOX_TRIANGLE = '50,5 95,95 5,95';
const SHAPE_PATH_HEART = 'M 50,82 C 22,60 5,42 5,28 C 5,12 18,5 30,5 C 38,5 45,9 50,15 C 55,9 62,5 70,5 C 82,5 95,12 95,28 C 95,42 78,60 50,82 Z';

function ShapeSvg({ shape, fill, fillEnabled, stroke, strokeWidth, opacity }: {
  shape: 'rect' | 'circle' | 'triangle' | 'line' | 'star' | 'heart';
  fill: string;
  fillEnabled?: boolean;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
}) {
  const sw = strokeWidth ?? 0;
  const fillProp = (fillEnabled === false || shape === 'line') ? 'none' : fill;
  // Inset the geometry by half the stroke so the outline doesn't get
  // clipped at the SVG edges. Tiny but visible at thicker strokes.
  const inset = sw / 2;
  return (
    <svg
      viewBox="0 0 100 100"
      className="w-full h-full block pointer-events-none"
      style={{ opacity: opacity != null ? opacity : undefined, overflow: 'visible' }}
      preserveAspectRatio="none"
    >
      {shape === 'rect' && (
        <rect x={inset} y={inset} width={100 - sw} height={100 - sw}
          fill={fillProp} stroke={stroke} strokeWidth={sw} />
      )}
      {shape === 'circle' && (
        <circle cx={50} cy={50} r={50 - inset}
          fill={fillProp} stroke={stroke} strokeWidth={sw} />
      )}
      {shape === 'triangle' && (
        <polygon points={SHAPE_VIEWBOX_TRIANGLE}
          fill={fillProp} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
      )}
      {shape === 'line' && (
        <line x1={5} y1={50} x2={95} y2={50}
          stroke={stroke || fill} strokeWidth={sw || 6} strokeLinecap="round" />
      )}
      {shape === 'star' && (
        <polygon points={SHAPE_VIEWBOX_STAR}
          fill={fillProp} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
      )}
      {shape === 'heart' && (
        <path d={SHAPE_PATH_HEART}
          fill={fillProp} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
      )}
    </svg>
  );
}

const FONT_OPTIONS = [
  // Sans-serif
  'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Raleway',
  'Nunito', 'Ubuntu', 'Oswald', 'Rubik', 'Work Sans', 'Quicksand', 'Mulish',
  'Barlow', 'Karla', 'Cabin', 'Exo 2', 'Titillium Web', 'Varela Round',
  'Archivo', 'Outfit', 'Sora', 'DM Sans', 'Space Grotesk', 'Manrope',
  'Plus Jakarta Sans', 'Albert Sans', 'Figtree',
  // Collegiate / varsity block — uniforms and collegiate wear
  'Graduate', 'Jockey One', 'Changa One', 'League Gothic', 'Archivo Black',
  'Sarpanch',
  // Athletic / sports / heavy display — t-shirt staples
  'Bebas Neue', 'Anton', 'Oswald', 'Fjalla One', 'Big Shoulders Display',
  'Squada One', 'Faster One', 'Racing Sans One', 'Saira Condensed',
  'Teko', 'Yanone Kaffeesatz', 'Khand', 'Staatliches', 'Saira Stencil One',
  // Serif
  'Playfair Display', 'Merriweather', 'Lora', 'PT Serif', 'Bitter', 'Libre Baskerville',
  'EB Garamond', 'Crimson Text', 'Cormorant Garamond', 'Spectral', 'Source Serif 4',
  'DM Serif Display', 'Noto Serif', 'Abril Fatface', 'Cinzel',
  'Yeseva One', 'Prata', 'Cardo', 'Old Standard TT',
  // Display / Decorative — popular for apparel
  'Righteous', 'Passion One', 'Bungee', 'Bangers',
  'Fredoka One', 'Lobster', 'Pacifico', 'Permanent Marker', 'Press Start 2P',
  'Russo One', 'Orbitron', 'Audiowide', 'Black Ops One', 'Bungee Shade',
  'Bungee Outline', 'Bungee Inline', 'Bungee Spice',
  'Creepster', 'Fascinate Inline', 'Monoton', 'Sigmar One',
  'Special Elite', 'Titan One', 'Ultra', 'Alfa Slab One', 'Bowlby One',
  'Concert One', 'Knewave', 'Modak', 'Frijole', 'Limelight',
  'Sansita', 'Shrikhand', 'Nosifer', 'Eater', 'Pirata One',
  'Rampart One', 'Codystar',
  // Rubik distressed/textured family — cut/printed-look styles
  'Rubik Mono One', 'Rubik Bubbles', 'Rubik Glitch', 'Rubik Iso',
  'Rubik Vinyl', 'Rubik Marker Hatch', 'Rubik Beastly',
  'Rubik Spray Paint', 'Rubik Wet Paint', 'Rubik Puddles',
  'Rubik Burned', 'Rubik 80s Fade',
  'Rubik Lines', 'Rubik Maze', 'Rubik Pixels',
  // Handwriting / Script
  'Dancing Script', 'Great Vibes', 'Sacramento', 'Satisfy', 'Kalam',
  'Caveat', 'Indie Flower', 'Shadows Into Light', 'Patrick Hand', 'Architects Daughter',
  'Amatic SC', 'Gloria Hallelujah', 'Covered By Your Grace', 'Rock Salt',
  'Kaushan Script', 'Gochi Hand', 'Oleo Script', 'Pinyon Script',
  'Stalemate', 'Henny Penny', 'Yellowtail', 'Allura', 'Tangerine',
  'Marck Script', 'Zeyada', 'Homemade Apple',
  // Gothic / blackletter
  'UnifrakturMaguntia', 'UnifrakturCook', 'MedievalSharp',
  // Monospace / pixel / tech
  'Roboto Mono', 'Source Code Pro', 'Fira Code', 'JetBrains Mono', 'Space Mono', 'DM Mono',
  'VT323', 'Wallpoet',
  // System fallbacks
  'Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Verdana', 'Comic Sans MS',
];

// Track which Google Fonts have been loaded
const loadedFonts = new Set<string>();
const SYSTEM_FONTS = ['Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Verdana', 'Comic Sans MS', 'Inter'];

// Fonts that only ship in a single weight on Google Fonts (display fonts,
// the Rubik distressed family, etc). Requesting :wght@400;700 for these
// makes the CSS API silently 400 the whole request — they need a name-only
// or :wght@400 URL.
const SINGLE_WEIGHT_FONTS = new Set([
  'Bungee Outline', 'Bungee Inline', 'Bungee Spice', 'Bungee Shade',
  'Rubik Mono One', 'Rubik Bubbles', 'Rubik Glitch', 'Rubik Iso',
  'Rubik Vinyl', 'Rubik Marker Hatch', 'Rubik Beastly',
  'Rubik Spray Paint', 'Rubik Wet Paint', 'Rubik Puddles',
  'Rubik Burned', 'Rubik 80s Fade', 'Rubik Lines', 'Rubik Maze', 'Rubik Pixels',
  'Press Start 2P', 'VT323', 'Wallpoet', 'Codystar', 'Modak',
  'Frijole', 'Limelight', 'Shrikhand', 'Nosifer', 'Eater', 'Pirata One',
  'Rampart One', 'Sigmar One', 'Titan One', 'Ultra', 'Bowlby One',
  'Concert One', 'Knewave', 'Faster One', 'Squada One', 'Saira Stencil One',
  'Staatliches', 'Alfa Slab One', 'Russo One', 'Audiowide', 'Black Ops One',
  'Creepster', 'Fascinate Inline', 'Monoton', 'Special Elite',
  'Bangers', 'Fredoka One', 'Lobster', 'Pacifico', 'Permanent Marker',
  'Anton', 'Bebas Neue', 'Righteous', 'Passion One', 'Bungee', 'Racing Sans One',
  'Yeseva One', 'Abril Fatface', 'Sansita',
  'Stalemate', 'Henny Penny', 'Yellowtail', 'Allura', 'Tangerine',
  'Marck Script', 'Zeyada', 'Homemade Apple', 'Great Vibes', 'Sacramento',
  'Satisfy', 'Dancing Script', 'Kaushan Script', 'Gochi Hand', 'Oleo Script',
  'Pinyon Script', 'Indie Flower', 'Shadows Into Light', 'Rock Salt',
  'Amatic SC', 'Gloria Hallelujah', 'Covered By Your Grace',
  'UnifrakturMaguntia', 'UnifrakturCook', 'MedievalSharp',
  'Varela Round', 'Fjalla One', 'DM Serif Display', 'Prata',
  'Patrick Hand', 'Architects Daughter', 'DM Mono',
  // Collegiate / varsity block. (Sarpanch is excluded on purpose — it really
  // does ship 400–900, so it takes the normal :wght@400;700 path.)
  'Graduate', 'Jockey One', 'Changa One', 'League Gothic', 'Archivo Black',
]);

// Fonts whose ONLY weight is 700 — a name-only URL (which defaults to 400)
// 400s just like a wrong wght axis does.
const BOLD_ONLY_FONTS = new Set(['UnifrakturCook']);

function fontFamilySpec(fontName: string): string {
  const family = fontName.replace(/ /g, '+');
  if (BOLD_ONLY_FONTS.has(fontName)) return `family=${family}:wght@700`;
  // Single-weight display fonts: omit the wght axis entirely so the CSS
  // API serves whatever weights the font actually has.
  if (SINGLE_WEIGHT_FONTS.has(fontName)) return `family=${family}`;
  return `family=${family}:wght@400;700`;
}

function googleFontUrl(fontName: string): string {
  return `https://fonts.googleapis.com/css2?${fontFamilySpec(fontName)}&display=swap`;
}

// True when a face for this family is already registered (site fonts, or
// custom fonts injected via @font-face by useCustomFonts). Those don't exist
// on Google Fonts — requesting them there just 400s.
function isFaceRegistered(fontName: string): boolean {
  const want = fontName.toLowerCase();
  for (const face of document.fonts) {
    if (face.family.replace(/['"]/g, '').toLowerCase() === want) return true;
  }
  return false;
}

function loadGoogleFont(fontName: string): Promise<void> {
  if (SYSTEM_FONTS.includes(fontName) || loadedFonts.has(fontName)) return Promise.resolve();
  if (isFaceRegistered(fontName)) {
    loadedFonts.add(fontName);
    return document.fonts.load(`16px "${fontName}"`).then(() => {}, () => {});
  }
  loadedFonts.add(fontName);
  return new Promise<void>((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = googleFontUrl(fontName);
    // CSS-registered faces download lazily — force the fetch so callers'
    // "font is ready" callbacks actually mean the glyphs are renderable.
    link.onload = () => document.fonts.load(`16px "${fontName}"`).then(() => resolve(), () => resolve());
    // A failed stylesheet must not poison the cache — un-mark so a retry
    // (hover or click) gets another shot.
    link.onerror = () => { loadedFonts.delete(fontName); resolve(); };
    document.head.appendChild(link);
  });
}

// Preload a batch of fonts (for the font list preview)
let fontsPreloaded = false;
function preloadAllFonts() {
  if (fontsPreloaded) return;
  fontsPreloaded = true;
  // Google's css2 endpoint 403s very long many-family URLs, and a single
  // invalid family 400s its whole request — chunk the catalog so one bad
  // apple can't blank every preview, and only mark fonts as loaded once
  // their chunk's stylesheet actually arrives.
  const googleFonts = FONT_OPTIONS.filter(f => !SYSTEM_FONTS.includes(f) && !loadedFonts.has(f));
  const CHUNK = 12;
  for (let i = 0; i < googleFonts.length; i += CHUNK) {
    const chunk = googleFonts.slice(i, i + CHUNK);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?${chunk.map(fontFamilySpec).join('&')}&display=swap`;
    link.onload = () => chunk.forEach(f => loadedFonts.add(f));
    document.head.appendChild(link);
  }
}

interface ProductColor {
  name: string;
  hex: string;
  /** S&S fabric swatch photo — the only color imagery some styles have. */
  swatch?: string | null;
  image?: string;
  backImage?: string;
  sideImage?: string;
}

interface Product {
  ss_id: string;
  name: string;
  brand: string;
  image_url: string;
  back_image_url?: string;
  colors: ProductColor[];
  category: string;
  /** Physical size parsed from the name (JDS awards/engraving items). */
  est_width_in?: number | null;
  est_height_in?: number | null;
}

type ToolName = 'upload' | 'text' | 'art' | 'shapes' | 'products' | 'details' | 'names' | 'ai' | null;
// Geometric shape types renderable as SVG inside a positioned div.
type ShapeType = 'rect' | 'circle' | 'triangle' | 'line' | 'star' | 'heart';
type ViewName = 'front' | 'back' | 'sleeve' | 'sleeve_left';
// Which corner handle a resize drag started from. The grabbed corner
// follows the pointer and the opposite corner stays pinned, so the sign of
// each delta — and whether the origin moves — depends on this.
// Editing aids drawn on the design surface — the typical-print-area box
// and the JDS decorable-zone hint. They exist for the person editing and
// must never bake into a captured PNG: these captures become the mockup we
// email for approval, the saved-design thumbnail, and the art the press
// works from. Every html2canvas call on the surface filters through this.
//
// The zone hint was already leaking into those captures before the print
// area existed — only the 3D-preview path filtered it.
function isGuideOverlay(el: Element): boolean {
  return el instanceof HTMLElement && ('printArea' in el.dataset || 'zoneHint' in el.dataset);
}

const RESIZE_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
type ResizeCorner = (typeof RESIZE_CORNERS)[number];
const CORNER_CURSOR: Record<ResizeCorner, string> = {
  'top-left': 'cursor-nwse-resize',
  'top-right': 'cursor-nesw-resize',
  'bottom-left': 'cursor-nesw-resize',
  'bottom-right': 'cursor-nwse-resize',
};

// Default product when none is passed via ?product=. Gildan Softstyle
// (S&S style 32) — the shop's most popular blank and the featured pin
// on the catalog. Combined with the auto-pick-black effect below, this
// gives customers a black Softstyle as the studio's starting canvas.
const DEFAULT_PRODUCT_SSID = '32';

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

const STORE_ADMIN_STORAGE_KEY = (slug: string) => `tsb_gsa_${slug}`;

/**
 * Why a save actually failed, in words the person at the screen can act on.
 *
 * "mockup save failed: mockup save failed" told Doc nothing — the real cause
 * (a payload over the body limit) was visible only in the server log.
 */
async function saveFailureReason(res: Response): Promise<string> {
  if (res.status === 413) {
    return 'the mockup is too large to upload — try fewer print locations or a smaller image';
  }
  try {
    const body = await res.clone().json();
    if (body?.error) return String(body.error);
  } catch {
    // Not JSON — nginx and proxy errors come back as HTML.
  }
  const text = await res.clone().text().catch(() => '');
  if (/entity too large/i.test(text)) {
    return 'the mockup is too large to upload — try fewer print locations or a smaller image';
  }
  if (res.status === 401 || res.status === 403) return 'your admin session expired — sign in again';
  return `server returned ${res.status}`;
}

export default function DesignStudioPage() {
  useEffect(() => { logActivityOnce('design_studio_open'); }, []);
  const [searchParams] = useSearchParams();
  // Franchise-store whitelabel context. When ?store=<slug> is on the URL
  // (e.g., launched from a GleeWorld tenant's admin), swap the logo /
  // brand name / back-URL to match the store. Falls back to TSB chrome
  // when absent or when the brand fetch fails.
  const { brand: storeBrand } = useStoreBrand();
  // Custom Gift Club mode (?store=cgc or a CGC hostname) — reshapes the
  // product picker (gifts first), the default product, and the exit CTA.
  const cgcMode = storeBrand?.slug === 'cgc';
  const storeSlugParam = searchParams.get('store') || null;
  const [storeAdminSession, setStoreAdminSession] = useState<{
    token: string;
    slug: string;
    email: string;
    name: string | null;
    role: string;
  } | null>(() => {
    if (!storeSlugParam) return null;
    const raw = localStorage.getItem(STORE_ADMIN_STORAGE_KEY(storeSlugParam));
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  });
  const [ssoBusy, setSsoBusy] = useState(false);
  // GleeWorld SSO handoff: ?gwsso=<jwt> lets a signed-in tenant admin
  // drop into the branded studio without an email code. Same pattern as
  // GroupStoreAdminPage: exchange, store, strip.
  useEffect(() => {
    const url = new URL(window.location.href);
    const gwsso = url.searchParams.get('gwsso');
    if (!gwsso || !storeSlugParam) return;
    let cancelled = false;
    setSsoBusy(true);
    (async () => {
      try {
        const res = await fetch('/api/group-store-admin/sso-exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: gwsso }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `SSO failed (${res.status})`);
        if (cancelled) return;
        const session = {
          token: data.token,
          slug: data.store?.slug ?? storeSlugParam,
          email: data.admin?.email ?? '',
          name: data.admin?.name ?? null,
          role: data.admin?.role ?? 'owner',
        };
        localStorage.setItem(STORE_ADMIN_STORAGE_KEY(storeSlugParam), JSON.stringify(session));
        setStoreAdminSession(session);
      } catch (err) {
        if (!cancelled) toast.error(`One-click sign-in failed: ${err instanceof Error ? err.message : 'unknown'}`);
      } finally {
        url.searchParams.delete('gwsso');
        window.history.replaceState({}, '', url.pathname + (url.search || '') + url.hash);
        if (!cancelled) setSsoBusy(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const whitelabelBackUrl = searchParams.get('back') || storeBrand?.brand_json.back_url || null;
  const initialProductId = searchParams.get('product') || '';
  // When set, the studio is acting as the mockup editor for an admin invoice.
  // Shows a "Save Mockup to Invoice" CTA that renders front + (optional) back
  // composites, attaches them to a mockup row tied to the invoice, then
  // navigates back to the admin invoice editor.
  const attachToInvoiceId = searchParams.get('attachToInvoice') || '';
  // When set, the studio is building the approval mockup for an admin
  // quote. Hydrates the quote's uploaded artwork + quoted product on
  // mount; "Save Mockup to Quote" creates a quote-linked mockup row,
  // stamps its composite onto the quote, and returns to the quote modal.
  const attachToQuoteId = searchParams.get('attachToQuote') || '';
  // '&extraMockup=1' => this new mockup should be APPENDED to the invoice's
  // (or quote's) extra_mockups instead of replacing its primary mockup.
  const attachAsExtraMockup = searchParams.get('extraMockup') === '1';
  // When set, the studio is acting as the editor for an existing mockup row.
  // Hydrates product / canvas dims / elements from the mockup on mount and
  // saves back via PATCH instead of POST.
  const editMockupId = searchParams.get('editMockup') || '';
  // When set (no edit/attach context), saving creates a brand-new mockup
  // row via the same screenshot flow used elsewhere.
  const newMockupMode = searchParams.get('newMockup') === '1';
  // NO auth gate on entry.
  //
  // This used to redirect every signed-out visitor straight to
  // /auth?reason=design before a single pixel was drawn — so somebody who
  // tapped "Design Studio" met a six-field signup form (name, email,
  // company website, phone, password, confirm password) instead of the tool
  // that is the best reason to choose this shop over a national printer.
  //
  // Design first, ask later: the account is needed to SAVE, not to try. When
  // a save needs an identity, requireAuthForSave() stashes the work and
  // sends them to /auth, and the stash is restored on the way back so
  // nothing is lost in the round trip.
  const authNav = useNavigate();



  const location = useLocation();
  // `elements` widened to DesignElement[] | object — a row saved through
  // the Fabric renderer arrives as an object with `schemaVersion: 2`.
  const loadState = location.state as { loadDesign?: boolean; designId?: number; designName?: string; elements?: DesignElement[] | { schemaVersion?: number; [key: string]: unknown }; colorIndex?: number; backTo?: string; canvasInches?: number; canvasInchesH?: number; refreshThumbnail?: boolean } | null;

  // --- Core state ---
  const navigate = useNavigate();
  // Used to invalidate the admin mockups list whenever we POST/PATCH a
  // mockup from here — otherwise React Query keeps serving the pre-save
  // cache and the new (or freshly edited) row doesn't appear until the
  // admin clicks Re-render (which incidentally invalidates the cache).
  const studioQueryClient = useQueryClient();
  // Welcome panel is gone — the left rail (Upload, Add Text, Add Art,
  // Shapes, AI Design, Change Color, Change Products) covers every option
  // it offered, so showing both at once was pure redundancy. The state
  // sticks around as a no-op so existing setShowWelcome(false) calls
  // don't have to be unwound.
  const [showWelcome, setShowWelcome] = useState(false);
  // No tool is auto-activated on load — the user picks one from the
  // left rail (or the mobile bottom toolbar) when they're ready. This
  // keeps the canvas/product the first thing they see.
  const [activeTool, setActiveTool] = useState<ToolName>(null);
  // AI Design panel state — bare prompt → image, no chat persona.
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  // Shapes panel — settings applied to the *next* shape the user drops.
  // 'outline' renders fill=none, stroke=shapeColor at shapeStrokeWidth%
  // of the SVG viewBox. 'fill' renders fill=shapeColor with no stroke.
  const [shapeFillMode, setShapeFillMode] = useState<'fill' | 'outline'>('fill');
  const [shapeColor, setShapeColor] = useState<string>('#111827');
  const [shapeStrokeWidth, setShapeStrokeWidth] = useState<number>(4);

  // Tracks the iOS / Android soft-keyboard height. fixed-position elements
  // are anchored to the layout viewport, so without this the bottom Add-Text
  // panel sits *behind* the open keyboard. We measure how much shorter the
  // visual viewport is than the layout viewport and lift the panel by that
  // amount.
  const [kbInset, setKbInset] = useState(0);
  // Track the actual *visual* viewport width so we can pin the mobile
  // tool-panel to it. document.documentElement.clientWidth returns the
  // layout viewport, which on iOS Chrome can be wider than what's
  // actually visible — that's why even a JS-set width was leaking past
  // the right edge.
  const [vpWidth, setVpWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    return window.visualViewport?.width ?? document.documentElement.clientWidth;
  });
  useEffect(() => {
    const vv = window.visualViewport;
    const update = () => {
      setVpWidth(vv?.width ?? document.documentElement.clientWidth);
      if (!vv) return;
      const inset = window.innerHeight - vv.height - vv.offsetTop;
      setKbInset(inset > 80 ? inset : 0);
    };
    update();
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, []);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  // "Make this sample yours" — JDS supplier photos ship with sample
  // engravings. The panel asks for replacement text and AI-rerenders the
  // sample with it (POST /api/design/personalize-sample), swapping the
  // product photo on the canvas. jdsOriginalImageRef remembers the real
  // supplier photo so the customer can restore it.
  const [sampleSwap, setSampleSwap] = useState({ open: false, text: '', busy: false, error: '' });
  const jdsOriginalImageRef = useRef<string | null>(null);
  const [selectedColorIdx, setSelectedColorIdx] = useState(loadState?.colorIndex || 0);
  const [userPickedColor, setUserPickedColor] = useState(!!loadState?.colorIndex);
  const [currentView, setCurrentView] = useState<ViewName>('front');
  // Closed by default — customer opens it from the "Sides" button on the
  // left rail (or the bottom nav on mobile) when they want to switch
  // between front / back / sleeve.
  const [viewSwitcherOpen, setViewSwitcherOpen] = useState(false);
  const [designElements, setDesignElements] = useState<DesignElement[]>(
    Array.isArray(loadState?.elements) ? (loadState!.elements as DesignElement[]) : [],
  );
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [designName, setDesignName] = useState(loadState?.designName || 'Untitled design');
  const [isEditingName, setIsEditingName] = useState(false);
  const [savedDesignId, setSavedDesignId] = useState<number | null>(loadState?.designId ?? null);
  const [isSaving, setIsSaving] = useState(false);
  // First-visit mobile coach card — three-step "how this works" pointer.
  // Dismissing sets a localStorage flag so it never shows again; desktop
  // never sees it (rendered md:hidden below).
  const [showMobileCoach, setShowMobileCoach] = useState<boolean>(() => {
    try {
      return !localStorage.getItem('tsb_studio_coach_v1');
    } catch {
      return false;
    }
  });

  // Per-design print-area W × H in inches. Default 12 × 12. Hydrated from
  // loadState if a saved design was opened. Drives the DimensionReadout,
  // text-size-in-inches conversions, and the canvas's CSS aspect ratio.
  const [canvasInches, setCanvasInches] = useState<number>(
    typeof loadState?.canvasInches === 'number' && loadState.canvasInches > 0
      ? loadState.canvasInches
      : 12,
  );
  const [canvasInchesH, setCanvasInchesH] = useState<number>(
    typeof loadState?.canvasInchesH === 'number' && loadState.canvasInchesH > 0
      ? loadState.canvasInchesH
      : 12,
  );

  // What has to survive the sign-in round trip. Deliberately small: the
  // elements, the blank, and the canvas size. Anything derived is recomputed
  // on load, and keeping it small matters because localStorage is ~5MB and a
  // design's base64 artwork is already most of that.
  const STUDIO_STASH_KEY = 'tsb_studio_stash_v1';

  const requireAuthForSave = useCallback((reason = 'design') => {
    try {
      localStorage.setItem(STUDIO_STASH_KEY, JSON.stringify({
        at: Date.now(),
        designElements,
        productSsId: selectedProduct?.ss_id ?? null,
        canvasInches,
        canvasInchesH,
      }));
    } catch (err) {
      // A quota failure must not block sign-in — they just lose the restore.
      console.warn('[studio] could not stash design before auth:', err);
    }
    authNav('/auth?redirect=' + encodeURIComponent(window.location.pathname + window.location.search)
      + '&reason=' + encodeURIComponent(reason));
  }, [authNav, designElements, selectedProduct, canvasInches, canvasInchesH]);

  // Restore after sign-in. Only when we arrive signed in with an empty
  // canvas and no explicit load, so it can never clobber real work or a
  // design opened from the library. One hour, because a week-old stash
  // reappearing under someone is worse than losing it.
  const stashRestored = useRef(false);
  useEffect(() => {
    if (stashRestored.current || ssoBusy) return;
    const signedIn = !!localStorage.getItem('tsb_token') || !!storeAdminSession;
    if (!signedIn) return;
    const raw = localStorage.getItem(STUDIO_STASH_KEY);
    if (!raw) return;
    stashRestored.current = true;
    localStorage.removeItem(STUDIO_STASH_KEY);
    try {
      const stash = JSON.parse(raw);
      if (!stash?.designElements?.length) return;
      if (Date.now() - Number(stash.at || 0) > 60 * 60 * 1000) return;
      if (designElements.length > 0) return;
      setDesignElements(stash.designElements);
      if (stash.canvasInches) setCanvasInches(stash.canvasInches);
      if (stash.canvasInchesH) setCanvasInchesH(stash.canvasInchesH);
    } catch (err) {
      console.warn('[studio] could not restore stashed design:', err);
    }
    // designElements intentionally omitted: this must run once on arrival,
    // not every time the canvas changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ssoBusy, storeAdminSession]);

  // ── Product-area detection (JDS awards / engraving items) ─────────
  // Single-photo products sit on white; scanning the photo for non-white
  // pixels yields the item's bounding box. That box (fractions of the
  // photo) drives a dashed decorable-area hint, scales default text to
  // the item instead of the whole photo, and — when the product name
  // carries physical dimensions — calibrates the inch ruler so the Size
  // stepper speaks true inches.
  // imgZone: fractions of the PHOTO. productZone: fractions of the design
  // SURFACE (the photo renders object-contain, so the two differ whenever
  // the photo's aspect doesn't match the surface box — same letterbox math
  // the capture path uses).
  const [imgZone, setImgZone] = useState<{ x: number; y: number; w: number; h: number; imgW: number; imgH: number } | null>(null);
  const [productZone, setProductZone] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const isJdsProduct = !!selectedProduct?.ss_id?.startsWith('jds:');
  useEffect(() => {
    setImgZone(null);
    setProductZone(null);
    if (!isJdsProduct || !selectedProduct?.image_url) return;
    let cancelled = false;
    // window.Image — the bare name collides with lucide's Image icon.
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      try {
        const scale = Math.min(1, 300 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let py = 0; py < h; py++) {
          for (let px = 0; px < w; px++) {
            const i = (py * w + px) * 4;
            if ((data[i + 3] ?? 0) < 16) continue; // transparent
            if ((data[i] ?? 0) > 244 && (data[i + 1] ?? 0) > 244 && (data[i + 2] ?? 0) > 244) continue; // near-white bg
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
          }
        }
        if (maxX <= minX || maxY <= minY) return;
        const pad = 0.02;
        setImgZone({
          x: Math.max(0, minX / w - pad),
          y: Math.max(0, minY / h - pad),
          w: Math.min(1, (maxX - minX) / w + pad * 2),
          h: Math.min(1, (maxY - minY) / h + pad * 2),
          imgW: img.naturalWidth,
          imgH: img.naturalHeight,
        });
      } catch { /* tainted canvas / decode failure — no zone, no harm */ }
    };
    img.src = `/api/products/image-proxy?url=${encodeURIComponent(selectedProduct.image_url)}`;
    return () => { cancelled = true; };
  }, [isJdsProduct, selectedProduct?.image_url]);

  // Calibrate physical size: the photo's real width = product width ÷ the
  // fraction of the photo the product occupies. Only when the name gave
  // us dimensions.
  useEffect(() => {
    if (!isJdsProduct || !productZone) return;
    const wIn = selectedProduct?.est_width_in;
    const hIn = selectedProduct?.est_height_in;
    if (wIn && wIn > 0 && productZone.w > 0.05) {
      setCanvasInches(Math.min(60, Math.max(0.5, wIn / productZone.w)));
    }
    if (hIn && hIn > 0 && productZone.h > 0.05) {
      setCanvasInchesH(Math.min(60, Math.max(0.5, hIn / productZone.h)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isJdsProduct, productZone]);

  // Different product → forget the previous product's original photo.
  // Layout effect so blankHold is set BEFORE the browser paints the new
  // product — otherwise the decorated supplier photo flashes for a frame
  // before the cached blank swaps in.
  useLayoutEffect(() => {
    jdsOriginalImageRef.current = null;
    setSampleSwap({ open: false, text: '', busy: false, error: '' });
    setBlankPhoto({ busy: false, error: '' });
    setBlankHold(cgcMode && !!selectedProduct?.ss_id?.startsWith('jds:'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct?.ss_id]);

  // ── Blank product photos ──────────────────────────────────────────
  // JDS supplier photos come decorated with sample engravings; a customer
  // designing their own artwork wants the blank. The server strips the
  // decoration with AI once per SKU (cached at cgc/blanks/<sku>.png).
  const [blankPhoto, setBlankPhoto] = useState({ busy: false, error: '' });
  const [photoActionsOpen, setPhotoActionsOpen] = useState(false);
  // Holds the canvas photo hidden while the blank cache-check is in
  // flight (CGC mode, JDS products) so the decorated supplier shot never
  // blinks in ahead of the blank. Set pre-paint in the layout effect above.
  const [blankHold, setBlankHold] = useState(false);

  // In CGC mode, auto-apply an already-generated blank the moment a JDS
  // product loads — cache-check only, never triggers a generation.
  useEffect(() => {
    if (!cgcMode || !isJdsProduct) return;
    const ssid = selectedProduct?.ss_id;
    if (!ssid) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/design/blank-photo/${encodeURIComponent(ssid.slice(4))}`);
        if (cancelled) return;
        if (r.ok) {
          const { url } = await r.json();
          if (url && !cancelled && !jdsOriginalImageRef.current) {
            jdsOriginalImageRef.current = selectedProduct?.image_url ?? null;
            setSelectedProduct((prev) => (prev ? { ...prev, image_url: url } : prev));
          }
        }
      } catch { /* no blank yet — the button offers to generate one */ }
      if (!cancelled) setBlankHold(false);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cgcMode, isJdsProduct, selectedProduct?.ss_id]);

  const applyBlankPhoto = async () => {
    const ssid = selectedProduct?.ss_id;
    if (!ssid?.startsWith('jds:') || blankPhoto.busy) return;
    setBlankPhoto({ busy: true, error: '' });
    try {
      const res = await fetch('/api/design/blank-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku: ssid.slice(4) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Generation failed — try again');
      if (!jdsOriginalImageRef.current) jdsOriginalImageRef.current = selectedProduct?.image_url ?? null;
      setSelectedProduct((prev) => (prev ? { ...prev, image_url: data.url } : prev));
      setBlankPhoto({ busy: false, error: '' });
    } catch (err) {
      setBlankPhoto({
        busy: false,
        error: err instanceof Error ? err.message : 'Generation failed — try again',
      });
    }
  };

  const personalizeSample = async () => {
    const text = sampleSwap.text.trim();
    const sourceImage = jdsOriginalImageRef.current || selectedProduct?.image_url;
    if (!sourceImage || !text) return;
    setSampleSwap((s) => ({ ...s, busy: true, error: '' }));
    try {
      const res = await fetch('/api/design/personalize-sample', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl: sourceImage, text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Generation failed — try again');
      if (!jdsOriginalImageRef.current) jdsOriginalImageRef.current = selectedProduct?.image_url ?? null;
      setSelectedProduct((prev) => (prev ? { ...prev, image_url: data.url } : prev));
      setSampleSwap((s) => ({ ...s, open: false, busy: false }));
    } catch (err) {
      setSampleSwap((s) => ({
        ...s, busy: false,
        error: err instanceof Error ? err.message : 'Generation failed — try again',
      }));
    }
  };

  const restoreSampleImage = () => {
    const original = jdsOriginalImageRef.current;
    if (!original) return;
    jdsOriginalImageRef.current = null;
    setSelectedProduct((prev) => (prev ? { ...prev, image_url: original } : prev));
  };

  // Display zoom — multiplier on the canvas surface's width. 1.0 = fit
  // viewport (the legacy responsive behavior). > 1 makes the canvas
  // overflow the main, which has overflow-auto so horizontal + vertical
  // scrollbars appear. UX-only: doesn't change saved coords or print
  // size, just the on-screen working area.
  // Everyone opens at fit. Phones briefly defaulted to 1.25x, but that
  // crops ~12% off each canvas edge behind a swipe nothing advertises,
  // and pins the size badge offscreen-left — opening at fit shows the
  // whole print area; + / pinch is still there for close work.
  const [canvasZoom, setCanvasZoom] = useState<number>(1);
  // Conversion factor: legacy fontSize is in 800-px reference units, where
  // the full canvas width = 800px. canvas_inches inches map to those 800
  // units, so 1 inch = 800 / canvasInches reference units.
  const fontInchesPerUnit = canvasInches / 800;
  const fontUnitsPerInch = 800 / canvasInches;
  const fontSizeInches = (px: number) => px * fontInchesPerUnit;
  const inchesToFontSize = (inches: number) => Math.max(1, Math.round(inches * fontUnitsPerInch));

  // ─── Fabric renderer toggle ────────────────────────────────────────────
  // ?canvas=fabric on the URL turns on the new renderer. Existence-only flag —
  // see useFabricRendererFlag for the policy. The bridge ref exposes the
  // imperative handle (exportPNG, getDesignJSON) for save handlers.
  const useFabricRenderer = useFabricRendererFlag();
  const fabricBridgeRef = useRef<FabricRendererBridgeHandle | null>(null);

  // ─── Baked image filters ───────────────────────────────────────────────
  // html2canvas ignores the CSS `filter` property, so a filter shown via
  // CSS/SVG would silently vanish from every capture (mockups, art-library
  // saves, and the graphic PNGs vendors print from). Instead we bake each
  // filtered image to real pixels (bakeImageFilter) and render the baked
  // bitmap in the DOM — preview, mockup, and print file are then the same
  // pixels. Cache is keyed on content+filter; the CSS/SVG preview covers
  // the brief in-flight window. Capture paths call ensureImageFiltersBaked
  // so they never race an unfinished bake.
  const bakedFiltersRef = useRef<Map<string, { promise: Promise<string | null>; url: string | null }>>(new Map());
  const [, setBakeTick] = useState(0);
  const bakedSrcFor = (el: DesignElement): string | null => {
    if (el.type !== 'image' || !el.filter || el.filter === 'none' || !el.content) return null;
    return bakedFiltersRef.current.get(`${el.filter}::${el.content}`)?.url ?? null;
  };
  const kickPendingBakes = useCallback(() => {
    const map = bakedFiltersRef.current;
    for (const el of designElements) {
      if (el.type !== 'image' || !el.filter || el.filter === 'none' || !el.content) continue;
      const key = `${el.filter}::${el.content}`;
      if (map.has(key)) continue;
      // Bound the cache — toggling filters on large uploads accumulates
      // sizeable data URLs. Map preserves insertion order, so evict oldest.
      while (map.size >= 24) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      const entry = { promise: bakeImageFilter(el.content, el.filter), url: null as string | null };
      map.set(key, entry);
      entry.promise.then((url) => {
        entry.url = url;
        setBakeTick((t) => t + 1);
      });
    }
  }, [designElements]);
  useEffect(() => { kickPendingBakes(); }, [kickPendingBakes]);
  async function ensureImageFiltersBaked(): Promise<void> {
    kickPendingBakes();
    await Promise.all([...bakedFiltersRef.current.values()].map((e) => e.promise));
  }

  // ─── Undo / redo (Phase 2 PR #11) ──────────────────────────────────────
  // Auto-snapshot designElements via a useEffect below. Stack is shared
  // across renderer modes — undo is part of the surrounding page, not
  // gated on ?canvas=fabric. (Fabric users will use it more because they
  // can see what's happening, but legacy users get the keyboard shortcuts
  // too.)
  const undoRedo = useUndoRedo<DesignElement[]>(designElements);

  // Auto-snapshot every change to designElements onto the undo stack.
  // Skipped during replay — undo() / redo() set isReplaying.current = true,
  // call setDesignElements, then we land here, see the flag, and don't
  // re-push (which would erase the redo history).
  useEffect(() => {
    if (undoRedo.isReplaying.current) {
      undoRedo.isReplaying.current = false;
      return;
    }
    undoRedo.push(designElements);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designElements]);

  // Keyboard shortcuts: Cmd/Ctrl+Z = undo, Cmd/Ctrl+Shift+Z = redo. Don't
  // intercept while typing in an input (font name, design name field, etc.).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key !== 'z' && e.key !== 'Z') return;
      e.preventDefault();
      const snapshot = e.shiftKey ? undoRedo.redo() : undoRedo.undo();
      if (snapshot !== null) {
        undoRedo.isReplaying.current = true;
        setDesignElements(snapshot);
        setSelectedElementId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undoRedo]);

  // Captured at first load when loadState.elements is a v1 array. Persists
  // for the page session so the save handler can ship it as the sidecar
  // (elements_legacy) the first time we overwrite the row with v2.
  const [originalLegacyPayload] = useState<DesignElement[] | null>(() =>
    Array.isArray(loadState?.elements) ? (loadState!.elements as DesignElement[]) : null,
  );
  // Detect "this row is already v2" — a legacy-mode user trying to open a
  // design previously saved through Fabric mode. Show the cross-over guard
  // instead of attempting to render.
  const incomingIsV2 =
    !!loadState?.elements &&
    !Array.isArray(loadState.elements) &&
    (loadState.elements as { schemaVersion?: number }).schemaVersion === 2;

  // Admin "Save to Art Library" — composes whatever elements are currently
  // on the front side into a transparent PNG and uploads it as a design
  // asset (no product needed). Visible only when an admin Bearer token is
  // present in localStorage (customers use cookie auth, not tsb_token).
  const [librarySaveOpen, setLibrarySaveOpen] = useState(false);
  // Set when admin chose 'Blank Canvas' from the welcome panel. Suppresses
  // the customer-facing 'Select a product to start designing' empty state.
  // blankCanvasMode was toggled from the now-removed welcome panel's
  // admin-only "Blank" button. The state stays in place (always false)
  // so the existing conditional render keeps working — the entry point
  // can be re-added to the left rail if needed.
  const [blankCanvasMode] = useState(false);
  const [librarySaveName, setLibrarySaveName] = useState('');
  const [librarySaveCategory, setLibrarySaveCategory] = useState('general');
  const [librarySaving, setLibrarySaving] = useState(false);
  // Staff, not merely signed in. This used to be `!!localStorage.tsb_token`,
  // which handed every logged-in customer the Customer Graphics panel and sent
  // them on a pointless fetch of /api/quotes.
  const [isAdmin] = useState(() => isAdminUser());

  // Art Library + customer quote graphics as placeable sources in the
  // Upload panel (library is public TSB art; customer graphics admin-only).
  const [artLibQ, setArtLibQ] = useState('');
  const [artLib, setArtLib] = useState<{ id: number; name: string; image_url: string }[]>([]);
  const [custGfx, setCustGfx] = useState<{ key: string; name: string; url: string }[]>([]);
  const [custGfxQ, setCustGfxQ] = useState('');
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/design/art-library?limit=30${artLibQ.trim() ? `&q=${encodeURIComponent(artLibQ.trim())}` : ''}`);
        if (r.ok) {
          const d = await r.json();
          setArtLib(d.designs || d || []);
        }
      } catch { /* optional */ }
    }, 300);
    return () => clearTimeout(t);
  }, [artLibQ]);
  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      try {
        const r = await fetch('/api/quotes', { headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` } });
        if (!r.ok) return;
        const data = await r.json();
        const quotes = Array.isArray(data) ? data : data.quotes || [];
        const out: { key: string; name: string; url: string }[] = [];
        for (const q of quotes) {
          const files = [...new Set([q.design_url, ...(Array.isArray(q.extra_design_urls) ? q.extra_design_urls : []), ...(Array.isArray(q.source_upload_urls) ? q.source_upload_urls : [])]
            .filter((u: unknown): u is string => typeof u === 'string' && u.length > 0))];
          files.forEach((url, i) => out.push({ key: `${q.id}:${i}`, name: `${q.customer_name || 'Quote #' + q.id}${files.length > 1 ? ` (${i + 1})` : ''}`, url }));
        }
        setCustGfx(out.slice(0, 120));
      } catch { /* optional */ }
    })();
  }, [isAdmin]);



  async function handleSaveToLibrary() {
    if (!librarySaveName.trim() || librarySaving) return;
    const front = designElements.filter(el => (el.side ?? 'front') === 'front');
    if (front.length === 0) { toast.error('Place at least one text or image element before saving to the library.'); return; }
    // This is the moment an identity is actually needed — not the moment
    // somebody opened the studio. Stashes the work and comes back to it.
    if (!localStorage.getItem('tsb_token') && !storeAdminSession) {
      requireAuthForSave('design-save');
      return;
    }
    setLibrarySaving(true);
    const withTimeout = async <T,>(p: Promise<T>, ms: number, label: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
      });
      try {
        return await Promise.race([p, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    // Use the same html2canvas path the mockup save uses (which works).
    // Hiding the product image first caused html2canvas to stall — keep
    // it visible. The library item ends up including the shirt backdrop;
    // we can crop / remove the background as a follow-up.
    const surface = designSurfaceRef.current;
    if (!surface) { setLibrarySaving(false); toast.error('Save failed: no canvas'); return; }
    await ensureImageFiltersBaked();
    const prevSelected = selectedElementId;
    setSelectedElementId(null);

    try {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      // Two capture modes:
      //   • Store admin (tenant submit) — capture the FULL mockup with
      //     the product photo behind the design, no tight-crop. This IS
      //     the preview reviewers see, so it must show the design on the
      //     shirt.
      //   • TSB staff (art library) — capture ONLY the design overlay
      //     (transparent PNG, tight-cropped) since the library asset is
      //     meant to be re-composited on any product later.
      const isStoreSubmit = !!storeAdminSession;
      console.log(`[saveToLibrary] capturing surface PNG (${isStoreSubmit ? 'full mockup' : 'design only'})…`);
      const html2canvas = (await import('html2canvas')).default;
      const productImg = productImgRef.current;
      const cv = await withTimeout(
        html2canvas(surface, {
          backgroundColor: isStoreSubmit ? '#ffffff' : null,
          useCORS: true,
          scale: 2,
          logging: false,
          // For staff library saves, drop the product photo so the
          // captured PNG is transparent-on-nothing. For tenant submits,
          // keep it so the mockup shows the design on the shirt.
          ignoreElements: isStoreSubmit
            ? isGuideOverlay
            : (el) => el === productImg || isGuideOverlay(el),
          onclone: isStoreSubmit ? undefined : clearSurfaceBg,
        }),
        30_000,
        'render',
      );

      // Auto-crop the captured canvas to the non-transparent bounding box
      // so the library asset is sized to the design, not the full surface.
      // Scans alpha channel for the tightest box of visible pixels and
      // copies that region into a new canvas. Skipped for tenant submits
      // — the full mockup should stay on the shirt frame.
      const tight = isStoreSubmit ? cv : (() => {
        const ctx = cv.getContext('2d');
        if (!ctx) return cv;
        let img: ImageData;
        try {
          img = ctx.getImageData(0, 0, cv.width, cv.height);
        } catch {
          return cv;
        }
        const { data, width: W, height: H } = img;
        let minX = W, minY = H, maxX = -1, maxY = -1;
        const stride = 8; // 8x faster scan with negligible accuracy loss
        for (let y = 0; y < H; y += stride) {
          const rowOff = y * W * 4;
          for (let x = 0; x < W; x += stride) {
            const a = data[rowOff + x * 4 + 3]!;
            if (a > 10) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) return cv; // fully transparent — leave as-is
        // Refine edges to within `stride` px so trim is tight.
        const padding = 4;
        minX = Math.max(0, minX - stride - padding);
        minY = Math.max(0, minY - stride - padding);
        maxX = Math.min(W - 1, maxX + stride + padding);
        maxY = Math.min(H - 1, maxY + stride + padding);
        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;
        if (cw <= 0 || ch <= 0 || (cw === W && ch === H)) return cv;
        const out = document.createElement('canvas');
        out.width = cw;
        out.height = ch;
        const octx = out.getContext('2d');
        if (!octx) return cv;
        octx.drawImage(cv, minX, minY, cw, ch, 0, 0, cw, ch);
        return out;
      })();

      const dataUrl = tight.toDataURL('image/png');
      console.log('[saveToLibrary] render ok, cropped to', tight.width, 'x', tight.height, '— bytes ≈', Math.round(dataUrl.length / 1024), 'KB');

      const token = getAuthToken();
      console.log('[saveToLibrary] uploading…');
      const uploadRes = await withTimeout(fetch('/api/quotes/upload-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          imageBase64: dataUrl,
          filename: librarySaveName.replace(/\s+/g, '-').toLowerCase() + '.png',
          customerEmail: 'admin-studio',
        }),
      }), 30_000, 'upload');
      if (!uploadRes.ok) throw new Error(`Upload failed (HTTP ${uploadRes.status})`);
      const { url } = await uploadRes.json();

      // Two paths from here:
      //   - Store admin (GleeWorld SSO): submit to drafts queue for TSB review.
      //   - Staff (tsb_token): save to admin art library.
      if (storeAdminSession) {
        console.log('[saveToLibrary] submitting design to store drafts…');
        const draftRes = await withTimeout(fetch(
          `/api/group-store-admin/${encodeURIComponent(storeAdminSession.slug)}/design-drafts`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${storeAdminSession.token}`,
            },
            body: JSON.stringify({
              name: librarySaveName.trim(),
              image_url: url,
              notes: null,
              // Carry the S&S blank the tenant already picked in the studio
              // through to the reviewer — they shouldn't have to re-pick.
              tsb_blank_ss_id: selectedProduct?.ss_id ?? null,
            }),
          },
        ), 15_000, 'submit-draft');
        if (!draftRes.ok) {
          const j = await draftRes.json().catch(() => ({}));
          throw new Error(j?.error || `Submit failed (HTTP ${draftRes.status})`);
        }
        console.log('[saveToLibrary] draft submitted');
        toast.success('Design submitted! TSB will review and publish it to your store shortly.');
      } else {
        console.log('[saveToLibrary] saving library record…');
        const saveRes = await withTimeout(fetch('/api/admin/designs-library', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            name: librarySaveName.trim(),
            image_url: url,
            category: librarySaveCategory,
            tags: [],
          }),
        }), 15_000, 'save');
        if (!saveRes.ok) throw new Error(`Library save failed (HTTP ${saveRes.status})`);
        console.log('[saveToLibrary] done');
      }

      // Close the dialog silently on success — no extra alert.
      setLibrarySaveOpen(false);
      setLibrarySaveName('');
    } catch (e) {
      console.error('[saveToLibrary] error:', e);
      toast.error(`Save failed: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      if (prevSelected) setSelectedElementId(prevSelected);
      setLibrarySaving(false);
    }
  }

  // Screenshot the studio's "product photo + design overlay" surface
  // exactly as the admin sees it, upload the PNG, and return the URL.
  // html2canvas ignores object-fit and stretches the product photo to fill
  // its box — portrait on-model shots came out warped in saved mockup
  // previews. Emulate `contain` in the capture clone: size the img box to
  // the photo's fitted rect. Shared by every surface capture below.
  // The live surface div is bg-white for the editor, and html2canvas
  // paints that CSS background into captures — `backgroundColor: null`
  // only affects the canvas clear color, not element backgrounds. Any
  // design-on-TRANSPARENT capture (quote graphic, art-library asset)
  // must blank the clone's surface background, or white designs bake
  // into an all-white PNG (Cheryl's quote #196, 2026-09-28).
  const clearSurfaceBg = (doc: Document) => {
    const clone = doc.querySelector<HTMLElement>('[data-design-surface]');
    if (clone) clone.style.background = 'transparent';
  };

  const fixProductPhotoFit = (doc: Document) => {
    const live = productImgRef.current;
    const clone = doc.querySelector<HTMLImageElement>('img[data-product-photo]');
    if (!live || !clone || !live.naturalWidth || !live.naturalHeight) return;
    const box = live.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const fit = Math.min(box.width / live.naturalWidth, box.height / live.naturalHeight);
    const w = live.naturalWidth * fit;
    const h = live.naturalHeight * fit;
    clone.style.objectFit = 'fill';
    clone.style.width = `${w}px`;
    clone.style.height = `${h}px`;
    clone.style.left = `${(box.width - w) / 2}px`;
    clone.style.top = `${(box.height - h) / 2}px`;
    clone.style.right = 'auto';
    clone.style.bottom = 'auto';
  };

  // Replaces the server-side compose math — what you see is what saves.
  // Switches the visible side first (Fabric: via the bridge; legacy: by
  // setting currentView) and waits a frame so the canvas paints before
  // html2canvas reads it. Restores the previously-visible side after.
  async function captureSideScreenshot(side: ViewName): Promise<string | null> {
    const els = designElements.filter((e) => (e.side ?? 'front') === side);
    if (els.length === 0) return null;
    const surface = designSurfaceRef.current;
    if (!surface) return null;
    await ensureImageFiltersBaked();
    const prevView = currentView;
    if (useFabricRenderer && fabricBridgeRef.current) {
      fabricBridgeRef.current.setSide(side);
    } else if (prevView !== side) {
      setCurrentView(side);
    }
    // Clear selection so dashed selection borders / handles don't appear
    // in the screenshot. Wait two frames to let the browser repaint after
    // both the side switch and the selection clear.
    const prevSelected = selectedElementId;
    setSelectedElementId(null);
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

    let dataUrl: string;
    try {
      const html2canvas = (await import('html2canvas')).default;
      const opts = { backgroundColor: null, useCORS: true, scale: 2, logging: false, onclone: fixProductPhotoFit, ignoreElements: isGuideOverlay };

      // html2canvas ignores CSS mix-blend-mode, so 'multiply' elements
      // would export as opaque stickers. Capture in two passes instead:
      // base (everything except blended elements), then blended elements
      // alone on transparency, and multiply-composite them in a canvas —
      // which matches what the browser shows live.
      const blendNodes = [...surface.querySelectorAll<HTMLElement>('[data-blend="multiply"]')];
      if (blendNodes.length === 0) {
        const cv = await html2canvas(surface, opts);
        dataUrl = cv.toDataURL('image/png');
      } else {
        const otherNodes = [...surface.querySelectorAll<HTMLElement>('[data-el-wrapper]:not([data-blend="multiply"])')];
        blendNodes.forEach((n) => { n.style.visibility = 'hidden'; });
        let baseCv: HTMLCanvasElement;
        try {
          baseCv = await html2canvas(surface, opts);
        } finally {
          blendNodes.forEach((n) => { n.style.visibility = ''; });
        }
        const productImg = productImgRef.current;
        otherNodes.forEach((n) => { n.style.visibility = 'hidden'; });
        if (productImg) productImg.style.visibility = 'hidden';
        let overlayCv: HTMLCanvasElement;
        try {
          overlayCv = await html2canvas(surface, opts);
        } finally {
          otherNodes.forEach((n) => { n.style.visibility = ''; });
          if (productImg) productImg.style.visibility = '';
        }
        const out = document.createElement('canvas');
        out.width = baseCv.width;
        out.height = baseCv.height;
        const ctx = out.getContext('2d')!;
        ctx.drawImage(baseCv, 0, 0);
        ctx.globalCompositeOperation = 'multiply';
        ctx.drawImage(overlayCv, 0, 0, out.width, out.height);
        dataUrl = out.toDataURL('image/png');
      }
    } finally {
      // Restore both the visible side and the previous selection.
      if (useFabricRenderer && fabricBridgeRef.current) {
        fabricBridgeRef.current.setSide(prevView);
      } else if (prevView !== side) {
        setCurrentView(prevView);
      }
      if (prevSelected) setSelectedElementId(prevSelected);
    }

    // Upload PNG to Spaces. The mockup row stores this URL directly as
    // preview_image_url — no server compose needed.
    const token = getAuthToken();
    const up = await fetch('/api/quotes/upload-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageBase64: dataUrl, filename: `mockup-screenshot-${Date.now()}-${side}.png`, customerEmail: 'admin-studio-mockup' }),
    });
    if (!up.ok) return null;
    const { url } = await up.json();
    return url || null;
  }

  // ─── Attach-to-invoice mockup save ──────────────────────────────────
  // When the studio was launched from the admin Create Invoice screen
  // (?attachToInvoice=<id>), render front + back design PNGs, upload them,
  // ask the server to composite each onto the product image, then create a
  // mockup row tied to the invoice and navigate back to the admin editor.
  const [savingInvoiceMockup, setSavingInvoiceMockup] = useState(false);
  async function handleSaveMockupToInvoice() {
    if (!attachToInvoiceId || savingInvoiceMockup) return;
    const productImg = selectedProduct
      ? (customBlanks.front || productColors[selectedColorIdx]?.image || selectedProduct.image_url)
      : null;
    if (!productImg) { toast.error('Pick a product first — the mockup needs a shirt photo to render onto.'); return; }
    const hasFront = designElements.some((e) => (e.side ?? 'front') === 'front');
    const hasBack = designElements.some((e) => (e.side ?? 'front') === 'back');
    // Sleeves count: the capture below already renders them, so refusing a
    // sleeve-only design here was rejecting an order the studio can draw.
    if (!designElements.some((e) => ['front', 'back', 'sleeve', 'sleeve_left'].includes(e.side ?? 'front'))) {
      toast.error('Add at least one element to the front, back or a sleeve before saving the mockup.');
      return;
    }

    setSavingInvoiceMockup(true);
    try {
      const token = getAuthToken();
      // Capture each side as it currently appears in the studio. Runs
      // sequentially because each captureSideScreenshot temporarily flips
      // currentView; parallel captures would race each other.
      const frontUrl = hasFront ? await captureSideScreenshot('front') : null;
      const backUrl = hasBack ? await captureSideScreenshot('back') : null;
      const hasSleeveR = designElements.some((e) => (e.side ?? 'front') === 'sleeve');
      const hasSleeveL = designElements.some((e) => (e.side ?? 'front') === 'sleeve_left');
      const sleeveUrl = hasSleeveR ? await captureSideScreenshot('sleeve') : null;
      const sleeveLeftUrl = hasSleeveL ? await captureSideScreenshot('sleeve_left') : null;

      const create = await fetch('/api/admin/mockups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: designName && designName !== 'Untitled design' ? designName : `Invoice ${attachToInvoiceId} Mockup`,
          invoice_id: Number(attachToInvoiceId),
          as_extra: attachAsExtraMockup,
          product_id: null,
          product_ss_id: selectedProduct?.ss_id || null,
          product_name: selectedProduct?.name || null,
          product_image_url: productImg,
          preview_image_url: frontUrl,
          preview_image_url_back: backUrl,
          preview_image_url_sleeve: sleeveUrl,
          preview_image_url_sleeve_left: sleeveLeftUrl,
          design_elements: designElements,
          design_canvas_inches: canvasInches,
          design_canvas_inches_h: canvasInchesH,
          design_color_index: selectedColorIdx,
          // Per-side print-zone rectangles in % of the product photo.
          // The mockups table's `placement` JSONB now holds the per-side
          // shape — legacy single-rect rows stay valid because reads
          // accept either format.
          placement,
          status: 'draft',
        }),
      });
      if (!create.ok) throw new Error(await saveFailureReason(create));

      // Force the admin mockups/invoice queries to refetch on landing so the
      // new mockup/preview shows immediately instead of waiting for the
      // user to click Re-render (which used to be the unintended cache
      // invalidator).
      // refetch (not invalidate) so this awaits — otherwise the navigate
      // below races the refetch and AdminPage mounts on the stale cache.
      await Promise.all([
        studioQueryClient.refetchQueries({ queryKey: ['mockups'] }),
        studioQueryClient.refetchQueries({ queryKey: ['admin', 'invoices'] }),
      ]);
      // Return to admin invoice editor with the new invoice id loaded.
      navigate(`/admin?section=invoices&editInvoice=${encodeURIComponent(attachToInvoiceId)}`);
    } catch (e) {
      toast.error(`Mockup save failed: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      setSavingInvoiceMockup(false);
    }
  }

  // ─── Attach-to-quote mockup save ────────────────────────────────────
  // Mirror of handleSaveMockupToInvoice for the admin quote modal
  // (?attachToQuote=<id>): create a quote-linked mockup row from the
  // current canvas, stamp its composite onto the quote (primary or
  // extra), then return to the quote modal so the admin can hit "Send
  // mockup for approval".
  const [savingQuoteMockup, setSavingQuoteMockup] = useState(false);
  async function handleSaveMockupToQuote() {
    if (!attachToQuoteId || savingQuoteMockup) return;
    const productImg = selectedProduct
      ? (customBlanks.front || productColors[selectedColorIdx]?.image || selectedProduct.image_url)
      : null;
    if (!productImg) { toast.error('Pick a product first — the mockup needs a shirt photo to render onto.'); return; }
    const hasFront = designElements.some((e) => (e.side ?? 'front') === 'front');
    const hasBack = designElements.some((e) => (e.side ?? 'front') === 'back');
    // Sleeves count: the capture below already renders them, so refusing a
    // sleeve-only design here was rejecting an order the studio can draw.
    if (!designElements.some((e) => ['front', 'back', 'sleeve', 'sleeve_left'].includes(e.side ?? 'front'))) {
      toast.error('Add at least one element to the front, back or a sleeve before saving the mockup.');
      return;
    }

    setSavingQuoteMockup(true);
    try {
      const token = getAuthToken();
      // Sequential captures — each one temporarily flips currentView.
      const frontUrl = hasFront ? await captureSideScreenshot('front') : null;
      const backUrl = hasBack ? await captureSideScreenshot('back') : null;
      const hasSleeveR = designElements.some((e) => (e.side ?? 'front') === 'sleeve');
      const hasSleeveL = designElements.some((e) => (e.side ?? 'front') === 'sleeve_left');
      const sleeveUrl = hasSleeveR ? await captureSideScreenshot('sleeve') : null;
      const sleeveLeftUrl = hasSleeveL ? await captureSideScreenshot('sleeve_left') : null;

      const create = await fetch('/api/admin/mockups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: designName && designName !== 'Untitled design' ? designName : `Quote #${attachToQuoteId} Mockup`,
          quote_id: Number(attachToQuoteId),
          customer_name: attachQuote?.customer_name || null,
          customer_email: attachQuote?.customer_email || null,
          product_id: null,
          product_ss_id: selectedProduct?.ss_id || null,
          product_name: selectedProduct?.name || null,
          product_image_url: productImg,
          preview_image_url: frontUrl,
          preview_image_url_back: backUrl,
          preview_image_url_sleeve: sleeveUrl,
          preview_image_url_sleeve_left: sleeveLeftUrl,
          design_elements: designElements,
          design_canvas_inches: canvasInches,
          design_canvas_inches_h: canvasInchesH,
          design_color_index: selectedColorIdx,
          placement,
          status: 'draft',
        }),
      });
      if (!create.ok) throw new Error(await saveFailureReason(create));
      const row = await create.json();

      // Stamp the composite onto the quote so the modal, recent-quotes
      // thumbnail, and customer approval page all show it.
      const patch = await fetch(`/api/quotes/admin/${encodeURIComponent(attachToQuoteId)}/mockup`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mockup_id: row.id, add_extra: attachAsExtraMockup || undefined }),
      });
      if (!patch.ok) throw new Error(`attaching mockup to quote failed — ${await saveFailureReason(patch)}`);

      await Promise.all([
        studioQueryClient.refetchQueries({ queryKey: ['mockups'] }),
        studioQueryClient.refetchQueries({ queryKey: ['admin', 'quotes'] }),
      ]);
      navigate(`/admin?section=quotes&openQuote=${encodeURIComponent(attachToQuoteId)}`);
    } catch (e) {
      toast.error(`Mockup save failed: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      setSavingQuoteMockup(false);
    }
  }

  // ─── Save edits back to an existing mockup row ──────────────────────
  // PATCHes /admin/mockups/<id> with fresh composite URLs + the elements
  // so opening the mockup again rehydrates the same design.
  const [savingMockupEdit, setSavingMockupEdit] = useState(false);
  // ─── New standalone mockup (no invoice, no edit) ────────────────────
  // Saves a fresh mockups row via the same screenshot flow used by the
  // invoice + edit paths. The Mockups page's "+ New Mockup" routes here.
  const [savingNewMockup, setSavingNewMockup] = useState(false);
  async function handleSaveNewMockup() {
    if (!newMockupMode || savingNewMockup) return;
    const productImg = selectedProduct
      ? (customBlanks.front || productColors[selectedColorIdx]?.image || selectedProduct.image_url)
      : null;
    if (!productImg) { toast.error('Pick a product first.'); return; }
    const hasFront = designElements.some((e) => (e.side ?? 'front') === 'front');
    const hasBack = designElements.some((e) => (e.side ?? 'front') === 'back');
    // Sleeves count: the capture below already renders them, so refusing a
    // sleeve-only design here was rejecting an order the studio can draw.
    if (!designElements.some((e) => ['front', 'back', 'sleeve', 'sleeve_left'].includes(e.side ?? 'front'))) {
      toast.error('Add at least one element to the front, back or a sleeve before saving the mockup.');
      return;
    }

    setSavingNewMockup(true);
    try {
      const token = getAuthToken();
      const frontUrl = hasFront ? await captureSideScreenshot('front') : null;
      const backUrl = hasBack ? await captureSideScreenshot('back') : null;
      const hasSleeveR = designElements.some((e) => (e.side ?? 'front') === 'sleeve');
      const hasSleeveL = designElements.some((e) => (e.side ?? 'front') === 'sleeve_left');
      const sleeveUrl = hasSleeveR ? await captureSideScreenshot('sleeve') : null;
      const sleeveLeftUrl = hasSleeveL ? await captureSideScreenshot('sleeve_left') : null;

      const create = await fetch('/api/admin/mockups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: designName && designName !== 'Untitled design' ? designName : `Mockup ${new Date().toISOString().slice(0, 10)}`,
          product_ss_id: selectedProduct?.ss_id || null,
          product_name: selectedProduct?.name || null,
          product_image_url: productImg,
          preview_image_url: frontUrl,
          preview_image_url_back: backUrl,
          preview_image_url_sleeve: sleeveUrl,
          preview_image_url_sleeve_left: sleeveLeftUrl,
          design_elements: designElements,
          design_canvas_inches: canvasInches,
          design_canvas_inches_h: canvasInchesH,
          design_color_index: selectedColorIdx,
          // Per-side print-zone rectangles in % of the product photo.
          // The mockups table's `placement` JSONB now holds the per-side
          // shape — legacy single-rect rows stay valid because reads
          // accept either format.
          placement,
          status: 'draft',
        }),
      });
      if (!create.ok) throw new Error(await saveFailureReason(create));

      await studioQueryClient.refetchQueries({ queryKey: ['mockups'] });
      navigate('/admin?section=mockups');
    } catch (e) {
      toast.error(`Mockup save failed: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      setSavingNewMockup(false);
    }
  }

  async function handleSaveMockupEdit() {
    if (!editMockupId || savingMockupEdit) return;
    const productImg = selectedProduct
      ? (customBlanks.front || productColors[selectedColorIdx]?.image || selectedProduct.image_url)
      : null;
    if (!productImg) { toast.error('Pick a product first.'); return; }
    setSavingMockupEdit(true);
    try {
      const token = getAuthToken();
      const hasFront = designElements.some((e) => (e.side ?? 'front') === 'front');
      const hasBack = designElements.some((e) => (e.side ?? 'front') === 'back');

      // Capture each side as it currently appears in the studio. Runs
      // sequentially because each captureSideScreenshot temporarily flips
      // currentView; parallel captures would race each other.
      const frontUrl = hasFront ? await captureSideScreenshot('front') : null;
      const backUrl = hasBack ? await captureSideScreenshot('back') : null;
      const hasSleeveR = designElements.some((e) => (e.side ?? 'front') === 'sleeve');
      const hasSleeveL = designElements.some((e) => (e.side ?? 'front') === 'sleeve_left');
      const sleeveUrl = hasSleeveR ? await captureSideScreenshot('sleeve') : null;
      const sleeveLeftUrl = hasSleeveL ? await captureSideScreenshot('sleeve_left') : null;

      const patch = await fetch(`/api/admin/mockups/${editMockupId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          // Persist the studio title — without this, renames were silently
          // dropped on every Save Mockup. The placeholder never overwrites
          // a real name.
          name: designName.trim() && designName !== 'Untitled design' ? designName.trim() : undefined,
          product_ss_id: selectedProduct?.ss_id || undefined,
          product_name: selectedProduct?.name || undefined,
          product_image_url: productImg,
          preview_image_url: frontUrl,
          preview_image_url_back: backUrl,
          preview_image_url_sleeve: sleeveUrl,
          preview_image_url_sleeve_left: sleeveLeftUrl,
          design_elements: designElements,
          design_canvas_inches: canvasInches,
          design_canvas_inches_h: canvasInchesH,
          design_color_index: selectedColorIdx,
          // Per-side print-zone rectangles in % of the product photo.
          // The mockups table's `placement` JSONB now holds the per-side
          // shape — legacy single-rect rows stay valid because reads
          // accept either format.
          placement,
        }),
      });
      if (!patch.ok) throw new Error(await saveFailureReason(patch));

      // refetch (not invalidate) so this awaits — otherwise the navigate
      // below races the refetch and AdminPage mounts on the stale cache.
      await Promise.all([
        studioQueryClient.refetchQueries({ queryKey: ['mockups'] }),
        studioQueryClient.refetchQueries({ queryKey: ['admin', 'invoices'] }),
      ]);
      // If we're also tied to an invoice, return the admin to the invoice
      // editor so they can keep working on it. Otherwise back to the
      // Mockups grid.
      if (attachToInvoiceId) {
        navigate(`/admin?section=invoices&editInvoice=${encodeURIComponent(attachToInvoiceId)}`);
      } else {
        navigate('/admin?section=mockups');
      }
    } catch (e) {
      toast.error(`Mockup save failed: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      setSavingMockupEdit(false);
    }
  }

  const [showLoginPrompt, setShowLoginPrompt] = useState(false);
  // Inline re-login when a save hits an expired token — the design stays in
  // memory and the save retries, so the customer never loses their work to
  // a dead-end "Invalid or expired token" alert.
  const [reauth, setReauth] = useState<{ open: boolean; email: string; password: string; busy: boolean; error: string }>(
    { open: false, email: '', password: '', busy: false, error: '' });
  const [showShareMenu, setShowShareMenu] = useState(false);

  // Check if user is logged in
  const getAuthToken = () => localStorage.getItem('tsb_token');
  const isLoggedIn = () => !!getAuthToken();

  // Save design handler
  // Generate a canvas image from the design area
  // Build a simple JSON representation of the design for server-side rendering
  const getDesignData = () => ({
    product: selectedProduct ? { name: selectedProduct.name, ss_id: selectedProduct.ss_id, image: displayImage } : null,
    colorName: productColors[selectedColorIdx]?.name || 'Default',
    elements: designElements.map(el => ({
      type: el.type,
      content: el.content,
      x: el.x,
      y: el.y,
      width: el.width,
      fontSize: el.fontSize,
      color: el.color,
      fontFamily: el.fontFamily,
      rotation: el.rotation,
      textAlign: el.textAlign,
    })),
  });

  const handleSave = async () => {
    // Tenant admin (GleeWorld SSO) — the "customer designs library" path
    // (/api/designs) doesn't apply. Route them into the submit-to-store
    // flow so the primary Save button does the useful thing.
    if (storeAdminSession) {
      const front = designElements.filter(el => (el.side ?? 'front') === 'front');
      if (front.length === 0) {
        toast.error('Add at least one element (text, image, or shape) before submitting.');
        return;
      }
      setLibrarySaveName(designName?.trim() || `${storeAdminSession.slug} design`);
      setLibrarySaveOpen(true);
      return;
    }
    if (!isLoggedIn()) {
      setShowLoginPrompt(true);
      return;
    }
    setIsSaving(true);
    try {
      const token = getAuthToken();

      const designData = getDesignData();

      // Snapshot the front mockup so the account Designs grid shows the
      // artwork — without it the server falls back to the blank
      // product_image as the thumbnail.
      const thumbnail = await captureThumbnailDataUrl();

      // Fabric-mode save: ship the v2 (Fabric) serialized form and, on the
      // FIRST overwrite of a v1 row, the original v1 array so the server
      // can populate elements_legacy as a rollback snapshot. The server
      // only writes elements_legacy when it's currently NULL — see PR #7
      // for the matching server logic.
      const elementsPayload: unknown =
        useFabricRenderer && fabricBridgeRef.current
          ? fabricBridgeRef.current.getDesignJSON()
          : designElements;

      const body: Record<string, unknown> = {
        name: designName,
        product_ss_id: selectedProduct?.ss_id,
        product_name: selectedProduct?.name,
        product_image: displayImage,
        color_index: selectedColorIdx,
        elements: elementsPayload,
        design_data: designData,
        canvas_inches: canvasInches,
        canvas_inches_h: canvasInchesH,
      };
      if (thumbnail) body.thumbnail = thumbnail;
      if (useFabricRenderer && originalLegacyPayload) {
        body.original_legacy_payload = originalLegacyPayload;
      }
      const url = savedDesignId ? `/api/designs/${savedDesignId}` : '/api/designs';
      const method = savedDesignId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        // Expired/invalid token: open the inline re-login modal. The design
        // is untouched in state; signing in retries the save automatically.
        setReauth((r) => ({ ...r, open: true, busy: false, error: '' }));
        return;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to save');
      }
      const data = await res.json();
      if (!savedDesignId && data.id) setSavedDesignId(data.id);
      hapticSuccess();
      toast.success('Design saved!');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save design');
    } finally {
      setIsSaving(false);
    }
  };

  // Inline re-login: fetch a fresh token, then retry the save with the
  // design still in memory.
  const submitReauth = async () => {
    const email = reauth.email.trim();
    if (!email || !reauth.password) {
      setReauth((r) => ({ ...r, error: 'Enter your email and password.' }));
      return;
    }
    setReauth((r) => ({ ...r, busy: true, error: '' }));
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: reauth.password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        setReauth((r) => ({ ...r, busy: false, error: data.error || 'Sign in failed.' }));
        return;
      }
      localStorage.setItem('tsb_token', data.token);
      setReauth({ open: false, email: '', password: '', busy: false, error: '' });
      await handleSave();
    } catch {
      setReauth((r) => ({ ...r, busy: false, error: 'Network error — try again.' }));
    }
  };

  // Upload a base64 PNG and return its hosted URL.
  async function uploadCapturedPng(dataUrl: string | null, label: string): Promise<string | null> {
    if (!dataUrl) return null;
    try {
      const r = await fetch('/api/quotes/upload-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: dataUrl, filename: `${label}-${Date.now()}.png` }),
      });
      if (!r.ok) return null;
      const { url } = await r.json();
      return url || null;
    } catch (err) {
      console.warn(`[Get Price] upload ${label} failed:`, err);
      return null;
    }
  }

  // Capture one side (currently-shown OR temporarily flipped) as TWO PNGs:
  // the full mockup (design + product backdrop) and the graphic alone (design
  // on transparent). Uses Fabric's own exportPNG when the Fabric renderer is
  // active — html2canvas misses Fabric-drawn elements because they live on
  // Fabric's internal contexts, which is why "Get Price" previously yielded
  // just the product photo.
  async function captureSideMockupAndGraphic(side: ViewName): Promise<{ mockupUrl: string | null; graphicUrl: string | null }> {
    const { mockupDataUrl, graphicDataUrl } = await captureSideDataUrls(side);
    const [mockupUrl, graphicUrl] = await Promise.all([
      uploadCapturedPng(mockupDataUrl, `mockup-${side}`),
      uploadCapturedPng(graphicDataUrl, `graphic-${side}`),
    ]);
    return { mockupUrl, graphicUrl };
  }

  // Capture one side as raw data URLs without uploading — shared by the
  // Get Price flow above and the save-time thumbnail snapshot below.
  async function captureSideDataUrls(side: ViewName): Promise<{ mockupDataUrl: string | null; graphicDataUrl: string | null }> {
    await ensureImageFiltersBaked();
    // Temporarily flip the renderer to `side` if we're not already there;
    // restore in `finally` so the user's editor view doesn't change.
    const prevView = currentView;
    const needsFlip = prevView !== side;
    if (needsFlip) {
      if (useFabricRenderer && fabricBridgeRef.current) fabricBridgeRef.current.setSide(side);
      else setCurrentView(side);
    }
    const prevSelected = selectedElementId;
    setSelectedElementId(null);
    // Two RAFs so the browser actually paints the flipped side / cleared
    // selection before the capture runs.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

    let mockupDataUrl: string | null = null;
    let graphicDataUrl: string | null = null;

    try {
      if (useFabricRenderer && fabricBridgeRef.current) {
        try { mockupDataUrl = fabricBridgeRef.current.exportPNG({ transparent: false }); }
        catch (err) { console.warn('[Get Price] fabric mockup export failed:', err); }
        try { graphicDataUrl = fabricBridgeRef.current.exportPNG({ transparent: true }); }
        catch (err) { console.warn('[Get Price] fabric graphic export failed:', err); }
      } else {
        const surface = designSurfaceRef.current;
        if (surface) {
          try {
            const html2canvas = (await import('html2canvas')).default;
            const cvAll = await html2canvas(surface, { backgroundColor: null, useCORS: true, scale: 2, logging: false, onclone: fixProductPhotoFit, ignoreElements: isGuideOverlay });
            mockupDataUrl = cvAll.toDataURL('image/png');
            const productImg = productImgRef.current;
            if (productImg) {
              const cvDesign = await html2canvas(surface, {
                backgroundColor: null, useCORS: true, scale: 2, logging: false,
                ignoreElements: (el) => el === productImg || isGuideOverlay(el),
                onclone: clearSurfaceBg,
              });
              graphicDataUrl = cvDesign.toDataURL('image/png');
            }
          } catch (err) {
            console.warn('[Get Price] html2canvas capture failed:', err);
          }
        }
      }
    } finally {
      if (needsFlip) {
        if (useFabricRenderer && fabricBridgeRef.current) fabricBridgeRef.current.setSide(prevView);
        else setCurrentView(prevView);
      }
      if (prevSelected) setSelectedElementId(prevSelected);
    }

    return { mockupDataUrl, graphicDataUrl };
  }

  // Shrink a captured PNG so the thumbnail payload stays small — full-res
  // Fabric exports can run several MB, and the account grid renders ~400px.
  function downscaleDataUrl(dataUrl: string, maxDim = 800): Promise<string | null> {
    return new Promise((resolve) => {
      const img = new window.Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(null); return; }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        try { resolve(canvas.toDataURL('image/png')); } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  // Front-side mockup snapshot for saved_designs.thumbnail. Null on any
  // failure — a save must never be blocked by a cosmetic capture problem.
  async function captureThumbnailDataUrl(): Promise<string | null> {
    try {
      const { mockupDataUrl } = await captureSideDataUrls('front');
      if (!mockupDataUrl) return null;
      return await downscaleDataUrl(mockupDataUrl);
    } catch {
      return null;
    }
  }

  // One-shot thumbnail backfill. Designs saved before save-time thumbnail
  // capture existed (Apr–Sep 2026) carry the blank product photo as their
  // thumbnail. When the account page opens one it sets refreshThumbnail;
  // wait for fonts/product image to settle, then quietly PUT a real
  // snapshot (the server COALESCEs, so only the thumbnail column changes).
  const thumbnailBackfillDone = useRef(false);
  useEffect(() => {
    if (!loadState?.refreshThumbnail || !savedDesignId || !isLoggedIn()) return;
    if (thumbnailBackfillDone.current) return;
    thumbnailBackfillDone.current = true;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        await document.fonts.ready;
        const thumbnail = await captureThumbnailDataUrl();
        if (!thumbnail || cancelled) return;
        await fetch(`/api/designs/${savedDesignId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getAuthToken()}` },
          body: JSON.stringify({ thumbnail }),
        });
      } catch { /* cosmetic — retries on next open */ }
    }, 3000);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Navigate to quote with design data pre-filled. Captures front + back
  // separately when both sides have design elements so the customer sees
  // both mockups alongside the live price.
  const handleGetPrice = async () => {
    const hasFront = designElements.some((e) => (e.side ?? 'front') === 'front');
    const hasBack = designElements.some((e) => (e.side ?? 'front') === 'back');
    // Sequential — each capture temporarily flips currentView, so running
    // them in parallel would race for the renderer state.
    const front = (hasFront || (!hasFront && !hasBack))
      ? await captureSideMockupAndGraphic('front')
      : { mockupUrl: null, graphicUrl: null };
    const back = hasBack
      ? await captureSideMockupAndGraphic('back')
      : { mockupUrl: null, graphicUrl: null };
    navigate('/quote', {
      state: {
        fromDesignStudio: true,
        product: selectedProduct,
        color: productColors[selectedColorIdx] || null,
        designElements,
        designImage: displayImage,
        mockupUrl: front.mockupUrl,
        graphicUrl: front.graphicUrl,
        mockupUrlBack: back.mockupUrl,
        graphicUrlBack: back.graphicUrl,
      },
    });
  };

  // Custom Gift Club mode (?store=cgc or a CGC hostname): the studio's
  // exit is "bring this design back to the product page" for a
  // personalized add-to-bag — not a TSB screen-print quote. Captures the
  // front mockup + artwork, uploads them, and lands on the CGC PDP with
  // ?design=<art>&mockup=<preview>, which preselects Personalized there.
  const cgcSku = selectedProduct?.ss_id?.startsWith('jds:')
    ? selectedProduct.ss_id.slice(4)
    : null;
  const [cgcBusy, setCgcBusy] = useState(false);
  const handleCgcUseDesign = async () => {
    if (cgcBusy) return;
    if (!cgcSku) {
      toast.error('Pick a Custom Gift Club product first — open Products and search the gift catalog.');
      return;
    }
    if (designElements.length === 0) {
      toast.error('Add some text or artwork first.');
      return;
    }
    setCgcBusy(true);
    try {
      const { mockupUrl, graphicUrl } = await captureSideMockupAndGraphic('front');
      if (!mockupUrl && !graphicUrl) {
        toast.error('Could not capture the design — please try again.');
        return;
      }
      // Prefer the PDP we arrived from (keeps host + path mount) when it
      // is still the same product; otherwise build the PDP path for the
      // current mount (CGC host at "/", TSB hosts at /gift-club).
      const sameProductBack =
        whitelabelBackUrl && whitelabelBackUrl.includes(`/product/${cgcSku}`);
      const target = sameProductBack
        ? new URL(whitelabelBackUrl, window.location.origin)
        : new URL(
            `${isCgcHost() ? '' : '/gift-club'}/product/${encodeURIComponent(cgcSku)}`,
            window.location.origin,
          );
      if (graphicUrl) target.searchParams.set('design', graphicUrl);
      if (mockupUrl) target.searchParams.set('mockup', mockupUrl);
      window.location.href = target.toString();
    } finally {
      setCgcBusy(false);
    }
  };

  const handleDownload = async () => {
    if (!displayImage) return;
    try {
      const response = await fetch(displayImage);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${designName.replace(/\s+/g, '-')}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch {
      // If CORS blocks the fetch, open image in new tab
      window.open(displayImage, '_blank');
    }
  };

  // Share handlers
  const getShareText = () => `Check out my custom design "${designName}" on TShirt Brothers!`;
  const getShareUrl = () => typeof window !== 'undefined' ? window.location.href : 'https://tshirtbrothers.com/design';

  const handleShareFacebook = () => {
    window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(getShareUrl())}&quote=${encodeURIComponent(getShareText())}`, '_blank', 'width=600,height=400');
    setShowShareMenu(false);
  };
  const handleShareTwitter = () => {
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(getShareText())}&url=${encodeURIComponent(getShareUrl())}`, '_blank', 'width=600,height=400');
    setShowShareMenu(false);
  };
  const handleShareEmail = () => {
    window.location.href = `mailto:?subject=${encodeURIComponent(getShareText())}&body=${encodeURIComponent(`I created a custom design on TShirt Brothers! Check it out: ${getShareUrl()}`)}`;
    setShowShareMenu(false);
  };
  const handleCopyLink = () => {
    navigator.clipboard.writeText(getShareUrl()).then(() => toast.success('Link copied to clipboard!'));
    setShowShareMenu(false);
  };

  // --- Upload panel state ---
  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pendingUpload, setPendingUpload] = useState<string | null>(null); // base64 of just-uploaded image
  // Files waiting their turn behind the "Remove background?" prompt — the
  // picker/drop zone accept many files, but the prompt handles one at a time.
  const [uploadQueue, setUploadQueue] = useState<File[]>([]);
  const [isRemovingBg, setIsRemovingBg] = useState(false);

  // Load user's saved upload library on mount
  useEffect(() => {
    const token = getAuthToken();
    if (!token) return;
    fetch('/api/designs/uploads', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : [])
      .then((uploads: { url: string }[]) => {
        if (uploads.length > 0) {
          setUploadedImages(prev => {
            const existing = new Set(prev);
            const newUrls = uploads.map(u => u.url).filter(u => !existing.has(u));
            return [...newUrls, ...prev];
          });
        }
      })
      .catch(() => {});
  }, []);

  // --- Text panel state ---
  const [textInput, setTextInput] = useState('');
  // Defaults for newly-added text. Tweakable via the Edit Text drawer
  // after placement, so they don't need to be panel controls.
  // Default ~10% of surface width (fontSize 80 ÷ 800 × surfaceWidth). Matches
  // the rough visual scale of a default image element so a fresh text +
  // graphic come in at comparable sizes instead of text feeling tiny.
  const textFontSize = 80;
  const textColor = '#FFFFFF';

  // --- Art panel state ---
  const [artSource, setArtSource] = useState<'designs' | 'clipart'>('designs');
  const [artCategory, setArtCategory] = useState<string | null>(null);
  const [artSearch, setArtSearch] = useState('');
  const [artIcons, setArtIcons] = useState<{ prefix: string; name: string }[]>([]);
  const [artLoading, setArtLoading] = useState(false);
  const [artColor, setArtColor] = useState('#000000');
  const [libraryArt, setLibraryArt] = useState<{ id: number; name: string; image_url: string; category: string }[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [designsCategory, setDesignsCategory] = useState<string>('all');

  // --- Product panel state ---
  const [productSearch, setProductSearch] = useState('');
  const [productCategory, setProductCategory] = useState(''); // CGC picker filter — '' = all
  const [fontsReady, setFontsReady] = useState(0); // bumped when fonts load

  // Fonts also load from the render path (loadGoogleFont on first paint of
  // an element), which has no callback — listen for the browser's own
  // loadingdone so every arrival triggers a re-measure.
  useEffect(() => {
    const onDone = () => setFontsReady(n => n + 1);
    document.fonts.addEventListener('loadingdone', onDone);
    return () => document.fonts.removeEventListener('loadingdone', onDone);
  }, []);

  // A text box measured before its display font arrived was measured with
  // the fallback font's metrics. Re-measure every normal text element when
  // fonts finish loading so boxes snap onto their real glyphs.
  useEffect(() => {
    if (!fontsReady) return;
    setDesignElements(prev => {
      let changed = false;
      const next = prev.map(el => {
        if (el.type !== 'text' || (el.textShape && el.textShape !== 'normal')) return el;
        const w = measureTextWidthPct({
          content: el.content,
          fontSize: el.fontSize ?? 24,
          fontFamily: el.fontFamily,
          letterSpacing: el.letterSpacing,
          wordSpacing: el.wordSpacing,
        });
        if (!Number.isFinite(w) || Math.abs(w - el.width) < 0.5) return el;
        changed = true;
        return { ...el, x: recenteredX(el.x, el.width, w), width: w };
      });
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontsReady]);

  // --- Drag / resize state ---
  // Ref to the inner "product photo + design overlay" surface. Used by the
  // mockup save flow to screenshot exactly what the admin sees instead of
  // running a server-side compose with a placement constant.
  // The design surface is now the product photo itself — elements live
  // anywhere on the shirt. designSurfaceRef and productBgRef both point
  // to the same backdrop div (assigned via a callback ref below) so
  // screenshot save and any future placement helpers all measure against
  // the same box. Mutable refs (RefObject with writable .current).
  const designSurfaceRef = useRef<HTMLDivElement | null>(null);
  const productBgRef = useRef<HTMLDivElement | null>(null);
  // The product photo node — toggled hidden during Save-to-Library so the
  // captured PNG is just the design elements on a transparent background.
  const productImgRef = useRef<HTMLImageElement | null>(null);

  // THE basis for every element coordinate.
  //
  // el.x/el.y/el.width are percentages of the design surface, because that
  // is the box they are rendered into. Pointer math used to measure
  // canvasRef instead — the outer wrapper, which is wider (it carries
  // `md:px-4` and `max-w-*` and centers the surface inside itself). Every
  // drag and resize delta was therefore divided by the wrong width, so
  // artwork lagged the finger by the ratio between the two boxes, and the
  // error changed at each breakpoint. Capture and export always used the
  // surface, so what the customer dragged and what we printed disagreed.
  //
  // Anything converting pixels to canvas-% goes through here.
  const surfaceRect = useCallback(() => {
    const node = designSurfaceRef.current;
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return r.width && r.height ? r : null;
  }, []);

  // Admin-supplied garment photo, per view. Overrides the S&S catalog shot
  // when set — for house blanks, styled flat-lays, or anything the catalog
  // photographs badly. Keyed by view so a custom front doesn't silently
  // become the back as well.
  const [customBlanks, setCustomBlanks] = useState<Record<string, string>>({});
  const [blankUploading, setBlankUploading] = useState(false);
  const blankFileRef = useRef<HTMLInputElement | null>(null);

  // Live width of the design surface (productBg) in px. Text font-size used
  // to derive from CSS cqw units (1% of container width), but html2canvas
  // doesn't resolve cqw correctly — it falls back to a default rem, blowing
  // text up to multiples of its rendered size in the saved output. Switch to
  // a JS-computed px value (fontSize/800 of surfaceWidth) so DOM and capture
  // agree on size to the pixel.
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  useEffect(() => {
    const node = productBgRef.current;
    if (!node) return;
    const measure = () => setSurfaceWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  // Map the photo-space product zone through the object-contain letterbox
  // into surface-space fractions — recomputed when the surface resizes so
  // the decorable-area hint keeps tracking the photo.
  useEffect(() => {
    if (!imgZone) { setProductZone(null); return; }
    const compute = () => {
      const surface = designSurfaceRef.current;
      if (!surface) return;
      const s = surface.getBoundingClientRect();
      if (!s.width || !s.height) return;
      const fit = Math.min(s.width / imgZone.imgW, s.height / imgZone.imgH);
      const fw = imgZone.imgW * fit;
      const fh = imgZone.imgH * fit;
      const fx = (s.width - fw) / 2;
      const fy = (s.height - fh) / 2;
      setProductZone({
        x: (fx + imgZone.x * fw) / s.width,
        y: (fy + imgZone.y * fh) / s.height,
        w: (imgZone.w * fw) / s.width,
        h: (imgZone.h * fh) / s.height,
      });
    };
    // The surface paints a frame after state lands — compute next frame.
    const raf = requestAnimationFrame(compute);
    window.addEventListener('resize', compute);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', compute); };
  }, [imgZone, surfaceWidth]);

  // Per-side placement is kept for forward-compat (the mockup row still
  // stores it as JSONB), but the UI no longer constrains design elements
  // to it. Saving the current state preserves backward compatibility
  // when we re-introduce a non-constraining placement preview later.
  type Placement = { x: number; y: number; width: number; height: number };
  const [placement, setPlacement] = useState<Record<ViewName, Placement>>({
    front: { x: 30, y: 22, width: 40, height: 40 },
    back: { x: 25, y: 18, width: 50, height: 50 },
    sleeve: { x: 70, y: 25, width: 18, height: 18 },
    sleeve_left: { x: 12, y: 25, width: 18, height: 18 },
  });
  const [dragState, setDragState] = useState<{
    elementId: string;
    mode: 'move' | 'resize';
    // Which corner was grabbed. All four used to run the same
    // `startWidth + dx` math, so the three corners that grow leftward or
    // upward resized backwards — drag out and the element shrank.
    corner?: ResizeCorner;
    startMx: number;
    startMy: number;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
    // Text resize scales fontSize with the drag; scaling from the drag-start
    // value avoids compounding rounding across mousemove ticks.
    startFontSize?: number;
    startStretchY?: number;
  } | null>(null);

  // Two-finger pinch-to-scale / rotate on the SELECTED element.
  //
  // Deliberately scoped to the element, not the canvas surface: the surface
  // keeps `touch-action: pinch-zoom` so the browser's own accessibility
  // zoom still works over the largest thing on the page. The element
  // wrapper already sets `touch-action: none`, so two fingers landing on
  // artwork are ours to interpret.
  const [pinchState, setPinchState] = useState<{
    elementId: string;
    startDist: number;
    startAngle: number;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
    startRotation: number;
    startFontSize?: number;
  } | null>(null);

  /* ---------------------------------------------------------------- */
  /*  Product fetching                                                 */
  /* ---------------------------------------------------------------- */

  const { data: productsData, isLoading: productsLoading } = useQuery({
    queryKey: ['design-products', productSearch, productCategory, cgcMode],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '24' });
      if (productSearch) params.set('search', productSearch);
      // S&S apparel + JDS (drinkware / awards / engraving blanks) in one
      // picker. JDS rows carry pseudo ss_id "jds:<sku>" and no colorways.
      // In CGC mode the gift catalog leads — that's what CGC sells.
      const jdsParams = new URLSearchParams({ limit: cgcMode ? '60' : '24' });
      if (productSearch) jdsParams.set('search', productSearch);
      if (productCategory) jdsParams.set('category', productCategory);
      const [ssRes, jdsRes] = await Promise.all([
        // A chosen gift category means the person is browsing gifts, not
        // apparel — skip the S&S fetch so the grid is purely that category.
        productCategory ? Promise.resolve(null) : fetch(`/api/products?${params}`),
        fetch(`/api/products/jds-search?${jdsParams}`).catch(() => null),
      ]);
      if (ssRes && !ssRes.ok) throw new Error('Failed');
      const ss = ssRes ? await ssRes.json() as { products: Product[] } : { products: [] };
      const jds = jdsRes?.ok ? await jdsRes.json() as { products: Product[] } : { products: [] };
      return {
        products: cgcMode
          ? [...jds.products, ...ss.products]
          : [...ss.products, ...jds.products],
      };
    },
  });

  const products = productsData?.products ?? [];

  // Load product once on mount — from URL param or default Gildan
  // Defensive: make absolutely sure the welcome panel is hidden on mobile
  // once we're client-side, regardless of how the initial state resolved.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.innerWidth < 768) setShowWelcome(false);
  }, []);

  const hasLoadedProduct = useRef(false);
  useEffect(() => {
    if (hasLoadedProduct.current) return;
    hasLoadedProduct.current = true;
    // CGC visitors who arrive without a ?product deep link get a flagship
    // gift (the 11oz sublimatable mug), not the default Gildan tee.
    const targetId = initialProductId || (cgcMode ? 'jds:SM11GN' : DEFAULT_PRODUCT_SSID);
    // Catalog historically passed the SS style id, but a stale build (or a
    // sample fallback row) can pass the DB serial id instead. Try by-ssid
    // first; if that 404s, fall back to /products/:id. Either way we land
    // on the right row.
    (async () => {
      try {
        let r = await fetch(`/api/products/by-ssid/${encodeURIComponent(targetId)}`);
        let p = r.ok ? await r.json() : null;
        if (!p && /^\d+$/.test(targetId)) {
          r = await fetch(`/api/products/${encodeURIComponent(targetId)}`);
          p = r.ok ? await r.json() : null;
        }
        if (p) setSelectedProduct(prev => prev || (p as Product));
      } catch { /* keep default empty state */ }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Attach-to-quote mode ────────────────────────────────────────────
  // When ?attachToQuote=<id> is set, fetch the quote so the canvas opens
  // with the customer's uploaded artwork already placed on the quoted
  // product, and keep the customer's name/email around so the saved
  // mockup row can be sent for approval without manual editing.
  const [attachQuote, setAttachQuote] = useState<{ id: number; customer_name?: string | null; customer_email?: string | null } | null>(null);
  useEffect(() => {
    if (!attachToQuoteId) return;
    (async () => {
      try {
        const token = getAuthToken();
        const res = await fetch(`/api/quotes/${encodeURIComponent(attachToQuoteId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const q = await res.json();
        setAttachQuote({ id: q.id, customer_name: q.customer_name, customer_email: q.customer_email });
        setDesignName(`Quote #${q.id}${q.customer_name ? ` — ${q.customer_name}` : ''}`);
        // Seed the customer's artwork as a front image element. Same
        // caveat as the legacy-mockup seed above: we can't translate a
        // product-photo placement into print-area coords, so drop it
        // centered at a comfortable size for the admin to position.
        if (q.design_url) {
          setDesignElements((prev) => (prev.length > 0 ? prev : [{
            id: `quote-${q.id}-design`,
            type: 'image',
            content: q.design_url,
            x: 20,
            y: 20,
            width: 60,
            side: 'front',
          } as DesignElement]));
        }
        // Hydrate the quoted product: the first line item's picked S&S id
        // is studio-native; fall back to the quote's legacy product_id.
        const firstItem = Array.isArray(q.items) ? q.items[0] : null;
        const ssid = firstItem?.picked_product?.ss_id;
        if (ssid) {
          const pRes = await fetch(`/api/products/by-ssid/${encodeURIComponent(ssid)}`);
          if (pRes.ok) { setSelectedProduct(await pRes.json()); return; }
        }
        if (q.product_id) {
          const pRes = await fetch(`/api/products/${encodeURIComponent(q.product_id)}`);
          if (pRes.ok) setSelectedProduct(await pRes.json());
        }
      } catch { /* silent — studio shows blank canvas + picker */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Edit-existing-mockup mode ───────────────────────────────────────
  // When ?editMockup=<id> is set, fetch the mockup row, then:
  //   • hydrate selectedProduct from its product_id (preferring ss_id)
  //   • hydrate canvas dims from design_canvas_inches(_h) if saved
  //   • hydrate designElements from design_elements if saved, else seed
  //     a single image element with graphic_url at the saved placement.
  // Runs once on mount.
  useEffect(() => {
    if (!editMockupId) return;
    (async () => {
      try {
        const token = localStorage.getItem('tsb_token') || '';
        const res = await fetch(`/api/admin/mockups/${editMockupId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const m = await res.json();

        // Show the mockup's saved name in the title box so a re-save
        // round-trips it instead of dropping back to the placeholder.
        if (m.name) setDesignName(m.name);

        // Product hydration: prefer product_ss_id (studio-native lookup) and
        // fall back to the integer product_id for legacy rows. If neither
        // is present, leave selectedProduct null so the admin is prompted
        // to pick one — synthesizing a fake Product from product_image_url
        // looked clever but caused the model-photo bake-in bug for legacy
        // mockups (their product_image_url is a styled product shot, not
        // a flat catalog photo, so re-compositing baked the design twice).
        if (m.product_ss_id) {
          try {
            const pRes = await fetch(`/api/products/by-ssid/${encodeURIComponent(m.product_ss_id)}`);
            if (pRes.ok) setSelectedProduct(await pRes.json());
          } catch { /* fall through */ }
        } else if (m.product_id) {
          try {
            const pRes = await fetch(`/api/products/${m.product_id}`);
            if (pRes.ok) setSelectedProduct(await pRes.json());
          } catch { /* fall through */ }
        }

        if (m.design_canvas_inches) setCanvasInches(Number(m.design_canvas_inches));
        if (m.design_canvas_inches_h) setCanvasInchesH(Number(m.design_canvas_inches_h));
        // Restore per-side placement. Accept either the new
        // {front,back,sleeve} shape or the legacy single rect.
        if (m.placement && typeof m.placement === 'object') {
          const raw = m.placement as Record<string, unknown>;
          const isLegacy = typeof raw.x === 'number' && typeof raw.y === 'number';
          if (isLegacy) {
            const legacy = raw as unknown as { x: number; y: number; width: number; height?: number };
            const rect = { x: legacy.x, y: legacy.y, width: legacy.width, height: legacy.height ?? legacy.width };
            setPlacement({ front: rect, back: rect, sleeve: rect, sleeve_left: rect });
          } else {
            setPlacement((prev) => ({
              front: (raw.front as Placement) || prev.front,
              back: (raw.back as Placement) || prev.back,
              sleeve: (raw.sleeve as Placement) || prev.sleeve,
              sleeve_left: (raw.sleeve_left as Placement) || prev.sleeve_left,
            }));
          }
        }
        if (typeof m.design_color_index === 'number') {
          setSelectedColorIdx(m.design_color_index);
          // The visible product image only honors the chosen swatch when
          // userPickedColor is true; otherwise the studio falls back to
          // the catalog default. Re-opening a saved mockup is an implicit
          // pick, so flip the flag along with the index.
          setUserPickedColor(true);
        }

        if (Array.isArray(m.design_elements) && m.design_elements.length > 0) {
          setDesignElements(m.design_elements as DesignElement[]);
        } else if (m.graphic_url) {
          // Legacy mockup (upload+placement flow): seed one image element.
          // placement on the mockup is in % of PRODUCT image, but the studio
          // canvas is sized to the print area, not the product photo. We
          // can't perfectly translate without knowing the print zone, so
          // we drop the graphic centered on the canvas at a comfortable
          // size — the admin can reposition.
          setDesignElements([{
            id: `mockup-${m.id}-graphic`,
            type: 'image',
            content: m.graphic_url,
            x: 20,
            y: 20,
            width: 60,
            side: 'front',
          } as DesignElement]);
        }
      } catch { /* silent — studio shows blank canvas + picker */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch colors for selected product from S&S API
  const { data: colorsData } = useQuery({
    queryKey: ['product-colors', selectedProduct?.ss_id],
    queryFn: async () => {
      if (!selectedProduct?.ss_id) return { colors: [] };
      const res = await fetch(`/api/products/colors/${selectedProduct.ss_id}`);
      if (!res.ok) return { colors: [] };
      return res.json() as Promise<{ colors: ProductColor[] }>;
    },
    // Non-S&S items (pseudo ids like "jds:<sku>" / "tt:<slug>") have no S&S
    // colorways — skip the fetch; their colors JSONB is used instead.
    enabled: !!selectedProduct?.ss_id && !selectedProduct.ss_id.includes(':'),
    staleTime: 1000 * 60 * 30, // cache 30 min
  });

  const productColors = colorsData?.colors ?? selectedProduct?.colors ?? [];

  // ── 3D wrap preview (drinkware) ──────────────────────────────────────
  // Cylindrical products (mugs, tumblers, bottles) get a "3D" button that
  // captures the flat design overlay and shows it wrapped on a spinning
  // parametric model. Preview only — the flat canvas stays the print file.
  const wrapShape = selectedProduct ? wrapShapeFor(selectedProduct.name, selectedProduct.category) : null;
  const [preview3D, setPreview3D] = useState<{ png: string | null } | null>(null);
  const [preview3DBusy, setPreview3DBusy] = useState(false);
  const openPreview3D = async () => {
    if (preview3DBusy) return;
    setPreview3DBusy(true);
    const prevSelected3D = selectedElementId;
    setSelectedElementId(null);
    try {
      const surface = designSurfaceRef.current;
      const hasElements = designElements.some((e) => (e.side ?? 'front') === currentView);
      let png: string | null = null;
      if (surface && hasElements) {
        await ensureImageFiltersBaked();
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        const html2canvas = (await import('html2canvas')).default;
        const productImg = productImgRef.current;
        const cv = await html2canvas(surface, {
          backgroundColor: null,
          useCORS: true,
          scale: 2,
          logging: false,
          // WHITELIST capture: only design elements belong in the wrap
          // texture. The surface also hosts UI (the "Photo options" pill,
          // the decorable-zone hint, size badges) that must never bake
          // into the 3D wrap, so drop every subtree that neither contains
          // nor sits inside a [data-el-wrapper]. The Fabric renderer draws
          // to its own canvas with no wrappers — fall back to the photo
          // blacklist there.
          ignoreElements: (el) => {
            if (el === productImg) return true;
            if (useFabricRenderer) return isGuideOverlay(el);
            if (el.closest('[data-el-wrapper]')) return false;
            if (el.querySelector('[data-el-wrapper]')) return false;
            return true;
          },
          onclone: clearSurfaceBg,
        });
        png = tightCrop(cv).toDataURL('image/png');
      }
      setPreview3D({ png });
    } catch (err) {
      console.error('[preview3D] capture failed', err);
      setPreview3D({ png: null });
    } finally {
      setSelectedElementId(prevSelected3D);
      setPreview3DBusy(false);
    }
  };
  // Always prefer the per-color S&S colorFrontImage — it's the FLAT garment
  // photo. products.image_url is S&S's "styled product shot", which for many
  // styles is an on-model (person wearing it) photo that reads as noise on
  // the design canvas. image_url is only the last-resort fallback for styles
  // where S&S provides no flat color imagery.
  const selectedColorImage = productColors[selectedColorIdx]?.image || null;
  // While the colors query is in flight for an S&S product, don't paint the
  // styled shot at all — a spinner beats a model photo that blinks away.
  // Non-S&S items never load colors (query disabled) — without the guard the
  // canvas would spin forever waiting on colorsData.
  const colorsLoading = !!selectedProduct?.ss_id && !selectedProduct.ss_id.includes(':') && colorsData === undefined;
  // An uploaded photo outranks the catalog for that view only; the others
  // keep falling back to S&S exactly as before.
  const frontImage = customBlanks.front || selectedColorImage || selectedProduct?.image_url || null;
  const backImage = customBlanks.back
    || productColors[selectedColorIdx]?.backImage || selectedProduct?.back_image_url || frontImage;
  // S&S's flat side shot backs the sleeve view when available.
  const sideImage = customBlanks[currentView === 'sleeve_left' ? 'sleeve_left' : 'sleeve']
    || productColors[selectedColorIdx]?.sideImage || frontImage;
  const isSleeveView = currentView === 'sleeve' || currentView === 'sleeve_left';
  // The S&S side photo shows the RIGHT sleeve toward the camera; the left
  // sleeve view mirrors the same shot.
  const mirrorGarment = currentView === 'sleeve_left';
  const displayImageRaw = currentView === 'back' ? backImage : isSleeveView ? sideImage : frontImage;
  // The garment <img> must be SAME-ORIGIN or the mockup capture can't read
  // its pixels. S&S's CDN sends CORS headers so shirts always worked;
  // SanMar's cdnm.sanmar.com sends none, and html2canvas painted a SanMar
  // towel as a white box in every saved mockup. Route every external
  // garment photo through the image proxy (data: URLs pass through).
  const displayImage = displayImageRaw && /^https?:\/\//i.test(displayImageRaw)
    ? `/api/products/image-proxy?url=${encodeURIComponent(displayImageRaw)}`
    : displayImageRaw;

  // Upload a garment photo for the current view. Goes to Spaces through the
  // same endpoint the studio already uses for design art, so there is no new
  // storage path to secure.
  const uploadCustomBlank = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      hapticWarn();
      toast.error('Pick an image file.');
      return;
    }
    // 20 MB is the express.json limit on the upload route, and base64
    // inflates by a third — fail here with a readable message instead of
    // letting the request bounce off the body parser.
    if (file.size > 12 * 1024 * 1024) {
      hapticWarn();
      toast.error('That image is over 12MB — please shrink it first.');
      return;
    }
    setBlankUploading(true);
    try {
      const dataUrl: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read that file'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/quotes/upload-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: dataUrl,
          filename: `product-photo-${currentView}`,
          customerEmail: 'admin-studio-blank',
        }),
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      const { url } = await res.json();
      if (!url) throw new Error('Upload returned no URL');
      // No success message: the canvas swaps to the new photo, which is
      // the confirmation.
      setCustomBlanks((prev) => ({ ...prev, [currentView]: url }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not upload that photo');
    } finally {
      setBlankUploading(false);
      if (blankFileRef.current) blankFileRef.current.value = '';
    }
  };

  const clearCustomBlank = () => {
    setCustomBlanks((prev) => {
      const next = { ...prev };
      delete next[currentView];
      return next;
    });
  };

  // When loading the default product (no ?product= override) and the user
  // hasn't picked a color yet, snap to "Black" once the colorways resolve.
  // Catalog colorways are usually ordered White → other, which means we'd
  // otherwise land on White by default.
  const hasPickedDefaultBlack = useRef(false);
  useEffect(() => {
    if (hasPickedDefaultBlack.current) return;
    // Applies to ?product= entries too: colorways are usually ordered
    // White-first, and landing on Black beats landing on an arbitrary
    // first color (the flat color image also replaces the on-model
    // styled shot the moment a color is selected).
    if (userPickedColor) return;
    if (!productColors.length) return;
    const blackIdx = productColors.findIndex(
      (c) => typeof c.name === 'string' && /^black$/i.test(c.name),
    );
    if (blackIdx >= 0 && blackIdx !== selectedColorIdx) {
      setSelectedColorIdx(blackIdx);
      setUserPickedColor(true);
    }
    hasPickedDefaultBlack.current = true;
  }, [productColors, initialProductId, userPickedColor, selectedColorIdx]);

  /* ---------------------------------------------------------------- */
  /*  Toolbar toggle                                                   */
  /* ---------------------------------------------------------------- */

  const toggleTool = useCallback((tool: ToolName) => {
    setShowWelcome(false);
    setActiveTool(prev => (prev === tool ? null : tool));
  }, []);

  /* ---------------------------------------------------------------- */
  /*  Design element helpers                                           */
  /* ---------------------------------------------------------------- */

  const addDesignElement = useCallback((el: Omit<DesignElement, 'id'>, opts?: { keepPanelOpen?: boolean }) => {
    // Tag the new element with whichever side the user is currently viewing.
    // Front/back/sleeve elements live in the same flat array but we filter
    // by `el.side` at render and print time so each side has its own design.
    const newEl: DesignElement = { ...el, side: el.side ?? currentView, id: Date.now().toString() + Math.random().toString(36).slice(2) };
    setDesignElements(prev => [...prev, newEl]);
    setSelectedElementId(newEl.id);
    // Auto-close the tool panel after add — except when the caller opts out.
    // Text wants to stay open so users can keep adding lines without
    // re-opening the panel; uploads and AI/library inserts close because
    // each one represents "I'm done with that tool."
    if (!opts?.keepPanelOpen) setActiveTool(null);
  }, [currentView]);

  const removeElement = useCallback((id: string) => {
    setDesignElements(prev => prev.filter(e => e.id !== id));
    setSelectedElementId(prev => (prev === id ? null : prev));
  }, []);

  const updateElement = useCallback((id: string, updates: Partial<DesignElement>) => {
    setDesignElements(prev => prev.map(el => {
      if (el.id !== id) return el;
      const merged = { ...el, ...updates };
      // Text boxes derive their width from the rendered glyphs. Whenever an
      // update touches something that changes glyph metrics, re-measure and
      // keep the visual center where it was. Shaped text scales itself to
      // the box (SVG), so only 'normal' text syncs.
      const touchesMetrics =
        'content' in updates || 'fontSize' in updates || 'fontFamily' in updates ||
        'letterSpacing' in updates || 'wordSpacing' in updates || 'textShape' in updates;
      if (
        merged.type === 'text' &&
        (!merged.textShape || merged.textShape === 'normal') &&
        touchesMetrics
      ) {
        const w = measureTextWidthPct({
          content: merged.content,
          fontSize: merged.fontSize ?? 24,
          fontFamily: merged.fontFamily,
          letterSpacing: merged.letterSpacing,
          wordSpacing: merged.wordSpacing,
        });
        if (Number.isFinite(w)) {
          merged.x = recenteredX(merged.x, merged.width, w);
          merged.width = w;
        }
      }
      return merged;
    }));
  }, []);

  const duplicateElement = useCallback((id: string) => {
    setDesignElements(prev => {
      const el = prev.find(e => e.id === id);
      if (!el) return prev;
      const newEl = { ...el, id: Date.now().toString() + Math.random().toString(36).slice(2), x: el.x + 5, y: el.y + 5 };
      return [...prev, newEl];
    });
  }, []);

  // Layer z-order (array order = paint order; last item = top)
  const bringForward = useCallback((id: string) => {
    setDesignElements(prev => {
      const idx = prev.findIndex(e => e.id === id);
      if (idx < 0 || idx >= prev.length - 1) return prev;
      const n = [...prev]; [n[idx], n[idx + 1]] = [n[idx + 1]!, n[idx]!]; return n;
    });
  }, []);
  const sendBackward = useCallback((id: string) => {
    setDesignElements(prev => {
      const idx = prev.findIndex(e => e.id === id);
      if (idx <= 0) return prev;
      const n = [...prev]; [n[idx], n[idx - 1]] = [n[idx - 1]!, n[idx]!]; return n;
    });
  }, []);
  const bringToFront = useCallback((id: string) => {
    setDesignElements(prev => {
      const el = prev.find(e => e.id === id);
      if (!el) return prev;
      return [...prev.filter(e => e.id !== id), el];
    });
  }, []);
  const sendToBack = useCallback((id: string) => {
    setDesignElements(prev => {
      const el = prev.find(e => e.id === id);
      if (!el) return prev;
      return [el, ...prev.filter(e => e.id !== id)];
    });
  }, []);

  // Center every element on the current side around the canvas midpoint.
  // Computes the collective bounding box, finds its center, shifts all
  // elements by the delta needed to land that center at (50, 50). Preserves
  // RELATIVE positioning between elements.
  //
  // Bounding-box height: el.height when free-resize has set one (shapes,
  // stretched images), else el.width (assume square — close enough for a
  // "center this" gesture; users tweak after if needed).
  const centerAllOnCanvas = useCallback(() => {
    setDesignElements(prev => {
      const onSide = prev.filter(e => (e.side ?? 'front') === currentView);
      if (onSide.length === 0) return prev;
      const heightOf = (el: DesignElement) => el.height ?? el.width;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const el of onSide) {
        minX = Math.min(minX, el.x);
        maxX = Math.max(maxX, el.x + el.width);
        minY = Math.min(minY, el.y);
        maxY = Math.max(maxY, el.y + heightOf(el));
      }
      const dx = 50 - (minX + maxX) / 2;
      const dy = 50 - (minY + maxY) / 2;
      // No-op if everything's already centered (within 0.5%).
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return prev;
      return prev.map(el =>
        (el.side ?? 'front') === currentView
          ? { ...el, x: el.x + dx, y: el.y + dy }
          : el,
      );
    });
  }, [currentView]);

  /* ---------------------------------------------------------------- */
  /*  File upload handler                                              */
  /* ---------------------------------------------------------------- */

  const handleFile = useCallback((file: File) => {
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    if (isSvg) {
      // Rasterize SVGs immediately. Left as an SVG data URL, the canvas
      // export dies on Safari: an <svg> without explicit width/height has
      // naturalWidth 0 there, drawImage paints nothing, and the quote's
      // graphic files come out solid white (quote #135). Injecting the
      // viewBox size and converting to PNG here makes every later step —
      // autocrop, mockup, graphic export — see an ordinary bitmap.
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          let text = reader.result as string;
          const viewBox = text.match(/viewBox\s*=\s*["']\s*[\d.eE+-]+[\s,]+[\d.eE+-]+[\s,]+([\d.eE+-]+)[\s,]+([\d.eE+-]+)/);
          const hasW = /<svg[^>]*\swidth\s*=/i.test(text);
          const hasH = /<svg[^>]*\sheight\s*=/i.test(text);
          if (viewBox && (!hasW || !hasH)) {
            text = text.replace(/<svg/i, `<svg width="${viewBox[1]}" height="${viewBox[2]}"`);
          }
          const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const i = new window.Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('SVG failed to load'));
            i.src = url;
          });
          const w = img.naturalWidth || 1500;
          const h = img.naturalHeight || 1500;
          // Print art wants resolution: scale the longest edge up to 2000px.
          const scale = Math.min(2000 / Math.max(w, h), 4);
          const cv = document.createElement('canvas');
          cv.width = Math.round(w * scale);
          cv.height = Math.round(h * scale);
          const ctx = cv.getContext('2d');
          if (!ctx) throw new Error('no 2d context');
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          URL.revokeObjectURL(url);
          // A canvas that stayed fully blank means the SVG never painted —
          // refuse it rather than quietly quoting a white square.
          const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
          let painted = false;
          for (let i = 3; i < px.length; i += 4) { if (px[i]! > 8) { painted = true; break; } }
          if (!painted) throw new Error('SVG rendered empty');
          setPendingUpload(cv.toDataURL('image/png'));
        } catch (e) {
          console.error('[upload] SVG rasterize failed:', e);
          toast.error('That SVG could not be read. Please export it as a PNG and upload that instead.');
        }
      };
      reader.readAsText(file);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result as string;
      setPendingUpload(base64); // Show the "Remove background?" prompt
    };
    reader.readAsDataURL(file);
  }, []);

  // Feed the queue into handleFile whenever the prompt is free. Every path
  // out of the prompt (keep, remove-bg, thumbnail re-pick) ends with
  // setPendingUpload(null), so this drains reliably.
  useEffect(() => {
    if (pendingUpload || uploadQueue.length === 0) return;
    const [next, ...rest] = uploadQueue;
    setUploadQueue(rest);
    handleFile(next!);
  }, [pendingUpload, uploadQueue, handleFile]);

  const handleFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    // Snapshot now: a file input's FileList is live, and the caller clears
    // input.value right after this call — by the time React runs the state
    // updater the list would already be empty (drag-drop was unaffected).
    const picked = Array.from(files);
    setUploadQueue((q) => [...q, ...picked]);
  }, []);

  const finishUpload = useCallback(async (imageUrl: string) => {
    setUploadedImages(prev => [...prev, imageUrl]);
    setPendingUpload(null);
    // Drop the graphic straight onto the canvas so the user doesn't have to
    // tap the Uploaded-grid thumbnail afterwards (this was confusing on
    // mobile where the grid was hidden behind the panel/keyboard).
    addDesignElement({ type: 'image', x: 25, y: 20, width: 30, content: imageUrl });
    // Belt-and-suspenders: always close the Upload panel so the canvas is
    // visible immediately.
    setActiveTool(null);
    // Save to user's upload library if logged in. Skip images that are
    // already hosted URLs (re-picked library items) — resaving them sent
    // the URL string through base64 decoding and stored garbage.
    const token = getAuthToken();
    if (token && !/^https?:\/\//i.test(imageUrl)) {
      try {
        const res = await fetch('/api/designs/uploads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ imageBase64: imageUrl, filename: 'design-upload' }),
        });
        if (res.ok) {
          const saved = await res.json();
          // Replace the local URL with the Spaces URL
          setUploadedImages(prev => prev.map(u => u === imageUrl ? saved.url : u));
        }
      } catch { /* silently fail — local version still works */ }
    }
  }, [addDesignElement]);

  // Trim fully-transparent pixels around an image. Returns a new data URL
  // cropped to the bounding box of non-transparent pixels, plus the crop
  // ratios so callers can resize the placed element proportionally.
  async function autoCropTransparent(dataUrl: string, alphaThreshold = 64): Promise<{ dataUrl: string; widthRatio: number; heightRatio: number }> {
    console.log('[autocrop] start, src prefix:', dataUrl.slice(0, 40));
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new window.Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('image failed to load for autocrop'));
      i.src = dataUrl;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    console.log('[autocrop] loaded', w, 'x', h);
    if (!w || !h) throw new Error(`autocrop: image has zero dimensions (${w}x${h})`);

    const src = document.createElement('canvas');
    src.width = w;
    src.height = h;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    if (!sctx) throw new Error('autocrop: failed to get 2d context');
    sctx.drawImage(img, 0, 0);

    let data: Uint8ClampedArray;
    try {
      data = sctx.getImageData(0, 0, w, h).data;
    } catch (e) {
      throw new Error(`autocrop: getImageData threw: ${(e as Error).message}`);
    }

    // Count opaque pixels per row and per column. A row/column is considered
    // "empty" if fewer than `minCount` of its pixels exceed alphaThreshold.
    // This prevents a handful of stray semi-transparent pixels from extending
    // the bounding box past where the actual subject ends.
    const rowCounts = new Uint32Array(h);
    const colCounts = new Uint32Array(w);
    for (let y = 0; y < h; y++) {
      const rowStart = y * w * 4;
      for (let x = 0; x < w; x++) {
        const a = data[rowStart + x * 4 + 3]!;
        if (a > alphaThreshold) {
          rowCounts[y]!++;
          colCounts[x]!++;
        }
      }
    }
    // Require at least 0.3% of the shorter side in opaque pixels per row/col
    const minCount = Math.max(2, Math.round(Math.min(w, h) * 0.003));

    let minY = 0; while (minY < h && rowCounts[minY]! < minCount) minY++;
    let maxY = h - 1; while (maxY >= 0 && rowCounts[maxY]! < minCount) maxY--;
    let minX = 0; while (minX < w && colCounts[minX]! < minCount) minX++;
    let maxX = w - 1; while (maxX >= 0 && colCounts[maxX]! < minCount) maxX--;

    console.log('[autocrop] bounds', { minX, minY, maxX, maxY, alphaThreshold, minCount });
    if (maxX < 0 || maxY < 0 || maxX < minX || maxY < minY) {
      console.warn('[autocrop] no opaque pixels found — returning original');
      return { dataUrl, widthRatio: 1, heightRatio: 1 };
    }
    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    if (cropW === w && cropH === h) {
      console.log('[autocrop] already tight');
      return { dataUrl, widthRatio: 1, heightRatio: 1 };
    }
    const out = document.createElement('canvas');
    out.width = cropW;
    out.height = cropH;
    const octx = out.getContext('2d');
    if (!octx) throw new Error('autocrop: failed to get output context');
    octx.drawImage(src, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
    const result = out.toDataURL('image/png');
    console.log('[autocrop] cropped to', cropW, 'x', cropH, 'ratio', cropW / w);
    return { dataUrl: result, widthRatio: cropW / w, heightRatio: cropH / h };
  }

  const handleRemoveBg = useCallback(async () => {
    if (!pendingUpload) return;
    // Snapshot + close the dialog immediately so the UI feels responsive.
    // The original image goes onto the canvas right away; once the
    // background-removed version arrives we swap it in.
    const original = pendingUpload;
    setPendingUpload(null);
    finishUpload(original);
    setIsRemovingBg(true);
    showDebugToast('Rm BG: starting (upload flow)...');

    try {
      // Re-picked library thumbnails hold a hosted https URL, not base64 —
      // sending one through the imageBase64 path made the server base64-
      // decode the URL string into a 75-byte garbage "PNG". Pass URLs
      // straight to /remove-bg as imageUrl instead.
      let bgBody: Record<string, string> = /^https?:\/\//i.test(original)
        ? { imageUrl: original }
        : { imageBase64: original };
      // Upload base64 to DO Spaces first so the /remove-bg call passes a
      // tiny imageUrl instead of a multi-MB base64 body.
      if (bgBody.imageBase64) {
        try {
          const up = await fetch('/api/quotes/upload-design', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: original, filename: 'studio-upload.png', customerEmail: 'studio-anonymous' }),
          });
          if (up.ok) {
            const d = await up.json();
            if (d.url) bgBody = { imageUrl: d.url };
          }
        } catch { /* fall back to base64 */ }
      }

      showDebugToast(bgBody.imageUrl ? 'Rm BG: uploaded, calling Replicate...' : 'Rm BG: calling Replicate (base64)...');
      const res = await fetch('/api/design/remove-bg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bgBody),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed (${res.status})`);
      }
      const data = await res.json();
      if (data.imageBase64) {
        showDebugToast('Rm BG: got cutout, cropping...');
        // Crop away the now-transparent padding so the subject fills the
        // image bounds. Also shrink the placed element's width by the crop
        // ratio so the subject stays roughly the same visual size on the
        // t-shirt.
        let cutout = data.imageBase64 as string;
        let widthRatio = 1;
        try {
          const cropped = await autoCropTransparent(cutout);
          cutout = cropped.dataUrl;
          widthRatio = cropped.widthRatio;
        } catch (cropErr) {
          console.warn('[autocrop] failed, using uncropped cutout:', cropErr);
          showDebugToast(`Rm BG: crop failed (${cropErr instanceof Error ? cropErr.message : 'unknown'})`);
        }

        setDesignElements((prev) => prev.map((el) =>
          el.type === 'image' && el.content === original
            ? { ...el, content: cutout, width: Math.max(5, el.width * widthRatio) }
            : el
        ));
        setUploadedImages((prev) => prev.map((u) => (u === original ? cutout : u)));
        showDebugToast(`Rm BG done · ratio=${widthRatio.toFixed(3)}`);
      } else {
        showDebugToast('Rm BG: no imageBase64 in response');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[remove-bg] failed:', msg);
      showDebugToast(`Rm BG FAILED: ${msg}`);
      toast.error(`Background removal failed: ${msg}. Keeping the original image.`);
    } finally {
      setIsRemovingBg(false);
    }
  }, [pendingUpload, finishUpload]);

  const handleKeepOriginal = useCallback(() => {
    if (pendingUpload) finishUpload(pendingUpload);
  }, [pendingUpload, finishUpload]);

  const placeImageOnCanvas = useCallback((url: string) => {
    addDesignElement({ type: 'image', x: 25, y: 20, width: 30, content: url });
  }, [addDesignElement]);

  // Listen for chat-widget "Add to Canvas" events
  useEffect(() => {
    function handleAddToCanvas(e: Event) {
      const detail = (e as CustomEvent<{ imageUrl?: string }>).detail;
      if (detail?.imageUrl) {
        placeImageOnCanvas(detail.imageUrl);
      }
    }
    window.addEventListener('tsb:add-to-canvas', handleAddToCanvas);
    return () => window.removeEventListener('tsb:add-to-canvas', handleAddToCanvas);
  }, [placeImageOnCanvas]);

  // Remove background from an image already on the canvas
  const [canvasRemovingBg, setCanvasRemovingBg] = useState(false);
  function showDebugToast(text: string) {
    try {
      const n = document.createElement('div');
      n.textContent = text;
      n.style.cssText = 'position:fixed;bottom:70px;left:50%;transform:translateX(-50%);background:#000c;color:#fff;padding:6px 10px;border-radius:8px;z-index:9999;font:12px sans-serif;max-width:90vw;text-align:center;';
      document.body.appendChild(n);
      setTimeout(() => n.remove(), 6000);
    } catch { /* ignore */ }
  }

  const removeBgOnCanvas = async (elementId: string) => {
    const el = designElements.find(e => e.id === elementId);
    if (!el || el.type !== 'image') { showDebugToast('Rm BG: no image selected'); return; }
    setCanvasRemovingBg(true);
    showDebugToast('Rm BG: starting...');
    try {
      // If the image is still a data URL, upload it to Spaces first so we
      // don't send a huge base64 body to /remove-bg.
      let body: Record<string, string>;
      if (el.content.startsWith('data:')) {
        try {
          const up = await fetch('/api/quotes/upload-design', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: el.content, filename: 'studio-source.png', customerEmail: 'studio-anonymous' }),
          });
          if (up.ok) {
            const d = await up.json();
            body = d.url ? { imageUrl: d.url } : { imageBase64: el.content };
          } else {
            body = { imageBase64: el.content };
          }
        } catch {
          body = { imageBase64: el.content };
        }
      } else {
        body = { imageUrl: el.content };
      }

      const resp = await fetch('/api/design/remove-bg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'Failed' }));
        throw new Error((err as { error?: string }).error || 'Failed');
      }
      const data = await resp.json() as { imageBase64: string };

      // Auto-crop the transparent padding so the subject fills the element.
      let cutout = data.imageBase64;
      let widthRatio = 1;
      let cropResult = '(not run)';
      try {
        const cropped = await autoCropTransparent(cutout);
        cutout = cropped.dataUrl;
        widthRatio = cropped.widthRatio;
        cropResult = `cropped ratio=${cropped.widthRatio.toFixed(3)}`;
      } catch (cropErr) {
        console.warn('[autocrop] failed on canvas Rm BG:', cropErr);
        cropResult = `FAILED: ${(cropErr as Error).message}`;
      }
      (window as unknown as { __tsbLastCrop?: string }).__tsbLastCrop = cropResult;
      showDebugToast(`Rm BG done · ${cropResult}`);
      updateElement(elementId, {
        content: cutout,
        width: Math.max(5, el.width * widthRatio),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[canvas Rm BG] failed:', err);
      showDebugToast(`Rm BG FAILED: ${msg}`);
    } finally {
      setCanvasRemovingBg(false);
    }
  };

  /* ---------------------------------------------------------------- */
  /*  Text handler                                                     */
  /* ---------------------------------------------------------------- */

  const addTextToCanvas = useCallback(() => {
    if (!textInput.trim()) return;
    // After add, leave the new element SELECTED so the Edit Text side
    // panel opens automatically — that's where the user goes next 95% of
    // the time to set font / color / shape / size. addDesignElement
    // closes the Add Text panel; selecting the new element flips the
    // showTextEditor flag and the Edit Text panel takes its place.
    // Box width derives from the glyphs (was a hardcoded 40% that "HI" and
    // "CONGRATULATIONS" both got, letting text paint past its own box).
    const content = textInput.trim();
    // Default size adapts to the detected product area (JDS items): text
    // starts at ~55% of the ITEM's width, not the whole photo — the old
    // fixed default dwarfed keychains and medallions. Never scales UP
    // past the standard default; on garments nothing changes.
    let fontSize = textFontSize;
    if (productZone) {
      const at80 = measureTextWidthPct({ content, fontSize: textFontSize, fontFamily: 'Inter' });
      const target = productZone.w * 100 * 0.55;
      if (Number.isFinite(at80) && at80 > 0) {
        fontSize = Math.max(8, textFontSize * Math.min(1, target / at80));
      }
    }
    const measured = measureTextWidthPct({
      content,
      fontSize,
      fontFamily: 'Inter',
    });
    const width = Number.isFinite(measured) ? measured : 40;
    addDesignElement({
      type: 'text',
      x: productZone
        ? productZone.x * 100 + (productZone.w * 100 - width) / 2
        : Math.max(0, 50 - width / 2),
      y: productZone ? productZone.y * 100 + productZone.h * 100 * 0.35 : 22,
      width,
      content,
      fontSize,
      color: textColor,
      fontFamily: 'Inter',
      rotation: 0,
      textAlign: 'center',
      outline: false,
    });
    setTextInput('');
    // Blur the focused input so the mobile keyboard dismisses — without
    // this, the Edit Text panel opens behind a still-up keyboard.
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [textInput, textFontSize, textColor, addDesignElement, productZone]);

  /* ---------------------------------------------------------------- */
  /*  Drag / Resize handlers                                           */
  /* ---------------------------------------------------------------- */

  const startDrag = useCallback((clientX: number, clientY: number, elementId: string, mode: 'move' | 'resize', corner?: ResizeCorner) => {
    setSelectedElementId(elementId);
    // Confirm the grab in the hand. This is the single highest-value
    // haptic in the studio: without it there is no feedback that a touch
    // actually caught the element rather than the canvas behind it.
    hapticLight();
    // On mobile, auto-close any open tool panel when the user grabs an
    // element — otherwise the sheet covers the canvas during drag.
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setActiveTool(null);
    }
    const el = designElements.find(d => d.id === elementId);
    if (!el) return;
    // Height in canvas-% terms. Shapes (and images already free-resized)
    // carry an explicit height. Otherwise measure the rendered wrapper —
    // an image's natural aspect and a text block's fontSize × lines aren't
    // knowable from state alone, and the free-resize math needs the real
    // visual height to anchor the drag.
    let startHeight = el.height ?? el.width;
    const c = surfaceRect();
    if (el.height == null && c && designSurfaceRef.current) {
      const node = designSurfaceRef.current.querySelector(`[data-el-id="${CSS.escape(elementId)}"]`);
      if (node) {
        startHeight = (node.getBoundingClientRect().height / c.height) * 100;
      }
    }
    setDragState({
      elementId,
      mode,
      corner,
      startMx: clientX,
      startMy: clientY,
      startX: el.x,
      startY: el.y,
      startWidth: el.width,
      startHeight,
      startFontSize: el.type === 'text' ? (el.fontSize ?? 24) : undefined,
      startStretchY: el.type === 'text' ? (el.stretchY ?? 1) : undefined,
    });
  }, [designElements, surfaceRect]);

  const handleElementMouseDown = useCallback((e: React.MouseEvent, elementId: string, mode: 'move' | 'resize', corner?: ResizeCorner) => {
    e.stopPropagation();
    e.preventDefault();
    startDrag(e.clientX, e.clientY, elementId, mode, corner);
  }, [startDrag]);

  // Measure the two-finger span and angle. Both gestures key off these.
  const touchGeometry = (a: React.Touch | Touch, b: React.Touch | Touch) => ({
    dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
    angle: (Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) * 180) / Math.PI,
  });

  const startPinch = useCallback((e: React.TouchEvent, elementId: string) => {
    const [a, b] = [e.touches[0], e.touches[1]];
    if (!a || !b) return;
    const el = designElements.find(d => d.id === elementId);
    if (!el) return;
    setSelectedElementId(elementId);
    // A pinch supersedes any single-finger drag already in flight —
    // otherwise the first finger keeps translating while the pair scales.
    setDragState(null);
    if (typeof window !== 'undefined' && window.innerWidth < 768) setActiveTool(null);

    // Same height derivation as startDrag: images and text have no stored
    // height, so measure the rendered box or the scale anchor is wrong.
    let startHeight = el.height ?? el.width;
    const c = surfaceRect();
    if (el.height == null && c && designSurfaceRef.current) {
      const node = designSurfaceRef.current.querySelector(`[data-el-id="${CSS.escape(elementId)}"]`);
      if (node) startHeight = (node.getBoundingClientRect().height / c.height) * 100;
    }

    const { dist, angle } = touchGeometry(a, b);
    hapticLight();
    setPinchState({
      elementId,
      startDist: dist || 1,
      startAngle: angle,
      startX: el.x,
      startY: el.y,
      startWidth: el.width,
      startHeight,
      startRotation: el.rotation ?? 0,
      startFontSize: el.type === 'text' ? (el.fontSize ?? 24) : undefined,
    });
  }, [designElements, surfaceRect]);

  const handleElementTouchStart = useCallback((e: React.TouchEvent, elementId: string, mode: 'move' | 'resize', corner?: ResizeCorner) => {
    e.stopPropagation();
    if (e.touches.length >= 2) {
      startPinch(e, elementId);
      return;
    }
    const touch = e.touches[0];
    if (touch) startDrag(touch.clientX, touch.clientY, elementId, mode, corner);
  }, [startDrag, startPinch]);

  useEffect(() => {
    if (!dragState) return;

    const handleMouseMove = (e: MouseEvent) => {
      const rect = surfaceRect();
      if (!rect) return;
      const { elementId, mode, corner, startMx, startMy, startX, startY, startWidth, startHeight, startFontSize, startStretchY } = dragState;
      // A left-edge corner grows when the pointer moves LEFT, and a top-edge
      // corner grows when it moves UP, so those deltas invert. Default to
      // bottom-right (+1/+1) when no corner was passed, which is how every
      // corner behaved before.
      const growX = corner?.includes('left') ? -1 : 1;
      const growY = corner?.includes('top') ? -1 : 1;
      // Dragging a left/top corner moves the origin too — the opposite
      // corner has to stay put, so x shifts by whatever width was gained.
      const movesOriginX = growX === -1;
      const movesOriginY = growY === -1;

      if (mode === 'move') {
        const dx = ((e.clientX - startMx) / rect.width) * 100;
        const dy = ((e.clientY - startMy) / rect.height) * 100;
        setDesignElements(prev =>
          prev.map(el =>
            el.id === elementId
              // Text may sit partly off-canvas (wide boxes need negative x
              // to center); other elements stay within the surface.
              ? {
                  ...el,
                  x: el.type === 'text'
                    ? Math.max(-200, Math.min(95, startX + dx))
                    : Math.max(0, Math.min(90, startX + dx)),
                  y: Math.max(0, Math.min(90, startY + dy)),
                }
              : el,
          ),
        );
      } else {
        const dx = (((e.clientX - startMx) / rect.width) * 100) * growX;
        const dy = (((e.clientY - startMy) / rect.height) * 100) * growY;
        const shiftHeld = e.shiftKey;
        setDesignElements(prev =>
          prev.map(el => {
            if (el.id !== elementId) return el;
            // Every element type free-resizes on both axes — pulling a
            // corner changes the aspect ratio. Shift preserves the
            // ORIGINAL aspect ratio (Photoshop convention).
            if (el.type === 'shape' || el.type === 'image') {
              const maxW = el.type === 'shape' ? 100 : 80;
              const newW = Math.max(5, Math.min(maxW, startWidth + dx));
              const newH = shiftHeld
                ? newW * (startHeight / startWidth)
                : Math.max(5, Math.min(100, startHeight + dy));
              return {
                ...el,
                width: newW,
                height: newH,
                // Pin the opposite corner. newW is already clamped, so
                // using it (not dx) keeps the anchor honest at the limits.
                ...(movesOriginX ? { x: startX + (startWidth - newW) } : null),
                ...(movesOriginY ? { y: startY + (startHeight - newH) } : null),
              };
            }
            // Text can grow well past the old 80% cap — the user decides
            // how much of the product the text covers, not the box.
            const newW = Math.max(5, Math.min(300, startWidth + dx));
            if ((!el.textShape || el.textShape === 'normal') && startFontSize) {
              // Resizing text scales the glyphs with the box (it used to
              // change only the invisible box, leaving the text untouched).
              // Width is then re-measured from the scaled fontSize so boxes
              // that had drifted from their glyphs snap back onto them.
              const newFontSize = Math.max(4, startFontSize * (newW / startWidth));
              const measured = measureTextWidthPct({
                content: el.content,
                fontSize: newFontSize,
                fontFamily: el.fontFamily,
                letterSpacing: el.letterSpacing,
                wordSpacing: el.wordSpacing,
              });
              // Vertical drag stretches the glyphs (scaleY) so the box
              // height tracks the corner. Natural height already grew by
              // the fontSize scale, so divide it back out — the stretch
              // only captures the ratio change relative to the drag start.
              const widthScale = newFontSize / startFontSize;
              const newH = Math.max(1, startHeight + dy);
              const newStretch = shiftHeld
                ? (startStretchY ?? 1)
                : Math.max(0.25, Math.min(4,
                    (startStretchY ?? 1) * (newH / startHeight) / widthScale));
              const finalW = Number.isFinite(measured) ? measured : newW;
              return {
                ...el,
                fontSize: newFontSize,
                width: finalW,
                stretchY: newStretch,
                // Anchor off the MEASURED width, not newW — the glyph
                // re-measure above can disagree with the box, and pinning
                // to the wrong number makes the text creep sideways.
                ...(movesOriginX ? { x: startX + (startWidth - finalW) } : null),
                ...(movesOriginY ? { y: startY + (startHeight - newH) } : null),
              };
            }
            return {
              ...el,
              width: newW,
              ...(movesOriginX ? { x: startX + (startWidth - newW) } : null),
            };
          }),
        );
      }
    };

    const handleMouseUp = () => setDragState(null);

    const handleTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      // Block the browser's default pan/scroll while we're dragging an
      // element. Without this, single-finger drags both moved the element
      // and scrolled the page on mobile, making the canvas unusable.
      e.preventDefault();
      handleMouseMove({ clientX: touch.clientX, clientY: touch.clientY } as MouseEvent);
    };
    // Touch only — a mouse drop gets no haptic, and firing this from
    // handleMouseUp would buzz twice on devices that synthesize both.
    const handleTouchEnd = () => {
      hapticMedium();
      setDragState(null);
    };
    const handleDragCancel = () => setDragState(null);

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd);
    // An interrupted touch (incoming call, Control Center swipe, the system
    // stealing the gesture) fires touchcancel and NOT touchend. Without
    // this the drag never ends: the element stays welded to the finger and
    // the preventDefault in handleTouchMove keeps blocking page scroll.
    // No haptic on cancel — the drag was interrupted, not committed.
    window.addEventListener('touchcancel', handleDragCancel);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleDragCancel);
    };
  }, [dragState, surfaceRect]);

  // Pinch-to-scale + two-finger rotate. Listeners go on the window, not
  // the element, so the gesture survives fingers drifting off the artwork
  // mid-pinch — which they always do as it grows.
  useEffect(() => {
    if (!pinchState) return;
    const {
      elementId, startDist, startAngle, startX, startY,
      startWidth, startHeight, startRotation, startFontSize,
    } = pinchState;

    const onMove = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]];
      if (!a || !b) return;
      e.preventDefault();
      const { dist, angle } = touchGeometry(a, b);

      // Clamp the scale per-gesture so a frantic pinch can't send an
      // element to 0.05% or past the canvas in one frame.
      const scale = Math.max(0.1, Math.min(10, dist / startDist));
      let rotation = startRotation + (angle - startAngle);
      // Snap near the cardinals. Getting a design exactly straight by hand
      // is impossible, and crooked-by-two-degrees is what gets reprinted.
      const nearest = Math.round(rotation / 90) * 90;
      if (Math.abs(rotation - nearest) <= 3) {
        if (rotation !== nearest) hapticSnap();
        rotation = nearest;
      }
      // Keep rotation readable in the inspector rather than unbounded.
      rotation = ((rotation % 360) + 360) % 360;

      setDesignElements(prev => prev.map(el => {
        if (el.id !== elementId) return el;
        const maxW = el.type === 'shape' ? 100 : el.type === 'text' ? 300 : 80;
        const newW = Math.max(5, Math.min(maxW, startWidth * scale));
        // Derive the realised scale from the CLAMPED width so height and
        // font stop growing at the same moment width does.
        const applied = newW / startWidth;
        const newH = Math.max(5, Math.min(100, startHeight * applied));
        // Pinch scales about the element's centre — the midpoint between
        // the fingers is the natural anchor, and anchoring at the
        // top-left makes the art crawl away from the hand.
        const x = startX + (startWidth - newW) / 2;
        const y = startY + (startHeight - newH) / 2;

        if (el.type === 'text' && startFontSize) {
          const fontSize = Math.max(4, startFontSize * applied);
          const measured = measureTextWidthPct({
            content: el.content,
            fontSize,
            fontFamily: el.fontFamily,
            letterSpacing: el.letterSpacing,
            wordSpacing: el.wordSpacing,
          });
          const finalW = Number.isFinite(measured) ? measured : newW;
          return {
            ...el,
            fontSize,
            width: finalW,
            rotation,
            x: startX + (startWidth - finalW) / 2,
            y,
          };
        }
        return { ...el, width: newW, height: newH, rotation, x, y };
      }));
    };

    // Lifting either finger ends the gesture. Resuming with one finger
    // would otherwise jump the element, because the drag handlers never
    // saw a touchstart and have no anchor.
    const onEnd = () => setPinchState(null);

    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, [pinchState]);

  /* ---------------------------------------------------------------- */
  /*  Tool definitions for the left toolbar                            */
  /* ---------------------------------------------------------------- */

  const tools: { name: ToolName | 'ai'; icon: typeof Upload; label: string }[] = [
    { name: 'upload', icon: Upload, label: 'Upload' },
    { name: 'text', icon: Type, label: 'Add Text' },
    { name: 'art', icon: Image, label: 'Add Art' },
    { name: 'shapes', icon: Square, label: 'Shapes' },
    { name: 'ai', icon: Sparkles, label: 'AI\nDesign' },
    { name: 'details', icon: Shirt, label: 'Change\nColor' },
    { name: 'products', icon: Move, label: 'Change\nProducts' },
  ];

  /* ---------------------------------------------------------------- */
  /*  Render: Top Header Bar                                           */
  /* ---------------------------------------------------------------- */

  const headerBar = (
    <header className="fixed top-0 left-0 right-0 z-50 flex h-16 items-center justify-between border-b border-gray-200 bg-white px-4">
      {/* Left */}
      <div className="flex items-center gap-3">
        {/* Back: when the studio was launched from admin (new/edit mockup
            or attach-to-invoice), go back to the admin section that sent
            us here instead of falling through to the homepage. */}
        {whitelabelBackUrl ? (
          // Whitelabel: back to the referring store (external URL).
          <a
            href={whitelabelBackUrl}
            className="text-gray-500 hover:text-gray-900 transition"
            title="Back"
          >
            <ArrowLeft className="h-5 w-5 md:h-6 md:w-6" />
          </a>
        ) : (
          <Link
            to={
              attachToInvoiceId
                ? `/admin?section=invoices&editInvoice=${encodeURIComponent(attachToInvoiceId)}`
                : attachToQuoteId
                  ? `/admin?section=quotes&openQuote=${encodeURIComponent(attachToQuoteId)}`
                  : (editMockupId || newMockupMode)
                    ? '/admin?section=mockups'
                    : (loadState?.backTo || '/')
            }
            className="text-gray-500 hover:text-gray-900 transition"
            title="Back"
          >
            <ArrowLeft className="h-5 w-5 md:h-6 md:w-6" />
          </Link>
        )}
        <img
          src={storeBrand?.brand_json.logo_url || 'https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png'}
          alt={storeBrand?.name || 'TSB'}
          className="h-8 w-8 md:h-9 md:w-9 object-contain hidden sm:block"
        />
        <span
          className="text-lg md:text-xl font-bold text-gray-900 whitespace-nowrap hidden lg:inline"
          style={storeBrand?.brand_json.primary_color ? { color: storeBrand.brand_json.primary_color } : undefined}
        >
          {storeBrand?.name || 'TShirt Brothers'}
        </span>
      </div>

      {/* Center: design name */}
      <div className="flex items-center">
        {isEditingName ? (
          <input
            autoFocus
            value={designName}
            onChange={e => setDesignName(e.target.value)}
            onBlur={() => setIsEditingName(false)}
            onKeyDown={e => { if (e.key === 'Enter') setIsEditingName(false); }}
            className="border-b-2 border-red-500 bg-transparent px-2 py-1 text-sm font-medium text-center focus:outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => setIsEditingName(true)}
            className="text-sm md:text-base font-medium text-gray-700 hover:text-gray-900 transition px-2 py-1 whitespace-nowrap"
          >
            {designName}
          </button>
        )}
      </div>

      {/* Right */}
      <div className="flex items-center gap-2">
        {/* Print size control removed — customers didn't need to see the
            print rectangle W x H picker. The values still exist as state
            (canvasInches / canvasInchesH) and drive the dimension readout
            and inches math; they just aren't user-editable here anymore. */}
        {/* 3D wrap preview — only for cylindrical drinkware. */}
        {wrapShape && (
          <button
            type="button"
            onClick={openPreview3D}
            disabled={preview3DBusy}
            title="See your design wrapped on the product in 3D"
            className="flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 py-2 md:px-3 text-xs md:text-sm font-medium text-gray-700 hover:bg-gray-50 transition disabled:opacity-50"
          >
            {preview3DBusy
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Rotate3d className="h-4 w-4" />}
            <span>3D</span>
          </button>
        )}
        {/* Zoom — multiplies the canvas surface width. > 100% overflows
            the canvas main and triggers horizontal + vertical scroll.
            UX-only, doesn't affect saved geometry. */}
        <div className="flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2 py-1 md:px-2.5 md:py-1.5 text-xs md:text-sm text-gray-700">
          <span className="font-medium">Zoom:</span>
          <HoldRepeatButton
            onPress={() => setCanvasZoom(z => Math.max(0.5, Math.round((z - 0.1) * 10) / 10))}
            className="px-1 text-gray-500 hover:text-gray-900"
            aria-label="Zoom out"
          >−</HoldRepeatButton>
          <span className="w-10 text-center tabular-nums">{Math.round(canvasZoom * 100)}%</span>
          <HoldRepeatButton
            onPress={() => setCanvasZoom(z => Math.min(4, Math.round((z + 0.1) * 10) / 10))}
            className="px-1 text-gray-500 hover:text-gray-900"
            aria-label="Zoom in"
          >+</HoldRepeatButton>
          <button
            type="button"
            onClick={() => setCanvasZoom(1)}
            className="ml-1 px-1.5 py-0.5 rounded text-[10px] text-gray-500 hover:bg-gray-100 hover:text-gray-700"
            title="Reset to 100%"
          >Fit</button>
        </div>
        {/* Center all elements on canvas — single click recenters the
            collective bounding box at (50, 50). Preserves relative
            positioning between elements. Disabled when nothing's on
            the current side. */}
        <button
          type="button"
          onClick={centerAllOnCanvas}
          disabled={designElements.filter(e => (e.side ?? 'front') === currentView).length === 0}
          title="Center all on canvas"
          className="hidden md:flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <AlignCenter className="h-4 w-4" />
          <span>Center</span>
        </button>
        {/* Save to Library removed from the header — the bottom bar's
            Save|Share menu already includes the Library option, so the
            header CTA was redundant. */}
        {/* Undo / redo (Phase 2 PR #11). Lives next to Save so users find
            them where they expect. Disabled when the stack is empty.
            Keyboard shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z) work
            regardless.

            These were `hidden sm:flex`, which meant the undo stack was
            maintained and completely unreachable on a portrait phone —
            the app's primary surface, since this ships inside the iOS
            build. Visible at every width now, at a 44px touch target
            below sm (Apple's minimum) and the original compact size up. */}
        <button
          type="button"
          onClick={() => {
            const snap = undoRedo.undo();
            if (snap !== null) {
              undoRedo.isReplaying.current = true;
              setDesignElements(snap);
              setSelectedElementId(null);
            }
          }}
          disabled={!undoRedo.canUndo}
          title="Undo (⌘Z)"
          className="flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 md:w-9 md:h-9 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 transition disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <Undo2 className="h-4 w-4 md:h-5 md:w-5" />
        </button>
        <button
          type="button"
          onClick={() => {
            const snap = undoRedo.redo();
            if (snap !== null) {
              undoRedo.isReplaying.current = true;
              setDesignElements(snap);
              setSelectedElementId(null);
            }
          }}
          disabled={!undoRedo.canRedo}
          title="Redo (⇧⌘Z)"
          className="flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 md:w-9 md:h-9 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 transition disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <Redo2 className="h-4 w-4 md:h-5 md:w-5" />
        </button>
        {/* Header "Save" button removed — the bottom bar's Save|Share
            button is the single customer-mode save action. Admin
            mockup-save variants below remain unique. */}
        {/* Two-state save: edit overrides create so we update in place
            instead of spawning a new mockup row each save. */}
        {attachToInvoiceId && !editMockupId && (
          <button
            type="button"
            onClick={handleSaveMockupToInvoice}
            disabled={savingInvoiceMockup}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 md:px-4 md:py-2 text-sm md:text-base font-semibold text-white hover:bg-emerald-700 transition disabled:opacity-50"
            title={`Save mockup and attach to invoice ${attachToInvoiceId}`}
          >
            {savingInvoiceMockup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {savingInvoiceMockup ? 'Saving…' : 'Save Mockup to Invoice'}
          </button>
        )}
        {attachToQuoteId && !editMockupId && (
          <button
            type="button"
            onClick={handleSaveMockupToQuote}
            disabled={savingQuoteMockup}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 md:px-4 md:py-2 text-sm md:text-base font-semibold text-white hover:bg-emerald-700 transition disabled:opacity-50"
            title={`Save mockup and attach to quote ${attachToQuoteId}`}
          >
            {savingQuoteMockup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {savingQuoteMockup ? 'Saving…' : 'Save Mockup to Quote'}
          </button>
        )}
        {editMockupId && (
          <button
            type="button"
            onClick={handleSaveMockupEdit}
            disabled={savingMockupEdit}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 md:px-4 md:py-2 text-sm md:text-base font-semibold text-white hover:bg-emerald-700 transition disabled:opacity-50"
            title={`Save changes to mockup #${editMockupId}`}
          >
            {savingMockupEdit ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {savingMockupEdit ? 'Saving…' : 'Save Mockup'}
          </button>
        )}
        {newMockupMode && !editMockupId && !attachToInvoiceId && (
          <button
            type="button"
            onClick={handleSaveNewMockup}
            disabled={savingNewMockup}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 md:px-4 md:py-2 text-sm md:text-base font-semibold text-white hover:bg-emerald-700 transition disabled:opacity-50"
            title="Save as a new mockup (screenshot of what you see here)"
          >
            {savingNewMockup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {savingNewMockup ? 'Saving…' : 'Save Mockup'}
          </button>
        )}
        {/* Get Price removed from the header — the bottom bar's Get Price
            CTA is the single point of entry to the quote flow. */}
      </div>
    </header>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Left Toolbar (desktop)                                   */
  /* ---------------------------------------------------------------- */

  const leftToolbar = (
    // overflow-y-auto + safe centering: justify-center clipped the FIRST
    // rail item (the Sides switcher) on short screens with no way to
    // scroll to it. my-auto on the wrapper centers when there's room and
    // top-aligns + scrolls when there isn't.
    <aside className="fixed left-0 top-16 bottom-16 z-40 hidden w-20 flex-col overflow-y-auto border-r border-gray-200 bg-white md:flex">
      <div className="my-auto flex w-full flex-col">
      {/* Sides — first item on the rail. Icon is a mini thumbnail of the
          current view of the customer's product so they immediately see
          which side they're designing. Hidden until a product is chosen. */}
      {selectedProduct && frontImage && !showWelcome && (
        <button
          type="button"
          onClick={() => setViewSwitcherOpen((v) => !v)}
          className={`relative flex w-full flex-col items-center py-4 transition ${
            viewSwitcherOpen
              ? 'text-orange-600 bg-orange-50'
              : 'text-orange-500 hover:bg-orange-50 hover:text-orange-600'
          }`}
        >
          {viewSwitcherOpen && <div className="absolute left-0 top-0 bottom-0 w-0.5 bg-orange-500" />}
          <div className="h-16 w-16 mx-auto rounded bg-gray-100 overflow-hidden flex items-center justify-center">
            <img
              src={currentView === 'back' ? (backImage ?? frontImage) : isSleeveView ? (sideImage ?? frontImage) : frontImage}
              alt={currentView}
              className="h-full w-full object-contain"
              style={mirrorGarment ? { transform: 'scaleX(-1)' } : undefined}
            />
          </div>
          <span className="mt-1.5 text-[10px] lg:text-[11px] leading-tight text-center">Sides</span>
        </button>
      )}
      {tools.map(tool => {
        const isActive = activeTool === tool.name;
        const Icon = tool.icon;
        return (
          <button
            key={tool.name}
            type="button"
            onClick={() => toggleTool(tool.name as ToolName)}
            className={`relative flex w-full flex-col items-center py-4 transition ${
              isActive
                ? 'text-orange-600 bg-orange-50'
                : 'text-orange-500 hover:bg-orange-50 hover:text-orange-600'
            }`}
          >
            {isActive && <div className="absolute left-0 top-0 bottom-0 w-0.5 bg-orange-500" />}
            <Icon className="h-16 w-16 mx-auto" strokeWidth={1.5} />
            <span className="mt-1.5 text-[10px] lg:text-[11px] leading-tight text-center whitespace-pre-line">{tool.label}</span>
          </button>
        );
      })}
      </div>
    </aside>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Bottom Toolbar (mobile)                                  */
  /* ---------------------------------------------------------------- */

  const mobileToolNav = (
    <nav className="flex border-t border-gray-200 bg-white">
      {selectedProduct && frontImage && !showWelcome && (
        <button
          type="button"
          onClick={() => setViewSwitcherOpen((v) => !v)}
          className={`relative flex flex-1 min-w-0 flex-col items-center gap-0.5 px-0.5 py-1.5 transition ${
            viewSwitcherOpen ? 'text-orange-600' : 'text-orange-500'
          }`}
        >
          {viewSwitcherOpen && <div className="absolute top-0 left-0 right-0 h-0.5 bg-orange-500" />}
          <div className="h-5 w-5 shrink-0 rounded bg-gray-100 overflow-hidden flex items-center justify-center">
            <img
              src={currentView === 'back' ? (backImage ?? frontImage) : isSleeveView ? (sideImage ?? frontImage) : frontImage}
              alt={currentView}
              className="h-full w-full object-contain"
              style={mirrorGarment ? { transform: 'scaleX(-1)' } : undefined}
            />
          </div>
          <span className="text-[9px] leading-tight text-center">Sides</span>
        </button>
      )}
      {tools.map(tool => {
        const isActive = activeTool === tool.name;
        const Icon = tool.icon;
        return (
          <button
            key={tool.name}
            type="button"
            onClick={() => toggleTool(tool.name as ToolName)}
            className={`relative flex flex-1 min-w-0 flex-col items-center gap-0.5 px-0.5 py-1.5 transition ${
              isActive ? 'text-orange-600' : 'text-orange-500'
            }`}
          >
            {isActive && <div className="absolute top-0 left-0 right-0 h-0.5 bg-orange-500" />}
            <Icon className="h-5 w-5 shrink-0" />
            <span className="text-[9px] leading-tight text-center whitespace-pre-line">{tool.label}</span>
          </button>
        );
      })}
    </nav>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Action Row (mobile) — Product chip + Save + Get Price    */
  /* ---------------------------------------------------------------- */

  // Sits directly above the tool nav so a phone customer always has a
  // visible next step. Every control here reuses an existing handler —
  // the product chip opens the same panel the "Change Products" tool
  // button opens (toggleTool), Save/Get Price are the desktop bottom
  // bar's exact handlers + disabled state (:handleSave / :handleGetPrice).
  const mobileActionRow = (
    <div className="flex items-center gap-2 border-t border-gray-200 bg-white px-2 py-2">
      <button
        type="button"
        onClick={() => toggleTool('products')}
        className="flex flex-1 min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left hover:bg-gray-50 transition"
      >
        <div className="h-8 w-8 shrink-0 rounded bg-gray-100 overflow-hidden flex items-center justify-center">
          {displayImage && <img src={displayImage} alt="" className="h-full w-full object-contain" />}
        </div>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-gray-700">
          {selectedProduct
            ? `${selectedProduct.name} · ${productColors[selectedColorIdx]?.name ?? 'White'}`
            : 'Choose a product'}
        </span>
      </button>
      <button
        type="button"
        onClick={handleSave}
        disabled={isSaving}
        aria-label="Save design"
        className="flex shrink-0 items-center justify-center h-10 w-10 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 transition disabled:opacity-50"
      >
        {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
      </button>
      <button
        type="button"
        onClick={cgcMode ? handleCgcUseDesign : handleGetPrice}
        disabled={cgcBusy}
        className="flex shrink-0 items-center gap-1.5 rounded-lg bg-orange-600 text-white font-bold px-4 py-2 hover:bg-orange-700 transition disabled:opacity-60"
      >
        {cgcBusy
          ? <Loader2 className="h-4 w-4 animate-spin" />
          : cgcMode ? <Sparkles className="h-4 w-4" /> : <Tag className="h-4 w-4" />}
        {cgcMode ? 'Use This Design' : 'Get Price'}
      </button>
    </div>
  );

  // Two-row fixed dock: action row on top, tool nav underneath. This
  // outer element is the one actually pinned to bottom-0, so iOS safe-area
  // padding goes here (once, on the wrapper) rather than on either row.
  const bottomToolbar = (
    <div className="md:hidden fixed bottom-0 left-0 right-0 z-40 flex flex-col bg-white pb-[env(safe-area-inset-bottom)]">
      {mobileActionRow}
      {mobileToolNav}
    </div>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Tool Panels                                              */
  /* ---------------------------------------------------------------- */

  const panelBase = 'fixed z-30 bg-white shadow-xl overflow-y-auto';
  const desktopPanel = `${panelBase} top-16 bottom-0 left-20 w-80 border-r border-gray-200 hidden md:block`;
  // Mobile sheet: width is pinned via inline style (vpWidth) so we only
  // need left-0 here, not inset-x-0. overflow-x-hidden clips any wide
  // content (the Shapes 3-card grid, etc.) at the panel edge.
  // bottom anchor is set inline to clear the mobile bottom nav (the
  // Product Details label wraps to two lines so the nav is ~64px tall).
  const mobilePanel = `${panelBase} overflow-x-hidden left-0 mobile-max-35vh rounded-t-2xl border-t border-gray-200 md:hidden`;

  const panelHeader = (title: string, action?: React.ReactNode) => (
    <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3 gap-2">
      <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
      <div className="flex items-center gap-2">
        {action}
        <button type="button" onClick={() => setActiveTool(null)} className="text-gray-400 hover:text-gray-600">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  // --- Upload Panel ---
  const uploadPanelContent = (
    <div className="p-4 space-y-4">
      <div
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault();
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => fileRef.current?.click()}
        className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-gray-300 bg-gray-50 p-8 text-center transition hover:border-red-500"
      >
        <Upload className="h-8 w-8 text-gray-400" />
        <p className="text-sm text-gray-600 font-medium">Drag & drop or click to upload</p>
        <p className="text-xs text-gray-400">PNG, JPG, SVG</p>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".png,.jpg,.jpeg,.svg"
        multiple
        className="hidden"
        onChange={e => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {uploadedImages.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Uploaded</p>
          <div className="grid grid-cols-3 gap-2">
            {uploadedImages.map((url, i) => (
              <button
                key={i}
                type="button"
                onClick={() => { setPendingUpload(url); setActiveTool(null); }}
                className="aspect-square rounded-lg border border-gray-200 bg-gray-50 overflow-hidden hover:border-red-400 transition"
              >
                <img src={url} alt="Uploaded" className="w-full h-full object-contain p-1" />
              </button>
            ))}
          </div>
          <p className="text-[10px] text-gray-400 mt-1">Click an image to place it on the canvas</p>
        </div>
      )}

      {/* TSB Art Library */}
      <div>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Art Library</p>
        <input
          value={artLibQ}
          onChange={e => setArtLibQ(e.target.value)}
          placeholder="Search TSB art…"
          className="w-full mb-2 rounded-lg border border-gray-200 px-2 py-1.5 text-xs"
        />
        {artLib.length === 0 ? (
          <p className="text-[10px] text-gray-400">No art found.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto">
            {artLib.map(a => (
              <button
                key={a.id}
                type="button"
                title={a.name}
                onClick={() => { setPendingUpload(a.image_url); setActiveTool(null); }}
                className="aspect-square rounded-lg border border-gray-200 bg-gray-50 overflow-hidden hover:border-red-400 transition"
              >
                <img src={a.image_url} alt={a.name} className="w-full h-full object-contain p-1" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Customer graphics from quotes — staff only */}
      {isAdmin && custGfx.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Customer Graphics</p>
          <input
            value={custGfxQ}
            onChange={e => setCustGfxQ(e.target.value)}
            placeholder="Filter by customer…"
            className="w-full mb-2 rounded-lg border border-gray-200 px-2 py-1.5 text-xs"
          />
          <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto">
            {custGfx
              .filter(g => !custGfxQ.trim() || g.name.toLowerCase().includes(custGfxQ.trim().toLowerCase()))
              .slice(0, 30)
              .map(g => (
                <button
                  key={g.key}
                  type="button"
                  title={g.name}
                  onClick={() => { setPendingUpload(g.url); setActiveTool(null); }}
                  className="rounded-lg border border-gray-200 bg-gray-50 overflow-hidden hover:border-red-400 transition"
                >
                  <img src={g.url} alt={g.name} className="w-full aspect-square object-contain p-1" />
                  <span className="block text-[9px] text-gray-500 truncate px-1 pb-0.5">{g.name}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );

  // --- Text Panel ---
  // Minimal Add-Text panel: just the input + Add button. Size, color,
  // font etc. are tweakable in the Edit Text drawer *after* the text is
  // placed, so they don't need to clutter the Add panel (which otherwise
  // covered most of the t-shirt preview on mobile).
  // The Add button lives in the panel header (see textPanelAction below)
  // so the input gets the full panel width to itself.
  const textPanelContent = (
    <div className="p-3">
      {/* Multi-line: Enter adds a line (awards/engraving need stacked
          lines), Cmd/Ctrl+Enter or the Add button places the text. */}
      <textarea
        placeholder={'Enter your text...\nPress Enter for a new line'}
        value={textInput}
        onChange={e => setTextInput(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) addTextToCanvas(); }}
        rows={3}
        className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500 resize-y"
        style={{ fontSize: '16px' }}
        autoFocus
      />
    </div>
  );

  const textPanelAction = (
    <button
      type="button"
      onClick={addTextToCanvas}
      disabled={!textInput.trim()}
      className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
    >
      Add
    </button>
  );

  // --- Art Panel ---

  // Iconify search only works well with single keywords

  const ART_CATEGORIES = [
    { name: 'Most Popular', emoji: '\u2764\uFE0F', query: 'heart' },
    { name: 'Emojis', emoji: '\uD83D\uDE0A', query: 'emoji' },
    { name: 'Shapes & Symbols', emoji: '\u2B50', query: 'star' },
    { name: 'Sports & Games', emoji: '\u26BD', query: 'sport' },
    { name: 'Letters & Numbers', emoji: '\uD83D\uDD24', query: 'alphabet' },
    { name: 'Animals', emoji: '\uD83D\uDC3E', query: 'animal' },
    { name: 'Mascots', emoji: '\uD83D\uDC3B', query: 'bear' },
    { name: 'Nature', emoji: '\uD83C\uDF3F', query: 'flower' },
    { name: 'America', emoji: '\uD83C\uDDFA\uD83C\uDDF8', query: 'flag' },
    { name: 'Parties & Events', emoji: '\uD83C\uDF89', query: 'party' },
    { name: 'Military', emoji: '\u2B50', query: 'shield' },
    { name: 'Occupations', emoji: '\uD83D\uDC77', query: 'worker' },
    { name: 'Colleges', emoji: '\uD83C\uDFDB\uFE0F', query: 'school' },
    { name: 'Music', emoji: '\uD83C\uDFB5', query: 'music' },
    { name: 'Transportation', emoji: '\uD83D\uDE97', query: 'car' },
    { name: 'Greek Life', emoji: '\uD83C\uDFDB\uFE0F', query: 'trophy' },
    { name: 'School', emoji: '\uD83C\uDF93', query: 'graduation' },
    { name: 'Charity', emoji: '\uD83C\uDF97\uFE0F', query: 'ribbon' },
    { name: 'People', emoji: '\uD83D\uDC65', query: 'people' },
    { name: 'Religion', emoji: '\u271D\uFE0F', query: 'cross' },
    { name: 'Food & Drink', emoji: '\uD83C\uDF55', query: 'food' },
    { name: 'Seasons & Holidays', emoji: '\u2744\uFE0F', query: 'christmas' },
  ];


  const fetchLibraryArt = useCallback(async (opts: { category?: string; q?: string } = {}) => {
    setLibraryLoading(true);
    try {
      const params = new URLSearchParams();
      if (opts.category) params.set('category', opts.category);
      if (opts.q) params.set('q', opts.q);
      const res = await fetch(`/api/design/art-library?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setLibraryArt(data);
      }
    } catch {
      setLibraryArt([]);
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  // Load all library art once when Designs tab is opened
  const hasLoadedDesigns = useRef(false);
  useEffect(() => {
    if (activeTool === 'art' && artSource === 'designs' && !hasLoadedDesigns.current) {
      hasLoadedDesigns.current = true;
      fetchLibraryArt({ category: 'all' });
    }
  }, [activeTool, artSource, fetchLibraryArt]);

  const fetchArtIcons = useCallback(async (query: string) => {
    setArtLoading(true);
    setArtIcons([]);
    try {
      const res = await fetch(`https://api.iconify.design/search?query=${encodeURIComponent(query)}&limit=40`);
      const data = await res.json();
      const icons: { prefix: string; name: string }[] = (data.icons ?? []).map((ic: string) => {
        const parts = ic.split(':');
        return { prefix: parts[0], name: parts[1] };
      });
      setArtIcons(icons);
    } catch {
      setArtIcons([]);
    } finally {
      setArtLoading(false);
    }
  }, []);

  const handleArtIconClick = useCallback((prefix: string, name: string) => {
    const encodedColor = encodeURIComponent(artColor);
    const svgUrl = `https://api.iconify.design/${prefix}/${name}.svg?height=128&color=${encodedColor}`;
    addDesignElement({ type: 'image', x: 25, y: 20, width: 20, content: svgUrl });
  }, [addDesignElement, artColor]);

  const filteredDesigns = libraryArt.filter(a =>
    designsCategory === 'all' ? true : a.category === designsCategory
  );
  const designCategoryList = Array.from(new Set(libraryArt.map(a => a.category))).filter(Boolean).sort();

  const artPanelContent = (
    <div>
      {/* Source tabs */}
      <div className="px-4 pt-4">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-gray-100 p-1">
          <button
            type="button"
            onClick={() => { setArtSource('designs'); setArtCategory(null); setArtSearch(''); }}
            className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition ${
              artSource === 'designs' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Designs
          </button>
          <button
            type="button"
            onClick={() => { setArtSource('clipart'); setArtCategory(null); setArtSearch(''); }}
            className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition ${
              artSource === 'clipart' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Image className="h-3.5 w-3.5" />
            Clipart
          </button>
        </div>
      </div>

      <div className="p-4 space-y-3">
        {/* Search bar */}
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder={artSource === 'designs' ? 'Search designs...' : 'Search clipart...'}
            value={artSearch}
            onChange={e => {
              const v = e.target.value;
              setArtSearch(v);
              if (artSource === 'designs') {
                fetchLibraryArt({ q: v.trim() || undefined, category: designsCategory === 'all' ? undefined : designsCategory });
              }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && artSource === 'clipart' && artSearch.trim()) {
                setArtCategory(artSearch.trim());
                fetchArtIcons(artSearch.trim());
              }
            }}
            className="w-full rounded-lg border border-gray-200 bg-gray-50 pl-9 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
          />
        </div>

        {/* Clipart color picker (only for clipart source) */}
        {artSource === 'clipart' && (
          <div className="rounded-lg bg-gray-50 px-3 py-2">
            <span className="block text-xs font-semibold text-gray-500 mb-1.5">Icon Color</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {['#000000', '#FFFFFF', '#dc2626', '#2563eb', '#16a34a', '#f59e0b', '#7c3aed', '#ec4899'].map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setArtColor(c)}
                  className={`h-6 w-6 shrink-0 rounded-full border-2 transition ${artColor === c ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-300'}`}
                  style={{ backgroundColor: c }}
                />
              ))}
              <input
                type="color"
                value={artColor}
                onChange={e => setArtColor(e.target.value)}
                className="h-6 w-6 shrink-0 cursor-pointer rounded border-none"
                title="Custom color"
              />
            </div>
          </div>
        )}

        {/* ========= DESIGNS TAB ========= */}
        {artSource === 'designs' && (
          <div>
            {/* Category chips */}
            {designCategoryList.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-2 mb-1 -mx-1 px-1 scrollbar-thin">
                <button
                  onClick={() => {
                    setDesignsCategory('all');
                    fetchLibraryArt({ q: artSearch.trim() || undefined });
                  }}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition ${
                    designsCategory === 'all'
                      ? 'bg-red-600 text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  All
                </button>
                {designCategoryList.map(cat => (
                  <button
                    key={cat}
                    onClick={() => {
                      setDesignsCategory(cat);
                      fetchLibraryArt({ category: cat, q: artSearch.trim() || undefined });
                    }}
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium capitalize transition ${
                      designsCategory === cat
                        ? 'bg-red-600 text-white'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {/* Slugs are the category ids; `capitalize` alone left
                        a two-word category reading "Brand-Logos". The chip
                        list is built from the art's own category slugs and
                        never calls /art-categories, so display_name is not
                        available here — humanise the slug instead. */}
                    {cat.replace(/-/g, ' ')}
                  </button>
                ))}
              </div>
            )}

            {libraryLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
              </div>
            ) : filteredDesigns.length === 0 ? (
              <div className="text-center py-12">
                <Sparkles className="mx-auto h-8 w-8 text-gray-300 mb-2" />
                <p className="text-sm text-gray-500">
                  {artSearch ? 'No designs match your search' : 'No designs available yet'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {filteredDesigns.map(art => (
                  <button
                    key={art.id}
                    onClick={() => addDesignElement({ type: 'image', x: 20, y: 15, width: 25, content: art.image_url })}
                    className="group relative aspect-square rounded-lg border border-gray-200 bg-white p-2 hover:border-red-400 hover:shadow-md transition-all"
                    title={art.name}
                  >
                    <img src={art.image_url} alt={art.name} className="w-full h-full object-contain rounded" loading="lazy" />
                    <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-gradient-to-t from-black/60 to-transparent px-2 py-1 text-[10px] font-medium text-white opacity-0 group-hover:opacity-100 transition truncate">
                      {art.name}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ========= CLIPART TAB ========= */}
        {artSource === 'clipart' && (
          <>
            {artCategory ? (
              <div>
                <button
                  onClick={() => { setArtCategory(null); setArtIcons([]); setArtSearch(''); }}
                  className="flex items-center gap-1 text-sm text-red-600 hover:text-red-700 font-medium mb-3"
                >
                  <ArrowLeft className="h-4 w-4" /> Back to Categories
                </button>
                <p className="text-xs text-gray-500 mb-2">
                  Results for &ldquo;{artCategory}&rdquo;
                </p>
                {artLoading ? (
                  <div className="flex items-center justify-center py-16">
                    <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
                  </div>
                ) : artIcons.length === 0 ? (
                  <p className="text-center text-gray-500 py-12 text-sm">No icons found</p>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {artIcons.map((ic) => (
                      <button
                        key={`${ic.prefix}:${ic.name}`}
                        onClick={() => handleArtIconClick(ic.prefix, ic.name)}
                        className="aspect-square rounded-lg border border-gray-200 bg-white p-2 hover:border-red-400 hover:shadow-sm transition-all flex items-center justify-center"
                        title={ic.name}
                      >
                        <img
                          src={`https://api.iconify.design/${ic.prefix}/${ic.name}.svg?height=48&color=${encodeURIComponent(artColor)}`}
                          alt={ic.name}
                          className="w-8 h-8 object-contain"
                          loading="lazy"
                          onError={(e) => { (e.target as HTMLImageElement).style.opacity = '0.2'; }}
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {ART_CATEGORIES.map(cat => (
                  <button
                    key={cat.name}
                    onClick={() => { setArtCategory(cat.name); fetchArtIcons(cat.query); }}
                    className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-left hover:border-red-400 hover:shadow-sm transition-all"
                  >
                    <span className="text-lg">{cat.emoji}</span>
                    <span className="text-xs font-medium text-gray-700 leading-tight">{cat.name}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  // --- Products Panel ---
  const productsPanelContent = (
    <div className="p-4 space-y-4">
      <div className="relative">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
        <input
          type="text"
          placeholder={cgcMode ? 'Search mugs, tumblers, ornaments, awards...' : 'Search t-shirts, hoodies, polos...'}
          value={productSearch}
          onChange={e => setProductSearch(e.target.value)}
          className="w-full rounded-lg border border-gray-200 bg-gray-50 pl-9 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
        />
      </div>
      {cgcMode && (
        <div className="flex flex-wrap gap-1.5">
          {['', 'Personalized Gifts', 'Drinkware', 'Awards & Trophies', 'Leather & Leatherette', 'Hats & Patches', 'Blanks & Supplies'].map((c) => (
            <button
              key={c || 'all'}
              type="button"
              onClick={() => setProductCategory(c)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                productCategory === c
                  ? 'bg-gray-900 text-white'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {c || 'All'}
            </button>
          ))}
        </div>
      )}
      {productsLoading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
        </div>
      ) : products.length === 0 ? (
        <p className="text-center text-gray-500 py-16 text-sm">No products found</p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {products.map(product => (
            <button
              key={product.ss_id}
              type="button"
              onClick={() => {
                setSelectedProduct(product);
                setSelectedColorIdx(0);
                // Close the Change Products panel so the user immediately
                // sees the new product on the canvas.
                setActiveTool(null);
              }}
              className={`rounded-lg border overflow-hidden text-left hover:shadow-md transition ${
                selectedProduct?.ss_id === product.ss_id
                  ? 'border-red-500 ring-1 ring-red-500'
                  : 'border-gray-200 hover:border-gray-400'
              }`}
            >
              <div className="aspect-square bg-gray-50 flex items-center justify-center overflow-hidden">
                {product.image_url ? (
                  <img src={product.image_url} alt={product.name} className="w-full h-full object-contain p-1" loading="lazy" />
                ) : (
                  <span className="text-gray-400 text-[10px]">{product.category}</span>
                )}
              </div>
              <div className="p-1.5">
                {product.brand && (
                  <p className="text-[9px] uppercase tracking-wider text-gray-400">{product.brand}</p>
                )}
                <p className="text-[11px] font-semibold text-gray-900 truncate">{product.name}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  // --- Change Color Panel — swatches only, no product chrome. Smaller
  // swatches on mobile so more colors fit without scrolling. ---
  const detailsPanelContent = (
    <div className="p-3 md:p-4">
      {selectedProduct && productColors.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 md:gap-2">
          {productColors.map((c, i) => (
            <button
              key={i}
              type="button"
              title={c.name}
              onClick={() => { setSelectedColorIdx(i); setUserPickedColor(true); }}
              className={`h-7 w-7 md:h-8 md:w-8 rounded-full border-2 overflow-hidden transition ${
                selectedColorIdx === i ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200'
              }`}
              style={{ backgroundColor: c.hex || '#ccc' }}
            >
              {/* Fabric swatch photo beats a flat hex circle when S&S has
                  one (heathers, camo, and any style with sparse hex data). */}
              {c.swatch && <img src={c.swatch} alt={c.name} className="w-full h-full object-cover" loading="lazy" />}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-gray-500">No colors available</p>
      )}
    </div>
  );

  // Shapes panel (Phase 2 — geometric primitives). Each click drops a
  // square-aspect shape on the current side at sensible defaults; the
  // user can resize / recolor / restroke via the existing image-style
  // floating toolbar (the shape uses the same x/y/width/rotation/opacity
  // wiring images do, plus shapeType/color/strokeColor/strokeWidth).
  const SHAPE_PALETTE = [
    '#111827', '#FFFFFF', '#EF4444', '#F97316', '#F59E0B', '#84CC16',
    '#10B981', '#06B6D4', '#3B82F6', '#6366F1', '#A855F7', '#EC4899',
  ];
  // When a shape element is currently selected, color/line/fill changes
  // in the panel update that shape live. With nothing selected, the
  // changes set defaults for the next shape the user drops. selectedEl
  // is declared further down (after panel content), so we look the
  // shape up directly from designElements here.
  const selectedShape = designElements.find((e) => e.id === selectedElementId && e.type === 'shape') ?? null;
  const selectedShapeId = selectedShape?.id ?? null;
  const applyShapeStyle = (overrides: { color?: string; strokeWidth?: number; mode?: 'fill' | 'outline' }) => {
    if (!selectedShape) return;
    const isLine = selectedShape.shapeType === 'line';
    const nextColor = overrides.color ?? shapeColor;
    const nextWidth = overrides.strokeWidth ?? shapeStrokeWidth;
    const nextMode = overrides.mode ?? shapeFillMode;
    const useOutline = isLine || nextMode === 'outline';
    updateElement(selectedShape.id, {
      color: useOutline ? 'transparent' : nextColor,
      strokeColor: useOutline ? nextColor : undefined,
      strokeWidth: useOutline ? nextWidth : undefined,
    });
  };
  const shapesPanelContent = (
    <div className="p-4 space-y-5">
      {/* 1. Shape grid */}
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-2">Shape</p>
        <div className="grid grid-cols-3 gap-2">
          {([
            { type: 'rect',     label: 'Rectangle', icon: Square },
            { type: 'circle',   label: 'Circle',    icon: Circle },
            { type: 'triangle', label: 'Triangle',  icon: Triangle },
            { type: 'line',     label: 'Line',      icon: Minus },
            { type: 'star',     label: 'Star',      icon: Star },
            { type: 'heart',    label: 'Heart',     icon: Heart },
          ] as const).map(s => {
            // Line shape is intrinsically a stroke — fill mode doesn't
            // apply, so we always use shapeColor as the stroke.
            const isLine = s.type === 'line';
            const useOutline = isLine || shapeFillMode === 'outline';
            return (
              <button
                key={s.type}
                type="button"
                onClick={() => {
                  addDesignElement({
                    type: 'shape',
                    shapeType: s.type,
                    x: 35,
                    y: 22,
                    width: 30,
                    // Default height = width (square aspect). User changes by
                    // dragging a corner; Shift preserves the original ratio.
                    height: 30,
                    content: '',
                    color: useOutline ? 'transparent' : shapeColor,
                    strokeColor: useOutline ? shapeColor : undefined,
                    strokeWidth: useOutline ? shapeStrokeWidth : undefined,
                    rotation: 0,
                  }, { keepPanelOpen: true });
                }}
                className="flex flex-col items-center gap-1 rounded-lg border border-gray-200 px-2 py-3 hover:border-blue-500 hover:bg-blue-50 transition"
              >
                <s.icon
                  className="h-7 w-7"
                  style={useOutline ? { color: shapeColor } : { color: shapeColor, fill: shapeColor }}
                />
                <span className="text-[10px] font-medium text-gray-700">{s.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Color + fill mode */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
            Color {selectedShapeId && <span className="ml-1 text-blue-600 normal-case">· editing selection</span>}
          </p>
          <div className="flex gap-1 rounded-full bg-gray-100 p-0.5">
            {(['fill', 'outline'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                onClick={() => { setShapeFillMode(mode); applyShapeStyle({ mode }); }}
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide transition ${
                  shapeFillMode === mode ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {SHAPE_PALETTE.map(c => (
            <button
              key={c}
              type="button"
              onClick={() => { setShapeColor(c); applyShapeStyle({ color: c }); }}
              aria-label={`Use color ${c}`}
              className={`relative h-7 w-full rounded-md border transition ${
                shapeColor === c ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200 hover:border-gray-400'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs text-gray-500">
          <input
            type="color"
            value={shapeColor}
            onChange={(e) => { setShapeColor(e.target.value); applyShapeStyle({ color: e.target.value }); }}
            className="h-7 w-7 cursor-pointer rounded border border-gray-300"
            aria-label="Pick a custom color"
          />
          Custom color
        </label>
      </div>

      {/* 3. Line width — only meaningful for outline + line shapes */}
      <div>
        <div className="flex items-baseline justify-between">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Line width</p>
          <span className="text-xs font-medium text-gray-700">{shapeStrokeWidth}px</span>
        </div>
        <input
          type="range"
          min={1}
          max={20}
          value={shapeStrokeWidth}
          onChange={(e) => { const w = Number(e.target.value); setShapeStrokeWidth(w); applyShapeStyle({ strokeWidth: w }); }}
          className="mt-1 w-full accent-blue-600"
        />
        <p className="mt-0.5 text-[10px] text-gray-400">Applies to outline shapes and the line tool.</p>
      </div>
    </div>
  );

  // --- AI Design Panel — bare prompt → image, no chat persona. ---
  async function handleAiGenerate() {
    const prompt = aiPrompt.trim();
    if (!prompt || aiGenerating) return;
    setAiGenerating(true);
    setAiError(null);
    try {
      const { imageUrl } = await generateDesignImage(prompt);
      addDesignElement({ type: 'image', x: 25, y: 22, width: 50, content: imageUrl });
      setAiPrompt('');
      setActiveTool(null);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Generation failed');
    } finally {
      setAiGenerating(false);
    }
  }

  const aiPanelContent = (
    <div className="p-4 space-y-3">
      <textarea
        value={aiPrompt}
        onChange={(e) => setAiPrompt(e.target.value)}
        placeholder="Describe your design — e.g. 'a black panther head with red flames behind it, bold vector style, no background'"
        rows={5}
        disabled={aiGenerating}
        className="w-full rounded-lg border border-gray-300 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 disabled:bg-gray-50"
      />
      <button
        type="button"
        onClick={handleAiGenerate}
        disabled={!aiPrompt.trim() || aiGenerating}
        className="w-full rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-semibold py-3 text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:hover:bg-orange-500 transition"
      >
        {aiGenerating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
        {aiGenerating ? 'Generating…' : 'Generate'}
      </button>
      {aiError && (
        <p className="text-xs text-red-600">{aiError}</p>
      )}
    </div>
  );

  const panelContentMap: Record<string, { title: string; content: React.ReactNode; action?: React.ReactNode }> = {
    upload: { title: 'Upload Design', content: uploadPanelContent },
    text: { title: 'Add Text', content: textPanelContent, action: textPanelAction },
    art: { title: 'Add Art', content: artPanelContent },
    shapes: { title: 'Add Shape', content: shapesPanelContent },
    details: { title: 'Change Color', content: detailsPanelContent },
    products: { title: 'Change Products', content: productsPanelContent },
    ai: { title: 'AI Design', content: aiPanelContent },
  };

  const activePanel = activeTool ? panelContentMap[activeTool] : null;

  const toolPanel = activePanel ? (
    <>
      {/* Desktop panel */}
      <div className={desktopPanel}>
        {panelHeader(activePanel.title, activePanel.action)}
        {activePanel.content}
      </div>
      {/* Mobile panel */}
      <div
        className={mobilePanel}
        style={{
          // 8rem clears the two-row mobile dock (tool nav, ~64px because
          // "Product Details" wraps to two lines, plus the action row
          // above it, ~56px). Plus keyboard inset.
          bottom: `calc(8rem + ${kbInset}px)`,
          width: vpWidth ? `${vpWidth}px` : undefined,
          maxWidth: vpWidth ? `${vpWidth}px` : undefined,
        }}
      >
        {panelHeader(activePanel.title, activePanel.action)}
        {activePanel.content}
      </div>
    </>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  Selected element + text editor state                             */
  /* ---------------------------------------------------------------- */

  const selectedEl = designElements.find(e => e.id === selectedElementId);
  const showTextEditor = selectedEl?.type === 'text';

  // Preload all Google Fonts when text editor opens
  useEffect(() => {
    if (showTextEditor) {
      preloadAllFonts();
      // Force re-render once fonts finish loading
      document.fonts.ready.then(() => setFontsReady(n => n + 1));
    }
  }, [showTextEditor]);

  /* ---------------------------------------------------------------- */
  /*  Render: Image Edit Toolbar (floating, compact)                   */
  /* ---------------------------------------------------------------- */

  const [imgPop, setImgPop] = useState<string | null>(null);
  useEffect(() => { setImgPop(null); }, [selectedElementId]);
  const [textPop, setTextPop] = useState<string | null>(null);
  useEffect(() => { setTextPop(null); }, [selectedElementId]);
  const [shapePop, setShapePop] = useState<string | null>(null);
  useEffect(() => { setShapePop(null); }, [selectedElementId]);
  // Crop modal: id of the image element being cropped, null = closed.
  const [croppingElementId, setCroppingElementId] = useState<string | null>(null);
  const croppingElement = croppingElementId
    ? designElements.find(e => e.id === croppingElementId) ?? null
    : null;
  // Eraser modal: id of the image element being erased, null = closed.
  const [erasingElementId, setErasingElementId] = useState<string | null>(null);
  const erasingElement = erasingElementId
    ? designElements.find(e => e.id === erasingElementId) ?? null
    : null;

  const imageToolbar = selectedEl && selectedEl.type === 'image' ? (
    <div className="fixed top-20 right-2 md:right-4 z-40 flex flex-col items-center gap-0.5 bg-white rounded-xl shadow-lg border border-gray-200 px-1 py-1.5 max-h-[calc(100vh-6rem)] overflow-y-auto">

      {/* Size */}
      <div className="relative">
        <button type="button" onClick={() => setImgPop(imgPop === 'sz' ? null : 'sz')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'sz' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>⤢<span>Size</span></button>
        {imgPop === 'sz' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50"><div className="flex items-center gap-2"><input type="range" min={5} max={80} value={selectedEl.width} onChange={e => updateElement(selectedEl.id, { width: Number(e.target.value) })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{selectedEl.width}%</span></div></div>}
      </div>

      {/* Crop — opens the visual crop modal. Replaces el.content with the
          cropped data URL on Apply; the new image's natural aspect drives
          the bounding box height automatically. */}
      <button
        type="button"
        onClick={() => setCroppingElementId(selectedEl.id)}
        title="Crop image"
        className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100"
      >
        <CropIcon className="h-3.5 w-3.5" />
        <span>Crop</span>
      </button>

      {/* Eraser — opens the paint-to-erase modal. Replaces el.content with
          the erased PNG data URL on Apply, same flow as Crop. */}
      <button
        type="button"
        onClick={() => setErasingElementId(selectedEl.id)}
        title="Erase parts of the image"
        className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100"
      >🧽<span>Eraser</span></button>

      {/* Rotate */}
      <div className="relative">
        <button type="button" onClick={() => setImgPop(imgPop === 'rt' ? null : 'rt')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'rt' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>↻<span>Rotate</span></button>
        {imgPop === 'rt' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50"><div className="flex items-center gap-2"><input type="range" min={-180} max={180} value={selectedEl.rotation ?? 0} onChange={e => updateElement(selectedEl.id, { rotation: Number(e.target.value) })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{selectedEl.rotation ?? 0}°</span></div></div>}
      </div>

      {/* Corners */}
      <div className="relative">
        <button type="button" onClick={() => setImgPop(imgPop === 'cr' ? null : 'cr')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'cr' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>⬜<span>Corners</span></button>
        {imgPop === 'cr' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50"><div className="flex items-center gap-2"><input type="range" min={0} max={50} value={selectedEl.borderRadius ?? 0} onChange={e => updateElement(selectedEl.id, { borderRadius: Number(e.target.value) })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{selectedEl.borderRadius ?? 0}%</span></div></div>}
      </div>

      {/* Opacity */}
      <div className="relative">
        <button type="button" onClick={() => setImgPop(imgPop === 'op' ? null : 'op')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'op' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>◐<span>Opacity</span></button>
        {imgPop === 'op' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50"><div className="flex items-center gap-2"><input type="range" min={0} max={100} value={Math.round((selectedEl.opacity ?? 1) * 100)} onChange={e => updateElement(selectedEl.id, { opacity: Number(e.target.value) / 100 })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{Math.round((selectedEl.opacity ?? 1) * 100)}%</span></div></div>}
      </div>

      {/* Filter */}
      <div className="relative">
        <button type="button" onClick={() => setImgPop(imgPop === 'fl' ? null : 'fl')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'fl' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>🎨<span>Filter</span></button>
        {imgPop === 'fl' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-2 flex flex-wrap gap-1 w-56 z-50">{IMAGE_FILTERS.map(f => <button key={f.name} type="button" onClick={() => { updateElement(selectedEl.id, { filter: f.name }); setImgPop(null); }} className={`px-2 py-1.5 rounded text-[10px] font-medium whitespace-nowrap ${(selectedEl.filter ?? 'none') === f.name ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>{f.label}</button>)}</div>}
      </div>

      {/* Layer */}
      <div className="relative">
        <button
          type="button"
          title="Blend the design into the fabric so folds and drawcords show through"
          onClick={() => updateElement(selectedEl.id, { blend: (selectedEl.blend ?? 'normal') === 'multiply' ? 'normal' : 'multiply' })}
          className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${(selectedEl.blend ?? 'normal') === 'multiply' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
        >👕<span>Fabric</span></button>
        <button type="button" onClick={() => setImgPop(imgPop === 'ly' ? null : 'ly')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${imgPop === 'ly' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>☰<span>Layer</span></button>
        {imgPop === 'ly' && <div className="fixed right-16 md:right-20 top-1/2 -translate-y-1/2 bg-white border rounded-lg shadow-xl p-2 flex flex-col gap-1 min-w-[130px] z-50">
          <button type="button" onClick={() => { bringToFront(selectedEl.id); setImgPop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">⬆ Front</button>
          <button type="button" onClick={() => { bringForward(selectedEl.id); setImgPop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">↑ Forward</button>
          <button type="button" onClick={() => { sendBackward(selectedEl.id); setImgPop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">↓ Backward</button>
          <button type="button" onClick={() => { sendToBack(selectedEl.id); setImgPop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">⬇ Back</button>
        </div>}
      </div>

      <div className="h-px w-7 bg-gray-200 my-0.5" />

      {/* Remove BG */}
      <button type="button" disabled={canvasRemovingBg} onClick={() => removeBgOnCanvas(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-14 text-purple-600 hover:bg-purple-50 disabled:opacity-50">✂️<span>{canvasRemovingBg ? '...' : 'Rm BG'}</span></button>

      {/* Duplicate */}
      <button type="button" onClick={() => duplicateElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100">⧉<span>Copy</span></button>

      {/* Delete */}
      <button type="button" onClick={() => removeElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-red-600 hover:bg-red-50">🗑<span>Delete</span></button>

      <div className="h-px w-7 bg-gray-200 my-0.5" />

      {/* Done */}
      <button type="button" onClick={() => setSelectedElementId(null)} className="px-2 py-1.5 rounded-md text-[10px] text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
    </div>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  First-visit coach card (mobile only)                              */
  /* ---------------------------------------------------------------- */

  // Small dismissible "how this works" pointer over the lower canvas
  // area. Shows once per browser (localStorage flag), never on md+.
  const mobileCoachCard = !showWelcome && showMobileCoach ? (
    <div className="md:hidden fixed left-3 right-3 bottom-[8.5rem] z-30 bg-white rounded-2xl border border-orange-200 shadow-xl p-4">
      <div className="space-y-1.5 text-sm text-gray-700">
        <p><span className="font-bold text-orange-600">1.</span> Pick your product (bottom toolbar)</p>
        <p><span className="font-bold text-orange-600">2.</span> Add your art or text</p>
        <p><span className="font-bold text-orange-600">3.</span> Tap Get Price when it looks right</p>
      </div>
      <button
        type="button"
        onClick={() => {
          try {
            localStorage.setItem('tsb_studio_coach_v1', '1');
          } catch {
            // localStorage unavailable (private mode, etc) — still hide
            // for this session even though it may reappear next visit.
          }
          setShowMobileCoach(false);
        }}
        className="mt-3 w-full rounded-lg bg-orange-600 px-3 py-2 text-xs font-bold text-white hover:bg-orange-700 transition"
      >
        Got it
      </button>
    </div>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  Shape toolbar — fill / outline / stroke width / color / size etc */
  /* ---------------------------------------------------------------- */
  const shapeToolbar = selectedEl && selectedEl.type === 'shape' ? (
    <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 flex items-center gap-0.5 bg-white rounded-xl shadow-lg border border-gray-200 px-1.5 py-1 max-w-[calc(100vw-1rem)] overflow-x-auto">
      {/* Size */}
      <div className="relative">
        <button type="button" onClick={() => setShapePop(shapePop === 'sz' ? null : 'sz')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${shapePop === 'sz' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>⤢<span>Size</span></button>
        {shapePop === 'sz' && (
          <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50">
            <div className="flex items-center gap-2"><input type="range" min={5} max={100} value={selectedEl.width} onChange={(e) => updateElement(selectedEl.id, { width: Number(e.target.value) })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{selectedEl.width}%</span></div>
          </div>
        )}
      </div>

      {/* Rotate */}
      <div className="relative">
        <button type="button" onClick={() => setShapePop(shapePop === 'rt' ? null : 'rt')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${shapePop === 'rt' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>↻<span>Rotate</span></button>
        {shapePop === 'rt' && (
          <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50">
            <div className="flex items-center gap-2"><input type="range" min={-180} max={180} value={selectedEl.rotation ?? 0} onChange={(e) => updateElement(selectedEl.id, { rotation: Number(e.target.value) })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{selectedEl.rotation ?? 0}°</span></div>
          </div>
        )}
      </div>

      <div className="w-px h-7 bg-gray-200 mx-0.5" />

      {/* Fill on/off toggle */}
      <button
        type="button"
        onClick={() => {
          const next = !(selectedEl.fillEnabled !== false); // currently filled? -> turn off
          // Turning fill off without a visible stroke leaves an invisible
          // shape. Auto-promote the fill color to a stroke so the outline
          // is visible immediately.
          const patch: Partial<DesignElement> = { fillEnabled: !next ? false : true };
          if (!next) {
            if (!selectedEl.strokeColor) patch.strokeColor = selectedEl.color ?? '#ec4899';
            if (!selectedEl.strokeWidth || selectedEl.strokeWidth < 1) patch.strokeWidth = 2;
          }
          updateElement(selectedEl.id, patch);
        }}
        title={selectedEl.fillEnabled === false ? 'Outline only — click to fill' : 'Filled — click for outline only'}
        className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${selectedEl.fillEnabled === false ? 'text-blue-600 bg-blue-50' : 'text-gray-600 hover:bg-gray-100'}`}
      >
        <span className="text-base leading-none">{selectedEl.fillEnabled === false ? '◯' : '●'}</span>
        <span>{selectedEl.fillEnabled === false ? 'Outline' : 'Filled'}</span>
      </button>

      {/* Fill color — disabled visually when fillEnabled is false but
          still accessible so the user can preset a color before turning
          fill back on. */}
      <label className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 cursor-pointer ${selectedEl.fillEnabled === false ? 'text-gray-400 hover:bg-gray-100' : 'text-gray-600 hover:bg-gray-100'}`}>
        <span className="h-4 w-4 rounded-full border border-gray-300" style={{ background: selectedEl.color ?? '#ec4899', opacity: selectedEl.fillEnabled === false ? 0.4 : 1 }} />
        <span>Fill</span>
        <input
          type="color"
          value={selectedEl.color ?? '#ec4899'}
          onChange={(e) => updateElement(selectedEl.id, { color: e.target.value })}
          className="sr-only"
        />
      </label>

      <div className="w-px h-7 bg-gray-200 mx-0.5" />

      {/* Stroke color */}
      <label className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100 cursor-pointer">
        <span className="h-4 w-4 rounded-full border-2" style={{ borderColor: selectedEl.strokeColor ?? '#111', background: 'transparent' }} />
        <span>Stroke</span>
        <input
          type="color"
          value={selectedEl.strokeColor ?? '#111111'}
          onChange={(e) => updateElement(selectedEl.id, { strokeColor: e.target.value })}
          className="sr-only"
        />
      </label>

      {/* Stroke / line width */}
      <div className="relative">
        <button type="button" onClick={() => setShapePop(shapePop === 'sw' ? null : 'sw')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${shapePop === 'sw' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>
          <span className="text-base leading-none">━</span>
          <span>Width</span>
        </button>
        {shapePop === 'sw' && (
          <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-white border rounded-lg shadow-xl p-3 w-52 z-50">
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={20}
                step={0.5}
                value={selectedEl.strokeWidth ?? 0}
                onChange={(e) => updateElement(selectedEl.id, { strokeWidth: Number(e.target.value) })}
                className="flex-1 accent-blue-600"
              />
              <span className="text-xs w-10 text-right tabular-nums">{(selectedEl.strokeWidth ?? 0).toFixed(1)}</span>
            </div>
            <p className="mt-2 text-[10px] text-gray-500">Set to 0 for no outline.</p>
          </div>
        )}
      </div>

      {/* Opacity */}
      <div className="relative">
        <button type="button" onClick={() => setShapePop(shapePop === 'op' ? null : 'op')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${shapePop === 'op' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>◐<span>Opacity</span></button>
        {shapePop === 'op' && (
          <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50">
            <div className="flex items-center gap-2"><input type="range" min={0} max={100} value={Math.round((selectedEl.opacity ?? 1) * 100)} onChange={(e) => updateElement(selectedEl.id, { opacity: Number(e.target.value) / 100 })} className="flex-1 accent-blue-600" /><span className="text-xs w-10 text-right">{Math.round((selectedEl.opacity ?? 1) * 100)}%</span></div>
          </div>
        )}
      </div>

      {/* Layer */}
      <div className="relative">
        <button type="button" onClick={() => setShapePop(shapePop === 'ly' ? null : 'ly')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${shapePop === 'ly' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>☰<span>Layer</span></button>
        {shapePop === 'ly' && (
          <div className="absolute top-full right-0 mt-2 bg-white border rounded-lg shadow-xl p-2 flex flex-col gap-1 min-w-[130px] z-50">
            <button type="button" onClick={() => { bringToFront(selectedEl.id); setShapePop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">⬆ Front</button>
            <button type="button" onClick={() => { bringForward(selectedEl.id); setShapePop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">↑ Forward</button>
            <button type="button" onClick={() => { sendBackward(selectedEl.id); setShapePop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">↓ Backward</button>
            <button type="button" onClick={() => { sendToBack(selectedEl.id); setShapePop(null); }} className="px-3 py-1.5 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-left">⬇ Back</button>
          </div>
        )}
      </div>

      <div className="w-px h-7 bg-gray-200 mx-0.5" />

      {/* Duplicate */}
      <button type="button" onClick={() => duplicateElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100">⧉<span>Copy</span></button>

      {/* Delete */}
      <button type="button" onClick={() => removeElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-red-600 hover:bg-red-50">🗑<span>Delete</span></button>

      {/* Done */}
      <button type="button" onClick={() => setSelectedElementId(null)} className="px-2 py-1.5 rounded-md text-[10px] text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
    </div>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  Render: Center Canvas                                            */
  /* ---------------------------------------------------------------- */

  // Mobile uses a floating top toolbar (no offset). Desktop uses the
  // textSidePanel in the left flyout, so add the 320px offset there.
  const canvasLeftOffset = (activeTool || showWelcome || showTextEditor) ? 'md:ml-80' : '';
  // On mobile, reserve room only when a bottom sheet (tool / welcome / text
  // panels) is actually open. Otherwise just clear the bottom nav (h-12).
  // The old static `pb-64` ate ~30% of the viewport on phones for nothing.
  // pb-14 (old, single-row nav) bumped to clear the taller two-row mobile
  // dock (tool nav + action row) added above it.
  const mobileBottomPad = (activeTool || showWelcome || showTextEditor) ? 'pb-[42vh]' : 'pb-[7.5rem]';
  // Phase 2 PR #10: layers panel takes 18rem of the right edge in Fabric
  // mode. Add a matching margin so the canvas isn't covered. Legacy mode
  // pays nothing for this — the panel doesn't render and the class isn't
  // applied.
  const canvasRightOffset = useFabricRenderer ? 'md:mr-72' : '';

  const canvas = (
    <main
      className={`relative flex-1 flex flex-col items-center justify-start md:justify-center bg-gray-100 pt-16 ${mobileBottomPad} md:pt-16 md:pb-16 md:ml-20 ${canvasLeftOffset} ${canvasRightOffset} transition-all duration-200 overflow-auto overscroll-contain`}
      onClick={() => {
        // Don't auto-deselect while the Edit Text side panel / toolbar is
        // open — the side panel has its own X to close. Without this, any
        // stray click in the canvas area (e.g., after typing) collapsed
        // the side panel.
        if (showTextEditor) return;
        setSelectedElementId(null);
      }}
    >
      {/* Product image + overlay area. Aspect ratio mirrors the per-design
          canvasInches × canvasInchesH so the surface visually matches the
          print rectangle. Generous pb-64 on main gives the scroll container
          enough runway to bring the full canvas into view past any bottom
          panel / mobile toolbar. */}
      <div className="relative w-full max-w-none md:max-w-5xl lg:max-w-6xl xl:max-w-7xl px-0 md:px-4 grid place-items-center">
        {/* Product backdrop — fills a square area at the wrapper width.
            Print-zone overlay is positioned in % of THIS box, not of the
            old canvasInches-aspect design surface. */}
        <div
          ref={(node) => {
            productBgRef.current = node;
            designSurfaceRef.current = node;
          }}
          data-design-surface
          className="relative bg-white rounded-2xl shadow-sm overflow-hidden select-none"
          style={{
            touchAction: 'pinch-zoom',
            // Aspect ratio comes from the print inches so the design
            // surface visually matches whatever print rectangle the
            // customer picked in the header's Print control.
            aspectRatio: `${canvasInches} / ${canvasInchesH}`,
            width: `${100 * canvasZoom}%`,
            // Fit the surface inside a viewport-height-based square: both
            // dimensions capped at (100dvh - 10rem) * zoom. 10rem covers
            // header (4rem) + a bit of top/bottom breathing room + the
            // mobile bottom nav. dvh (not vh) so mobile Safari's address
            // bar doesn't leave the cap stale after it collapses/expands.
            // maxWidth handles wide (landscape) prints that would
            // otherwise exceed the box; maxHeight handles tall (portrait)
            // ones. Whichever is more restrictive wins.
            maxHeight: `calc((100dvh - 10rem) * ${canvasZoom})`,
            maxWidth: `calc((100dvh - 10rem) * ${canvasZoom})`,
            // cqw font scaling now keys off the shirt-photo box itself.
            containerType: 'inline-size',
          }}
        >
          {colorsLoading || blankHold ? (
            /* Colors (or the CGC blank-photo check) still resolving — hold
               the frame rather than flashing the shot that's about to be
               replaced. */
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <Loader2 className="h-8 w-8 animate-spin text-gray-300" />
            </div>
          ) : displayImage ? (
            <>
              {/* JDS blanks get an inset frame so the product photo sits
                  with air around it instead of filling the canvas edge to
                  edge. The decorable-zone hint lives in the SAME frame so
                  its percentages keep lining up with the photo. */}
              <div className={isJdsProduct ? 'absolute inset-8 md:inset-14' : 'absolute inset-0'}>
                <img
                  ref={productImgRef}
                  data-product-photo
                  src={displayImage}
                  alt={selectedProduct?.name ?? 'Product'}
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                  style={mirrorGarment ? { transform: 'scaleX(-1)' } : undefined}
                  draggable={false}
                />
                {/* Detected decorable area (JDS items) — a hint, not a fence. */}
                {isJdsProduct && productZone && productZone.w < 0.92 && (
                  <div
                    data-zone-hint
                    className="absolute border-2 border-dashed border-blue-400/60 rounded-md pointer-events-none"
                    style={{
                      left: `${productZone.x * 100}%`,
                      top: `${productZone.y * 100}%`,
                      width: `${productZone.w * 100}%`,
                      height: `${productZone.h * 100}%`,
                    }}
                  />
                )}
              </div>
              {/* Sample-swap: the supplier photo's sample engraving is a
                  design idea — offer to re-render it with the customer's
                  own text. */}
              {/* Photo actions live behind one compact corner pill so the
                  product photo stays unobstructed — the old always-visible
                  row of three pills sat right on top of the product. */}
              {isJdsProduct && displayImage && (
                <div className="absolute bottom-2 right-2 z-20 flex flex-col items-end gap-2 pointer-events-auto">
                  {photoActionsOpen && (
                    <div className="flex flex-col items-stretch gap-1.5 rounded-xl bg-white/95 shadow-lg border border-gray-200 p-2">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setPhotoActionsOpen(false); setSampleSwap((s) => ({ ...s, open: true, error: '' })); }}
                        className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-800 text-left hover:bg-red-50"
                      >
                        ✨ Use this sample with your text
                      </button>
                      {/* AI-strip the supplier's sample decoration → blank canvas.
                          Cached server-side per SKU, so repeats are instant. */}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); applyBlankPhoto(); }}
                        disabled={blankPhoto.busy}
                        className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-800 text-left hover:bg-blue-50 disabled:opacity-60"
                        title={blankPhoto.error || undefined}
                      >
                        {blankPhoto.busy ? 'Removing decoration… (~30s)' : '🧼 Start from a blank'}
                      </button>
                      {jdsOriginalImageRef.current && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); restoreSampleImage(); }}
                          className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-500 text-left hover:bg-gray-50 hover:text-gray-800"
                        >
                          Restore original
                        </button>
                      )}
                      {blankPhoto.error && (
                        <span className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600">
                          {blankPhoto.error}
                        </span>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setPhotoActionsOpen((v) => !v); }}
                    aria-expanded={photoActionsOpen}
                    className="rounded-full bg-white/95 shadow-md border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:border-blue-400"
                  >
                    {photoActionsOpen ? '✕ Close' : '✨ Photo options'}
                  </button>
                </div>
              )}
              {sampleSwap.open && (
                <div
                  className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 pointer-events-auto"
                  onClick={() => !sampleSwap.busy && setSampleSwap((s) => ({ ...s, open: false }))}
                >
                  <div
                    className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 className="text-lg font-bold text-gray-900">Make this sample yours</h3>
                    <p className="mt-1 text-sm text-gray-500">
                      Like the sample design on this product? Tell us what it
                      should say instead, and AI redraws it in the same style
                      and spot with your words.
                    </p>
                    <label htmlFor="sample-swap-text" className="sr-only">Replacement text</label>
                    <input
                      id="sample-swap-text"
                      type="text"
                      maxLength={120}
                      autoFocus
                      value={sampleSwap.text}
                      onChange={(e) => setSampleSwap((s) => ({ ...s, text: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !sampleSwap.busy) personalizeSample(); }}
                      placeholder="e.g. The Anderson Family — Est. 2019"
                      className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-red"
                    />
                    {sampleSwap.error && (
                      <p className="mt-2 text-sm text-red-600">{sampleSwap.error}</p>
                    )}
                    <div className="mt-4 flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={sampleSwap.busy}
                        onClick={() => setSampleSwap((s) => ({ ...s, open: false }))}
                        className="rounded-lg px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-100 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={sampleSwap.busy || !sampleSwap.text.trim()}
                        onClick={personalizeSample}
                        className="rounded-lg bg-red px-4 py-2 text-sm font-bold text-white hover:bg-red-dark disabled:opacity-50"
                      >
                        {sampleSwap.busy ? 'Generating… (~15s)' : 'Generate preview'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : blankCanvasMode ? (
            <div className="absolute inset-4 border-2 border-dashed border-gray-300 rounded-lg flex items-center justify-center pointer-events-none">
              <p className="text-sm text-gray-400 font-medium">Blank canvas — add text, art, or AI designs</p>
            </div>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-gray-400">
              <Shirt className="h-16 w-16 mb-2" />
              <p className="text-sm font-medium">Select a product to start designing</p>
              <button
                type="button"
                onClick={e => { e.stopPropagation(); setActiveTool('products'); }}
                className="mt-2 text-sm text-red-600 font-semibold hover:underline"
              >
                Browse Products
              </button>
            </div>
          )}

          {/* No print-zone constraint: design elements live directly on
              the product photo and can be dragged/resized anywhere on it.
              WYSIWYG without bounds. Placement state still exists in case
              we want it back as a non-constraining export hint later. */}

          {/* Fabric renderer (gated on ?canvas=fabric). Sibling of the legacy
              element loop below — never both at once. The bridge owns its
              own <canvas> element which fills the parent via CSS. */}
          {useFabricRenderer && (
            <div className="absolute inset-0">
              {/* Suspense fallback shows a small spinner during the lazy chunk
                  load. The page's local DesignElement is stricter than the
                  design-studio module's (page narrows textShape to a union;
                  module accepts any string). Cast through unknown at the
                  boundary — both shapes are layout-compatible at runtime.
                  The duplicate type goes away when DesignStudioPage stops
                  declaring its own DesignElement. */}
              <Suspense
                fallback={
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <Loader2 className="h-6 w-6 text-gray-400 animate-spin" />
                  </div>
                }
              >
                <FabricRendererBridge
                  ref={fabricBridgeRef}
                  userRole={isAdmin ? 'admin' : 'customer'}
                  designElements={designElements as unknown as Parameters<typeof FabricRendererBridge>[0]['designElements']}
                  selectedElementId={selectedElementId}
                  currentView={currentView}
                  displayImage={displayImage}
                  onElementsChange={(next) => setDesignElements(next as unknown as DesignElement[])}
                  onSelectElement={setSelectedElementId}
                />
              </Suspense>
            </div>
          )}

          {/* Design elements on canvas — only render the ones belonging to
              the current view (front/back/sleeve). Legacy elements with no
              `side` are treated as 'front'. Hidden when ?canvas=fabric is
              active so the renderers don't double up. */}
          {!useFabricRenderer && designElements.filter(el => (el.side ?? 'front') === currentView).map(el => {
            const isSelected = selectedElementId === el.id;
            if (el.type === 'text' && el.fontFamily) loadGoogleFont(el.fontFamily);
            return (
              <div
                key={el.id}
                onMouseDown={e => handleElementMouseDown(e, el.id, 'move')}
                onTouchStart={e => handleElementTouchStart(e, el.id, 'move')}
                onClick={e => {
                  e.stopPropagation();
                  setSelectedElementId(el.id);
                  // On mobile, selecting a canvas element closes any open
                  // tool panel so the user can see / manipulate the element.
                  if (typeof window !== 'undefined' && window.innerWidth < 768) {
                    setActiveTool(null);
                  }
                }}
                data-el-wrapper
                data-el-id={el.id}
                data-blend={el.blend === 'multiply' ? 'multiply' : undefined}
                className={`absolute cursor-move ${isSelected ? 'ring-2 ring-blue-500 ring-offset-1' : ''}`}
                style={{
                  mixBlendMode: el.blend === 'multiply' ? 'multiply' : undefined,
                  left: `${el.x}%`,
                  top: `${el.y}%`,
                  width: `${el.width}%`,
                  // Shapes always carry an explicit height; images get one
                  // once free corner-drag has set it (stretching them off
                  // natural aspect). Text height stays derived from
                  // fontSize — its ratio change rides stretchY below.
                  height: el.type === 'shape'
                    ? `${el.height ?? el.width}%`
                    : el.type === 'image' && el.height != null
                      ? `${el.height}%`
                      : undefined,
                  transform: [
                    el.rotation ? `rotate(${el.rotation}deg)` : '',
                    el.type === 'text' && el.stretchY != null && el.stretchY !== 1
                      ? `scaleY(${el.stretchY})`
                      : '',
                  ].filter(Boolean).join(' ') || undefined,
                  // Without this the browser steals single-finger touches
                  // for page scrolling, so dragging an element on mobile
                  // both moved the element and scrolled the canvas.
                  touchAction: 'none',
                }}
              >
                {el.type === 'shape' ? (
                  <ShapeSvg
                    shape={el.shapeType ?? 'rect'}
                    fill={el.color ?? '#ec4899'}
                    fillEnabled={el.fillEnabled}
                    stroke={el.strokeColor}
                    strokeWidth={el.strokeWidth}
                    opacity={el.opacity}
                  />
                ) : el.type === 'image' ? (
                  <img
                    // Baked bitmap once ready (real pixels — survives
                    // html2canvas capture); CSS/SVG filter preview only
                    // while the bake is in flight.
                    src={bakedSrcFor(el) ?? el.content}
                    alt="Design element"
                    // With an explicit height the image stretches to fill the
                    // box (free-resize ratio change); object-contain would
                    // letterbox it back to natural aspect — and html2canvas
                    // ignores object-fit anyway, so fill keeps studio and
                    // capture in agreement.
                    className={`w-full pointer-events-none ${el.height != null ? 'h-full' : 'object-contain'} ${el.blend === 'multiply' ? '' : 'drop-shadow-lg'}`}
                    draggable={false}
                    style={{
                      borderRadius: el.borderRadius ? `${el.borderRadius}%` : undefined,
                      opacity: el.opacity != null ? el.opacity : undefined,
                      filter: bakedSrcFor(el) ? undefined : imageFilterCss(el.filter),
                    }}
                  />
                ) : el.textShape && el.textShape !== 'normal' ? (
                  <div className="pointer-events-none w-full">
                    <ShapedText
                      text={el.content}
                      shape={el.textShape}
                      intensity={el.shapeIntensity ?? 50}
                      fontSize={el.fontSize ?? 24}
                      color={el.color ?? '#fff'}
                      fontFamily={el.fontFamily ?? 'Inter'}
                      outline={el.outline}
                      strokeColor={el.strokeColor}
                      strokeWidth={el.strokeWidth}
                      letterSpacing={el.letterSpacing}
                      wordSpacing={el.wordSpacing}
                    />
                  </div>
                ) : (() => {
                  const stroke = resolveTextStroke(el);
                  const fontPx = ((el.fontSize ?? 24) * surfaceWidth) / 800;
                  // Legacy outline stays the four-corner text-shadow it always
                  // was. A real stroke uses -webkit-text-stroke, which
                  // html2canvas 1.4.1 does honour (webkitTextStrokeWidth ->
                  // strokeText, and it walks paint-order layers), so the saved
                  // mockup matches the studio.
                  const legacyOutline = !!stroke && !el.strokeWidth;
                  return (
                  <span
                    // whitespace-pre (not pre-wrap): the box always tracks
                    // the measured glyph width, so auto-wrap only ever fired
                    // when the box was clamped smaller than the text — lines
                    // the user never typed. Explicit newlines still break.
                    className="block whitespace-pre pointer-events-none"
                    style={{
                      // Compute fontSize in px from the measured surface
                      // width. cqw would be cleaner CSS but html2canvas
                      // doesn't resolve it correctly, so studio and capture
                      // disagreed on sizes by 2-4x — text overlapped art
                      // in the saved image even when it sat above in the
                      // studio. px is unambiguous in both.
                      fontSize: `${fontPx}px`,
                      color: el.color ?? '#fff',
                      fontFamily: el.fontFamily ?? 'Inter',
                      fontWeight: 700,
                      textAlign: el.textAlign ?? 'center',
                      letterSpacing: el.letterSpacing != null ? `${el.letterSpacing}em` : undefined,
                      wordSpacing: el.wordSpacing != null ? `${el.wordSpacing}em` : undefined,
                      lineHeight: el.lineHeight ?? 1.2,
                      ...(stroke && !legacyOutline ? {
                        WebkitTextStrokeWidth: `${(stroke.width * surfaceWidth) / 800}px`,
                        WebkitTextStrokeColor: stroke.color,
                        paintOrder: 'stroke fill',
                      } : {}),
                      textShadow: legacyOutline ? `
                        -1px -1px 0 rgba(0,0,0,0.5), 1px -1px 0 rgba(0,0,0,0.5),
                        -1px 1px 0 rgba(0,0,0,0.5), 1px 1px 0 rgba(0,0,0,0.5)
                      ` : stroke ? 'none' : '0 1px 3px rgba(0,0,0,0.3)',
                    }}
                  >
                    {el.content}
                  </span>
                  );
                })()}

                {/* Selection handles */}
                {isSelected && (
                  <>
                    {/* Corner resize handles */}
                    {RESIZE_CORNERS.map(corner => (
                      <div
                        key={corner}
                        onMouseDown={e => handleElementMouseDown(e, el.id, 'resize', corner)}
                        onTouchStart={e => handleElementTouchStart(e, el.id, 'resize', corner)}
                        // Visible handle is small on desktop, larger on
                        // mobile. The wrapping div has a 24px touch hit-area
                        // (-inset-3) so corner grabs land on a finger-sized
                        // target without making the visible handle huge.
                        style={{ touchAction: 'none' }}
                        className={`absolute z-10 ${CORNER_CURSOR[corner]} flex items-center justify-center -m-3 p-3 ${
                          corner === 'top-left'
                            ? '-top-3 -left-3'
                            : corner === 'top-right'
                              ? '-top-3 -right-3'
                              : corner === 'bottom-left'
                                ? '-bottom-3 -left-3'
                                : '-bottom-3 -right-3'
                        }`}
                      >
                        <span className="block w-4 h-4 md:w-3 md:h-3 bg-white border-2 border-blue-500 rounded-sm" />
                      </div>
                    ))}
                    {/* Delete button */}
                    <button
                      type="button"
                      onMouseDown={e => e.stopPropagation()}
                      onClick={e => {
                        e.stopPropagation();
                        removeElement(el.id);
                      }}
                      className="absolute -top-4 -right-4 z-20 flex h-6 w-6 items-center justify-center rounded-full bg-red-600 text-white shadow-md hover:bg-red-700 transition"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </>
                )}
              </div>
            );
          })}

          {/* Typical print area — a GUIDE, not a fence. Nothing is clamped
              against it; artwork still goes anywhere on the garment. It
              exists so a customer can see where a print normally lands
              instead of finding out at proof time. Sizes are
              industry-standard adult maxima from lib/printAreas, not our
              platens — swap them for the shop's real numbers and the
              label stops being conventional and starts being true.
              Rendered under the elements and the ghost, and before them in
              the DOM so it never catches a click. */}
          {!useFabricRenderer && !isJdsProduct && displayImage && (() => {
            const hooded = /hood/i.test(`${selectedProduct?.category ?? ''} ${selectedProduct?.name ?? ''}`);
            const area = imprintAreaFor(currentView, hooded);
            const r = imprintRectPct(area, currentView, hooded, canvasInches, canvasInchesH);
            return (
              <div
                data-print-area
                className="absolute pointer-events-none border border-dashed border-gray-400/50 rounded"
                style={{ left: `${r.left}%`, top: `${r.top}%`, width: `${r.width}%`, height: `${r.height}%` }}
              >
                <span className="absolute -top-px left-1 -translate-y-full text-[9px] md:text-[10px] font-medium text-gray-400 whitespace-nowrap">
                  {imprintLabel(area)}
                </span>
              </div>
            );
          })()}

          {/* Placeholder when no elements on the current side. Suppressed
              under ?canvas=fabric — the Fabric canvas paints its own
              background and we don't want a stray overlay catching clicks.
              Anchor the rectangle where the print will actually land:
                front  → chest, below the collar — but hooded styles photo
                         with the hood + drawcords eating the top third, so
                         their chest zone starts markedly lower
                back   → ~5in below the collar
                sleeve → centered on the sleeve
              Approximations assume a standard adult shirt ~28in tall,
              rendered as ~90% of canvas height with the collar landing
              near ~13% of canvas from top. */}
          {!useFabricRenderer && !isJdsProduct && designElements.filter(el => (el.side ?? 'front') === currentView).length === 0 && displayImage && (
            <div
              className="absolute inset-x-0 flex justify-center pointer-events-none"
              style={{
                top: isSleeveView
                  ? '45%'
                  : currentView === 'back'
                    ? '25%'
                    : /hood/i.test(`${selectedProduct?.category ?? ''} ${selectedProduct?.name ?? ''}`)
                      ? '34%'
                      : '18%',
              }}
            >
              <div className="border-2 border-dashed border-gray-300 rounded-xl w-[28%] aspect-[3/2] flex flex-col items-center justify-center gap-1">
                <Move className="h-5 w-5 md:h-6 md:w-6 text-gray-400" />
                <span className="text-[10px] md:text-xs font-semibold text-gray-400 uppercase tracking-wider text-center px-1">
                  Your Design Here
                </span>
              </div>
            </div>
          )}

          {/* Dimension readout — bottom-left of the design surface. Shows
              the selected element's width / height in % of canvas + inches
              (assuming a 12" t-shirt print area). Hidden when nothing is
              selected. */}
          <DimensionReadout
            element={selectedEl ?? null}
            canvasInches={canvasInches}
            canvasInchesH={canvasInchesH}
          />
      </div>
      </div>

      {/* View Switcher — opens when the customer taps the Sides button on
          the left rail (or the bottom nav on mobile). Positioned flush
          with the left rail on desktop so it reads as a slide-out from
          that column. On mobile it hangs above the bottom nav. */}
      {selectedProduct && frontImage && !showWelcome && viewSwitcherOpen && (
        <div className="fixed left-2 md:left-20 top-20 md:top-20 z-40 flex flex-col gap-2 bg-white rounded-xl shadow-xl border border-gray-200 p-1.5">
          {(['front', 'back', 'sleeve', 'sleeve_left'] as const).map(view => (
            <button
              key={view}
              type="button"
              onClick={e => {
                e.stopPropagation();
                setCurrentView(view);
                setViewSwitcherOpen(false);
              }}
              className={`flex flex-col items-center gap-0.5 rounded-lg border px-1 py-1 transition ${
                currentView === view
                  ? 'border-red-500 bg-red-50 text-red-600'
                  : 'border-transparent bg-white text-gray-500 hover:border-gray-300'
              }`}
              title={view}
            >
              <div className="h-8 w-8 md:h-10 md:w-10 rounded bg-gray-100 overflow-hidden flex items-center justify-center">
                {frontImage && (
                  <img
                    src={view === 'back' ? (backImage ?? frontImage) : (view === 'sleeve' || view === 'sleeve_left') ? (sideImage ?? frontImage) : frontImage}
                    style={view === 'sleeve_left' ? { transform: 'scaleX(-1)' } : undefined}
                    alt={view}
                    className="h-full w-full object-contain"
                  />
                )}
              </div>
              <span className="text-[9px] md:text-[11px] font-semibold capitalize">{view === 'sleeve' ? 'R Sleeve' : view === 'sleeve_left' ? 'L Sleeve' : view === 'back' ? 'Back' : 'Front'}</span>
            </button>
          ))}
        </div>
      )}
    </main>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Bottom-Right Product Card                                */
  /* ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- */
  /*  Render: Bottom Product Bar (CustomInk style)                     */
  /* ---------------------------------------------------------------- */

  const bottomBar = (
    <div className="fixed bottom-0 left-0 right-0 z-40 hidden md:flex items-center h-16 bg-white border-t border-gray-200 px-4 gap-4" onClick={e => e.stopPropagation()}>
      {/* Add Products button */}
      <button
        type="button"
        onClick={() => { setShowWelcome(false); setSelectedElementId(null); setActiveTool('products'); }}
        className="flex items-center gap-2 rounded-lg border-2 border-blue-600 px-4 py-2 text-sm font-semibold text-blue-600 hover:bg-blue-50 transition"
      >
        <span className="text-lg">+</span> Add Products
      </button>

      {/* Product thumbnail + info */}
      {selectedProduct && (
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="h-12 w-12 rounded bg-gray-100 overflow-hidden flex-shrink-0">
            {displayImage && <img src={displayImage} alt="" className="w-full h-full object-contain" />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-gray-900 truncate">{selectedProduct.name}</p>
              <button
                type="button"
                onClick={() => { setShowWelcome(false); setSelectedElementId(null); setActiveTool('products'); }}
                className="text-xs font-medium text-red-600 hover:underline whitespace-nowrap"
              >
                Change Product
              </button>
            </div>
            <div className="flex items-center gap-2">
              {productColors[selectedColorIdx]?.hex && (
                <span
                  className="inline-block h-4 w-4 rounded-full border border-gray-300 overflow-hidden"
                  style={{ backgroundColor: productColors[selectedColorIdx].hex }}
                >
                  {productColors[selectedColorIdx]?.swatch && (
                    <img src={productColors[selectedColorIdx].swatch!} alt="" className="w-full h-full object-cover" />
                  )}
                </span>
              )}
              <span className="text-xs text-gray-500">{productColors[selectedColorIdx]?.name ?? 'White'}</span>
              <button
                type="button"
                onClick={() => { setSelectedElementId(null); setActiveTool('details'); }}
                className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
              >
                Change Product Color
              </button>
              {/* Swap the catalog photo for your own shot of this view. */}
              <input
                ref={blankFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadCustomBlank(file);
                }}
              />
              <button
                type="button"
                disabled={blankUploading}
                onClick={() => blankFileRef.current?.click()}
                className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap disabled:opacity-50"
              >
                {blankUploading ? 'Uploading…' : customBlanks[currentView] ? 'Replace Photo' : 'Use My Photo'}
              </button>
              {customBlanks[currentView] && (
                <button
                  type="button"
                  onClick={clearCustomBlank}
                  className="text-xs font-medium text-gray-500 hover:underline whitespace-nowrap"
                >
                  Use Catalog Photo
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Right actions */}
      <div className="flex items-center gap-3 ml-auto">
        <div className="relative">
          <div className="flex">
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center gap-2 rounded-l-lg border-2 border-r-0 border-orange-600 px-4 py-2.5 text-sm font-bold text-orange-600 hover:bg-orange-50 transition disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {isSaving ? (storeAdminSession ? 'Submitting...' : 'Saving...') : (storeAdminSession ? 'Submit' : 'Save')}
            </button>
            <button
              type="button"
              onClick={() => setShowShareMenu(prev => !prev)}
              className="flex items-center rounded-r-lg border-2 border-orange-600 px-2.5 py-2.5 text-sm font-bold text-orange-600 hover:bg-orange-50 transition"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
          {showShareMenu && (
            <div className="absolute bottom-full right-0 mb-2 w-56 rounded-xl bg-white border border-gray-200 shadow-2xl py-2 z-[100]">
              <p className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Share</p>
              <button onClick={handleShareFacebook} className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition">
                <span className="text-blue-600">f</span> Share on Facebook
              </button>
              <button onClick={handleShareTwitter} className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition">
                <span className="text-sky-500">𝕏</span> Share on X / Twitter
              </button>
              <button onClick={handleShareEmail} className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition">
                <span>✉️</span> Email Design
              </button>
              <button onClick={handleCopyLink} className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition">
                <span>🔗</span> Copy Link
              </button>
              <div className="border-t border-gray-100 my-1" />
              <p className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Download</p>
              <button onClick={handleDownload} className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition">
                <span>⬇️</span> Download Image
              </button>
              {(storeAdminSession || isAdmin) && (
                <>
                  <div className="border-t border-gray-100 my-1" />
                  <p className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                    {storeAdminSession ? 'Store' : 'Admin'}
                  </p>
                  <button
                    onClick={() => { setShowShareMenu(false); setLibrarySaveOpen(true); }}
                    className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition"
                  >
                    <Save className="w-4 h-4 text-orange-600" />
                    {storeAdminSession ? 'Submit design to store' : 'Save to Art Library'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={cgcMode ? handleCgcUseDesign : handleGetPrice}
          disabled={cgcBusy}
          className="flex items-center gap-2 rounded-lg bg-orange-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-orange-700 transition disabled:opacity-60"
        >
          {cgcBusy
            ? <Loader2 className="h-4 w-4 animate-spin" />
            : cgcMode ? <Sparkles className="h-4 w-4" /> : <Tag className="h-4 w-4" />}
          {cgcMode ? 'Use This Design' : 'Get Price'}
        </button>
      </div>
    </div>
  );

  /* ---------------------------------------------------------------- */
  /*  Render: Edit Text Panel (shows when text element is selected)    */
  /* ---------------------------------------------------------------- */

  // Compact floating Edit Text toolbar — mobile only.
  // Desktop gets the full side panel below (textSidePanel).
  const textToolbar = showTextEditor && selectedEl && selectedEl.type === 'text' ? (
    <div
      // Two-row wrapping palette pinned just above the main bottom toolbar.
      // flex-wrap lets the ~14 controls reflow onto a second row instead of
      // overflowing horizontally; shrink-0 children keep their tap-target
      // width. bottom-[8.5rem] clears the two-row mobile dock (tool nav
      // ~64px + action row ~48-52px) plus breathing room.
      className="md:hidden fixed bottom-[8.5rem] left-2 right-2 z-40 flex flex-wrap items-center justify-center gap-0.5 bg-white rounded-xl shadow-lg border border-gray-200 px-1.5 py-1 [&>*]:shrink-0"
      onClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onTouchStart={e => e.stopPropagation()}
    >

      {/* Edit content */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'tx' ? null : 'tx')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'tx' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>
          <Type className="h-4 w-4" /><span>Text</span>
        </button>
        {textPop === 'tx' && (
          <div className="absolute bottom-full left-0 mb-2 bg-white border rounded-lg shadow-xl p-2 w-64 z-50">
            <textarea
              value={selectedEl.content}
              onChange={e => updateElement(selectedEl.id, { content: e.target.value })}
              rows={3}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y"
              style={{ fontSize: '16px' }}
              autoFocus
            />
            <p className="text-[10px] text-gray-400 px-1 mt-1">Enter starts a new line</p>
          </div>
        )}
      </div>

      {/* Font */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'fn' ? null : 'fn')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'fn' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`} style={{ fontFamily: selectedEl.fontFamily ?? 'Inter' }}>
          Aa<span>Font</span>
        </button>
        {textPop === 'fn' && (
          <div className="absolute bottom-full left-0 mb-2 bg-white border rounded-lg shadow-xl w-72 z-50 overflow-hidden">
            <FontPicker
              selectedFont={selectedEl.fontFamily ?? 'Inter'}
              onSelect={(name) => {
                updateElement(selectedEl.id, { fontFamily: name });
                setTextPop(null);
              }}
              loadFont={loadGoogleFont}
              onFontReady={() => setFontsReady((n) => n + 1)}
              autoFocus
            />
          </div>
        )}
      </div>

      {/* Color */}
      <label className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100 cursor-pointer">
        <span className="h-4 w-4 rounded-full border border-gray-300" style={{ background: selectedEl.color ?? '#000' }} />
        <span>Color</span>
        <input
          type="color"
          value={selectedEl.color ?? '#000000'}
          onChange={e => updateElement(selectedEl.id, { color: e.target.value })}
          className="sr-only"
        />
      </label>

      {/* Shape */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'sh' ? null : 'sh')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'sh' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>
          ⌒<span>Shape</span>
        </button>
        {textPop === 'sh' && (
          <div className="absolute bottom-full left-0 mb-2 bg-white border rounded-lg shadow-xl p-2 w-60 z-50">
            <div className="grid grid-cols-3 gap-1.5">
              {TEXT_SHAPES.map(shape => (
                <button
                  key={shape.name}
                  type="button"
                  onClick={() => updateElement(selectedEl.id, { textShape: shape.name, shapeIntensity: selectedEl.shapeIntensity ?? 50 })}
                  className={`rounded-lg border px-1.5 py-1.5 text-[9px] font-bold transition ${(selectedEl.textShape ?? 'normal') === shape.name ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                  {shape.label}
                </button>
              ))}
            </div>
            {selectedEl.textShape && selectedEl.textShape !== 'normal' && (
              <div className="mt-2 pt-2 border-t border-gray-200">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] text-gray-500">Intensity</span>
                  <span className="text-[10px] text-gray-400">{selectedEl.shapeIntensity ?? 50}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={selectedEl.shapeIntensity ?? 50}
                  onChange={e => updateElement(selectedEl.id, { shapeIntensity: Number(e.target.value) })}
                  className="w-full accent-blue-600"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Size */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'sz' ? null : 'sz')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'sz' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>⤢<span>Size</span></button>
        {textPop === 'sz' && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50">
            <div className="flex items-center gap-2">
              <HoldRepeatButton onPress={() => updateElement(selectedEl.id, { fontSize: inchesToFontSize(Math.max(0.1, fontSizeInches(selectedEl.fontSize ?? 24) - 0.1)) })} className="w-8 h-8 rounded border border-gray-200 text-gray-600 font-bold">-</HoldRepeatButton>
              <span className="flex-1 text-center text-sm font-semibold tabular-nums">{fontSizeInches(selectedEl.fontSize ?? 24).toFixed(1)}″</span>
              <HoldRepeatButton onPress={() => updateElement(selectedEl.id, { fontSize: inchesToFontSize(Math.min(canvasInches, fontSizeInches(selectedEl.fontSize ?? 24) + 0.1)) })} className="w-8 h-8 rounded border border-gray-200 text-gray-600 font-bold">+</HoldRepeatButton>
            </div>
          </div>
        )}
      </div>

      {/* Rotate */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'rt' ? null : 'rt')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'rt' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>↻<span>Rotate</span></button>
        {textPop === 'rt' && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-white border rounded-lg shadow-xl p-3 w-48 z-50">
            <div className="flex items-center gap-2">
              <input type="range" min={-180} max={180} value={selectedEl.rotation ?? 0} onChange={e => updateElement(selectedEl.id, { rotation: Number(e.target.value) })} className="flex-1 accent-blue-600" />
              <span className="text-xs w-10 text-right">{selectedEl.rotation ?? 0}°</span>
            </div>
          </div>
        )}
      </div>

      {/* Spacing */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'sp' ? null : 'sp')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'sp' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>↔<span>Space</span></button>
        {textPop === 'sp' && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-white border rounded-lg shadow-xl p-3 w-60 z-50 space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-gray-500">Letters</span>
                <span className="text-[10px] text-gray-400">{(selectedEl.letterSpacing ?? 0).toFixed(2)}em</span>
              </div>
              <input type="range" min={-20} max={100} step={1} value={Math.round((selectedEl.letterSpacing ?? 0) * 100)} onChange={e => updateElement(selectedEl.id, { letterSpacing: Number(e.target.value) / 100 })} className="w-full accent-blue-600" />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-gray-500">Words</span>
                <span className="text-[10px] text-gray-400">{(selectedEl.wordSpacing ?? 0).toFixed(2)}em</span>
              </div>
              <input type="range" min={-30} max={300} step={5} value={Math.round((selectedEl.wordSpacing ?? 0) * 100)} onChange={e => updateElement(selectedEl.id, { wordSpacing: Number(e.target.value) / 100 })} className="w-full accent-blue-600" />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-gray-500">Lines</span>
                <span className="text-[10px] text-gray-400">{(selectedEl.lineHeight ?? 1.2).toFixed(1)}</span>
              </div>
              <input type="range" min={50} max={300} step={5} value={Math.round((selectedEl.lineHeight ?? 1.2) * 100)} onChange={e => updateElement(selectedEl.id, { lineHeight: Number(e.target.value) / 100 })} className="w-full accent-blue-600" />
            </div>
          </div>
        )}
      </div>

      {/* Align */}
      <div className="relative">
        <button type="button" onClick={() => setTextPop(textPop === 'al' ? null : 'al')} className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'al' ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}>≡<span>Align</span></button>
        {textPop === 'al' && (
          <div className="absolute bottom-full right-0 mb-2 bg-white border rounded-lg shadow-xl p-2 flex gap-1 z-50">
            {(['left', 'center', 'right'] as const).map(align => (
              <button
                key={align}
                type="button"
                onClick={() => { updateElement(selectedEl.id, { textAlign: align }); setTextPop(null); }}
                className={`px-3 py-1.5 rounded text-[10px] font-medium ${selectedEl.textAlign === align ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
              >
                {align}
              </button>
            ))}
            <button
              type="button"
              onClick={() => { updateElement(selectedEl.id, { x: 50 - selectedEl.width / 2 }); setTextPop(null); }}
              className="px-3 py-1.5 rounded text-[10px] font-medium bg-gray-100 text-gray-700 hover:bg-gray-200"
            >
              center on shirt
            </button>
          </div>
        )}
      </div>

      {/* Outline — colour and thickness, not just on/off. The collegiate
          two-tone look is the whole reason this control exists. */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setTextPop(textPop === 'ol' ? null : 'ol')}
          className={`px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 ${textPop === 'ol' || resolveTextStroke(selectedEl) ? 'bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-100'}`}
        >
          <span className="text-sm">◌</span>
          <span>Outline</span>
        </button>
        {textPop === 'ol' && (
          <div className="absolute bottom-full right-0 mb-2 w-56 bg-white border rounded-lg shadow-xl p-3 z-50 space-y-2.5">
            <button
              type="button"
              onClick={() => updateElement(selectedEl.id, outlineTogglePatch(selectedEl))}
              className={`w-full px-3 py-1.5 rounded text-[11px] font-medium border ${resolveTextStroke(selectedEl) ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}
            >
              {resolveTextStroke(selectedEl) ? 'Outline on' : 'Outline off'}
            </button>
            {resolveTextStroke(selectedEl) && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-gray-600">Colour</span>
                  <input
                    type="color"
                    value={selectedEl.strokeColor ?? '#000000'}
                    onChange={e => updateElement(selectedEl.id, {
                      strokeColor: e.target.value,
                      // A legacy design has no width yet; adopt the default
                      // so picking a colour actually shows that colour.
                      strokeWidth: selectedEl.strokeWidth || Math.max(1, Math.round((selectedEl.fontSize ?? 24) * DEFAULT_STROKE_RATIO)),
                    })}
                    className="h-7 w-12 rounded border border-gray-200 bg-white"
                    aria-label="Outline colour"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-gray-600">Thickness</span>
                    <span className="text-[11px] text-gray-500">
                      {Math.round(((selectedEl.strokeWidth || 0) / (selectedEl.fontSize ?? 24)) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1} max={MAX_STROKE_PCT} step={1}
                    value={Math.min(MAX_STROKE_PCT, Math.max(1, Math.round(((selectedEl.strokeWidth || 0) / (selectedEl.fontSize ?? 24)) * 100)))}
                    // Stored as a share of the font size so resizing the text
                    // keeps the border in proportion instead of thinning out.
                    onChange={e => updateElement(selectedEl.id, {
                      strokeWidth: Math.max(1, ((selectedEl.fontSize ?? 24) * Number(e.target.value)) / 100),
                      strokeColor: selectedEl.strokeColor ?? defaultStrokeColor(selectedEl.color),
                    })}
                    className="w-full accent-blue-600"
                    aria-label="Outline thickness"
                  />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="w-px h-7 bg-gray-200 mx-0.5" />

      {/* Duplicate */}
      <button type="button" onClick={() => duplicateElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-gray-600 hover:bg-gray-100">⧉<span>Copy</span></button>

      {/* Delete */}
      <button type="button" onClick={() => removeElement(selectedEl.id)} className="px-2 py-1.5 rounded-md text-[10px] font-semibold flex flex-col items-center w-11 text-red-600 hover:bg-red-50">🗑<span>Delete</span></button>

      <div className="w-px h-7 bg-gray-200 mx-0.5" />

      {/* Done */}
      <button type="button" onClick={() => setSelectedElementId(null)} className="px-2 py-1.5 rounded-md text-[10px] text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
    </div>
  ) : null;

  // Desktop-only Edit Text side panel — lives in the same left flyout
  // slot as the other tool panels (Upload / Add Text / Add Art). No
  // popovers; everything is stacked so the user can scroll through
  // controls without tapping through menus.
  const textSidePanel = showTextEditor && selectedEl && selectedEl.type === 'text' ? (
    <div
      className="hidden md:flex fixed top-16 left-20 bottom-0 w-80 z-30 flex-col overflow-y-auto bg-white shadow-xl border-r border-gray-200"
      onClick={e => e.stopPropagation()}
    >
      <div className="sticky top-0 bg-white z-10 flex items-center justify-between px-5 py-3 border-b border-gray-200">
        <span className="font-semibold text-gray-900">Edit Text</span>
        <button type="button" onClick={() => setSelectedElementId(null)} className="text-gray-400 hover:text-gray-700"><X className="h-5 w-5" /></button>
      </div>

      <div className="p-5 space-y-5">
        <textarea
          value={selectedEl.content}
          onChange={e => updateElement(selectedEl.id, { content: e.target.value })}
          rows={3}
          className="w-full rounded-lg border border-gray-200 px-4 py-3 text-center text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y"
          style={{ fontSize: '16px' }}
        />

        <div>
          <span className="text-sm text-gray-600 mb-2 block">Font</span>
          <div className="rounded-lg border border-gray-200 overflow-hidden">
            <FontPicker
              selectedFont={selectedEl.fontFamily ?? 'Inter'}
              onSelect={(name) => updateElement(selectedEl.id, { fontFamily: name })}
              loadFont={loadGoogleFont}
              onFontReady={() => setFontsReady((n) => n + 1)}
            />
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Size</span>
          <div className="flex items-center gap-2">
            <HoldRepeatButton onPress={() => updateElement(selectedEl.id, { fontSize: inchesToFontSize(Math.max(0.1, fontSizeInches(selectedEl.fontSize ?? 24) - 0.1)) })} className="w-8 h-8 rounded border border-gray-200 text-gray-600 font-bold">-</HoldRepeatButton>
            <span className="text-sm font-semibold w-12 text-center tabular-nums">{fontSizeInches(selectedEl.fontSize ?? 24).toFixed(1)}″</span>
            <HoldRepeatButton onPress={() => updateElement(selectedEl.id, { fontSize: inchesToFontSize(Math.min(canvasInches, fontSizeInches(selectedEl.fontSize ?? 24) + 0.1)) })} className="w-8 h-8 rounded border border-gray-200 text-gray-600 font-bold">+</HoldRepeatButton>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Color</span>
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-500">{selectedEl.color ?? '#000000'}</span>
            <input type="color" value={selectedEl.color ?? '#000000'} onChange={e => updateElement(selectedEl.id, { color: e.target.value })} className="h-8 w-8 cursor-pointer rounded border border-gray-200" />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm text-gray-600">Text Shape</span>
            <span className="text-xs text-gray-400 capitalize">{selectedEl.textShape ?? 'normal'}</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {TEXT_SHAPES.map(shape => (
              <button
                key={shape.name}
                type="button"
                onClick={() => updateElement(selectedEl.id, { textShape: shape.name, shapeIntensity: selectedEl.shapeIntensity ?? 50 })}
                className={`rounded-lg border px-2 py-2.5 text-[10px] font-bold transition ${(selectedEl.textShape ?? 'normal') === shape.name ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
              >
                {shape.label}
              </button>
            ))}
          </div>
          {selectedEl.textShape && selectedEl.textShape !== 'normal' && (
            <div className="mt-3">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-gray-500">Shape Intensity</span>
                <span className="text-xs text-gray-400">{selectedEl.shapeIntensity ?? 50}%</span>
              </div>
              <input type="range" min={10} max={100} value={selectedEl.shapeIntensity ?? 50} onChange={e => updateElement(selectedEl.id, { shapeIntensity: Number(e.target.value) })} className="w-full accent-blue-600" />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Rotation</span>
          <div className="flex items-center gap-2 flex-1 ml-4">
            <input type="range" min={-180} max={180} value={selectedEl.rotation ?? 0} onChange={e => updateElement(selectedEl.id, { rotation: Number(e.target.value) })} className="flex-1 accent-blue-600" />
            <span className="text-sm text-gray-700 w-10 text-right">{selectedEl.rotation ?? 0}&deg;</span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Letters</span>
          <div className="flex items-center gap-2 flex-1 ml-4">
            <input type="range" min={-20} max={100} step={1} value={Math.round((selectedEl.letterSpacing ?? 0) * 100)} onChange={e => updateElement(selectedEl.id, { letterSpacing: Number(e.target.value) / 100 })} className="flex-1 accent-blue-600" />
            <span className="text-sm text-gray-700 w-14 text-right">{(selectedEl.letterSpacing ?? 0).toFixed(2)}em</span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Words</span>
          <div className="flex items-center gap-2 flex-1 ml-4">
            <input type="range" min={-30} max={300} step={5} value={Math.round((selectedEl.wordSpacing ?? 0) * 100)} onChange={e => updateElement(selectedEl.id, { wordSpacing: Number(e.target.value) / 100 })} className="flex-1 accent-blue-600" />
            <span className="text-sm text-gray-700 w-14 text-right">{(selectedEl.wordSpacing ?? 0).toFixed(2)}em</span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Lines</span>
          <div className="flex items-center gap-2 flex-1 ml-4">
            <input type="range" min={50} max={300} step={5} value={Math.round((selectedEl.lineHeight ?? 1.2) * 100)} onChange={e => updateElement(selectedEl.id, { lineHeight: Number(e.target.value) / 100 })} className="flex-1 accent-blue-600" />
            <span className="text-sm text-gray-700 w-14 text-right">{(selectedEl.lineHeight ?? 1.2).toFixed(1)}</span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Outline</span>
          <div className="flex items-center gap-2">
            {resolveTextStroke(selectedEl) && (
              <input
                type="color"
                value={selectedEl.strokeColor ?? '#000000'}
                onChange={e => updateElement(selectedEl.id, {
                  strokeColor: e.target.value,
                  strokeWidth: selectedEl.strokeWidth || Math.max(1, Math.round((selectedEl.fontSize ?? 24) * DEFAULT_STROKE_RATIO)),
                })}
                className="h-7 w-10 rounded border border-gray-200 bg-white"
                aria-label="Outline colour"
              />
            )}
            <button type="button" onClick={() => updateElement(selectedEl.id, outlineTogglePatch(selectedEl))} className={`px-4 py-1.5 text-xs font-medium rounded-lg border transition ${resolveTextStroke(selectedEl) ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
              {resolveTextStroke(selectedEl) ? 'On' : 'Off'}
            </button>
          </div>
        </div>

        {resolveTextStroke(selectedEl) && (
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-600">Thickness</span>
            <div className="flex items-center gap-2 flex-1 ml-4">
              <input
                type="range" min={1} max={MAX_STROKE_PCT} step={1}
                value={Math.min(MAX_STROKE_PCT, Math.max(1, Math.round(((selectedEl.strokeWidth || 0) / (selectedEl.fontSize ?? 24)) * 100)))}
                onChange={e => updateElement(selectedEl.id, {
                  strokeWidth: Math.max(1, ((selectedEl.fontSize ?? 24) * Number(e.target.value)) / 100),
                  strokeColor: selectedEl.strokeColor ?? defaultStrokeColor(selectedEl.color),
                })}
                className="flex-1 accent-blue-600"
              />
              <span className="text-sm text-gray-700 w-14 text-right">
                {Math.round(((selectedEl.strokeWidth || 0) / (selectedEl.fontSize ?? 24)) * 100)}%
              </span>
            </div>
          </div>
        )}

        {/* Phase 2 PR #14: text effects (drop shadow / real stroke /
            gradient fill). Drop shadow and gradient are still Fabric-only
            and round-trip through save/load; strokeColor/strokeWidth are
            no longer — the legacy renderer paints them too now (see
            resolveTextStroke), which is what the Outline control above
            writes. */}
        {useFabricRenderer && (
          <div>
            <span className="text-sm text-gray-600 mb-2 block">Effects</span>
            <TextEffectsPanel
              element={{
                id: selectedEl.id,
                shadow: selectedEl.shadow,
                strokeColor: selectedEl.strokeColor,
                strokeWidth: selectedEl.strokeWidth,
                gradient: selectedEl.gradient,
              }}
              onUpdate={(updates) => updateElement(selectedEl.id, updates)}
            />
          </div>
        )}

        <div className="grid grid-cols-4 gap-2">
          <button type="button" onClick={() => updateElement(selectedEl.id, { x: 50 - selectedEl.width / 2 })} className="flex flex-col items-center gap-1 rounded-lg border border-gray-200 p-2 hover:bg-gray-50 text-gray-600">
            <Move className="h-4 w-4" />
            <span className="text-[9px] font-medium">Center</span>
          </button>
          {(['left', 'center', 'right'] as const).map(align => (
            <button
              key={align}
              type="button"
              onClick={() => updateElement(selectedEl.id, { textAlign: align })}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 transition ${selectedEl.textAlign === align ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}
            >
              <Type className="h-4 w-4" />
              <span className="text-[9px] font-medium capitalize">{align}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-2">
          <button type="button" onClick={() => duplicateElement(selectedEl.id)} className="rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">Duplicate</button>
          <button type="button" onClick={() => removeElement(selectedEl.id)} className="rounded-lg border border-red-200 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50">Delete</button>
        </div>
      </div>
    </div>
  ) : null;

  /* ---------------------------------------------------------------- */
  /*  Final Render                                                     */
  /* ---------------------------------------------------------------- */

  const loginPromptModal = showLoginPrompt ? (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4" onClick={() => setShowLoginPrompt(false)}>
      <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 text-center" onClick={e => e.stopPropagation()}>
        <Save className="h-10 w-10 text-blue-600 mx-auto mb-4" />
        <h3 className="text-lg font-bold text-gray-900 mb-2">Sign in to save your design</h3>
        <p className="text-sm text-gray-500 mb-6">Create an account or log in to save designs and access them from any device.</p>
        <div className="flex gap-3">
          <button
            onClick={() => setShowLoginPrompt(false)}
            className="flex-1 rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition"
          >
            Cancel
          </button>
          <Link
            to="/auth"
            className="flex-1 rounded-lg bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 transition text-center"
          >
            Sign In
          </Link>
        </div>
      </div>
    </div>
  ) : null;

  const reauthModal = reauth.open ? (
    <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4"
      onClick={() => setReauth((r) => ({ ...r, open: false }))}>
      <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-bold text-gray-900 mb-1">Your session expired</h3>
        <p className="text-sm text-gray-500 mb-4">Sign in again to save — your design is right here waiting, nothing is lost.</p>
        <form onSubmit={(e) => { e.preventDefault(); void submitReauth(); }} className="space-y-3">
          <input
            type="email" autoFocus placeholder="Email" value={reauth.email}
            onChange={(e) => setReauth((r) => ({ ...r, email: e.target.value }))}
            className="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <input
            type="password" placeholder="Password" value={reauth.password}
            onChange={(e) => setReauth((r) => ({ ...r, password: e.target.value }))}
            className="w-full rounded-lg border border-gray-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {reauth.error && <p className="text-xs font-medium text-red-600">{reauth.error}</p>}
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={() => setReauth((r) => ({ ...r, open: false }))}
              className="flex-1 rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
              Cancel
            </button>
            <button type="submit" disabled={reauth.busy}
              className="flex-1 rounded-lg bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">
              {reauth.busy ? 'Signing in…' : 'Sign in & save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null;

  // Cross-renderer guard: a row saved through the Fabric (?canvas=fabric)
  // renderer can't be displayed by the legacy positioned-div code (the
  // shapes are incompatible). When that happens, show a small panel
  // pointing the user to the same URL with the flag flipped on, instead
  // of attempting to render and producing a blank canvas. Only triggers
  // when the flag is OFF and the loaded design is a v2 object.
  if (!useFabricRenderer && incomingIsV2) {
    const here = location.pathname + location.search;
    const flagged = here + (location.search ? '&' : '?') + 'canvas=fabric';
    return (
      <div className="h-screen [height:100dvh] w-screen overflow-hidden bg-gray-100 flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-8 text-center">
          <Sparkles className="h-10 w-10 mx-auto mb-3 text-blue-600" />
          <h2 className="text-xl font-bold text-gray-900 mb-2">Saved in the new editor</h2>
          <p className="text-sm text-gray-600 mb-6">
            This design was last saved using our new design editor. Open it
            there to make further changes.
          </p>
          <a
            href={flagged}
            className="inline-block px-5 py-2.5 rounded-lg bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700"
          >
            Open in new editor
          </a>
          <div className="mt-4">
            <Link to="/account" className="text-xs text-gray-500 hover:underline">
              Back to my designs
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-screen overflow-hidden bg-gray-100 flex flex-col touch-manipulation">
      <Seo
        title={
          storeBrand
            ? `Design Studio · ${storeBrand.name}`
            : 'Design Studio · Custom T-Shirt Designer · TShirt Brothers'
        }
        description="Free online t-shirt designer. Upload art, add text, generate AI designs, drop shapes — see your mockup live and get an instant quote."
        path="/design"
      />
      {/* Crawlable page intro. The studio is a full-viewport app with no
          headings of its own, so the prerendered HTML had zero H1–H3 and
          ~150 words — a priority-0.8 sitemap page with nothing on it
          (SEO audit 2026-11-20). Visually hidden because there's no room in
          the 100dvh layout, but it's real, accurate copy that screen-reader
          users also get as the page's heading. */}
      <section className="sr-only" aria-labelledby="design-studio-h1">
        <h1 id="design-studio-h1">Free Online T-Shirt Designer — TShirt Brothers Design Studio</h1>
        <p>
          Design custom t-shirts, hoodies, hats and more right in your browser. Upload your own
          artwork, add text, generate AI designs, or drop in shapes, then see
          a live mockup on the garment and color you pick.
        </p>
        <h2>From mockup to printed order</h2>
        <p>
          When the design looks right, get an instant quote. We print it at our shop in Fairburn,
          GA with screen printing, DTF transfers or embroidery, with pickup for the Atlanta metro
          or shipping to your door.
        </p>
      </section>
      <ImageFilterDefs />
      {headerBar}
      {leftToolbar}
      {bottomToolbar}
      {!showWelcome && !showTextEditor && toolPanel}
      {textToolbar}
      {textSidePanel}
      {imageToolbar}
      {shapeToolbar}
      {canvas}
      {mobileCoachCard}
      {useFabricRenderer && (
        <LayersPanel
          elements={designElements}
          currentView={currentView}
          selectedElementId={selectedElementId}
          onSelect={(id) => setSelectedElementId(id)}
          onBringForward={bringForward}
          onSendBackward={sendBackward}
          onBringToFront={bringToFront}
          onSendToBack={sendToBack}
          onRemove={removeElement}
        />
      )}
      {bottomBar}
      {loginPromptModal}
      {reauthModal}

      {/* Visual image cropper. Mounts only when an image is being cropped;
          Apply replaces el.content with the cropped data URL. Save flow
          will then upload the new image to Spaces on the next save. */}
      {croppingElement && croppingElement.type === 'image' && (
        <CropModal
          src={croppingElement.content}
          onCancel={() => setCroppingElementId(null)}
          onApply={(dataUrl) => {
            updateElement(croppingElement.id, { content: dataUrl });
            setCroppingElementId(null);
          }}
        />
      )}

      {/* Paint-to-erase editor. Mounts only while an image is being erased;
          Apply replaces el.content with the erased PNG data URL, which the
          save flow uploads to Spaces like any other data: image. */}
      {erasingElement && erasingElement.type === 'image' && (
        <EraserModal
          src={erasingElement.content}
          onCancel={() => setErasingElementId(null)}
          onApply={(dataUrl) => {
            updateElement(erasingElement.id, { content: dataUrl });
            setErasingElementId(null);
          }}
        />
      )}

      {/* Remove Background Prompt */}
      {pendingUpload && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-900 mb-4 text-center">Remove Background?</h3>
            <div className="flex justify-center mb-4">
              <img
                src={pendingUpload}
                alt="Uploaded"
                className="max-h-48 rounded-lg border border-gray-200 object-contain"
              />
            </div>
            <p className="text-sm text-gray-500 text-center mb-6">
              Would you like to remove the background from this image?
            </p>
            {isRemovingBg ? (
              <div className="flex items-center justify-center gap-2 py-3">
                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                <span className="text-sm font-medium text-gray-700">Removing background...</span>
              </div>
            ) : (
              <div className="flex gap-3">
                <button
                  onClick={handleKeepOriginal}
                  className="flex-1 rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition"
                >
                  No, Keep Original
                </button>
                <button
                  onClick={handleRemoveBg}
                  className="flex-1 rounded-lg bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 transition"
                >
                  Yes, Remove Background
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Save to Art Library modal (admin) */}
      {librarySaveOpen && (
        <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4" onClick={() => !librarySaving && setLibrarySaveOpen(false)}>
          <form
            onSubmit={(e) => { e.preventDefault(); handleSaveToLibrary(); }}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-semibold text-gray-900">
                {storeAdminSession ? 'Submit design to store' : 'Save to Art Library'}
              </h3>
              <button type="button" onClick={() => setLibrarySaveOpen(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              {storeAdminSession
                ? 'Sends your design to TSB for review. Once approved, TSB will publish it as a product on your store — you\'ll pick the shirt style and price with them.'
                : 'Composes the current front-side elements into a transparent PNG and saves it as an Art Library asset (no product needed).'}
            </p>
            <div>
              <label className="text-xs font-medium text-gray-700 block mb-1">Name *</label>
              <input
                type="text" required autoFocus
                value={librarySaveName}
                onChange={(e) => setLibrarySaveName(e.target.value)}
                placeholder="e.g. Vintage axe logo"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-700 block mb-1">Category</label>
              <select
                value={librarySaveCategory}
                onChange={(e) => setLibrarySaveCategory(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
              >
                {['general', 'logos', 'typography', 'illustrations', 'backgrounds', 'badges', 'icons', 'patterns'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setLibrarySaveOpen(false)} disabled={librarySaving} className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg">Cancel</button>
              <button type="submit" disabled={librarySaving || !librarySaveName.trim()} className="px-4 py-2 text-sm font-medium text-white bg-orange-500 hover:bg-orange-600 rounded-lg disabled:opacity-50 flex items-center gap-2">
                {librarySaving && <Loader2 className="w-4 h-4 animate-spin" />}
                {librarySaving ? (storeAdminSession ? 'Submitting…' : 'Saving…') : (storeAdminSession ? 'Submit for review' : 'Save to Library')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 3D wrap preview modal (drinkware only). */}
      {wrapShape && preview3D && (
        <Design3DPreview
          open
          onClose={() => setPreview3D(null)}
          shape={wrapShape}
          designPng={preview3D.png}
          productName={selectedProduct?.name ?? 'Product'}
          colorHex={productColors[selectedColorIdx]?.hex ?? null}
          imageUrl={selectedColorImage || selectedProduct?.image_url || null}
        />
      )}
    </div>
  );
}
