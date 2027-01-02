"""The keychain outlines and lettering, in millimetres.

Everything here mirrors what the admin page draws, so the plastic matches the
preview the operator approved:

  * the outlines are the paths in the site's
    client/src/pages/admin/keychainKeyShape.ts and keychainTicketShape.ts;
  * the name layout is the same arithmetic as KeychainDesigner.tsx
    (keyNameFit / nameLayout), measured against the same fonts;
  * the QR grid is not computed here at all — the server puts the module rows
    on the job, so the page and the printer use one grid.

Coordinates in the source paths run y-down, like SVG. Everything is converted
to y-up once, on the way out, so the part is not mirrored.
"""
import os
import re

from shapely.geometry import Polygon
from shapely.ops import unary_union
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import RecordingPen

HERE = os.path.dirname(os.path.abspath(__file__))

ARIAL_BOLD = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
HERCULANUM = '/System/Library/Fonts/Supplemental/Herculanum.ttf'
ARIAL_CAP = 0.716          # capital height as a share of the font size
NAME_PAD = 1.5

# Key tag: the name box on the blade, and the QR square in the head.
KEY_NAME = dict(x0=27.5, x1=102.5, y0=-5.15, y1=7.7, gapRatio=0.3, fill=0.97)
KEY_QR = dict(x=-13.75, y=-13.75, w=27.5)

# Ticket: the name area, its lettering, and the QR in the stub.
TICKET_NAME = dict(x0=24.5, x1=76, yc=20, cap1=8, oneMin=5, cap2=6.2, gap=2.2, capRatio=0.578)
TICKET_QR = dict(x=81.25, y=6.25, w=27.5)


# ─── fonts ────────────────────────────────────────────────────────────────
_fonts = {}


def _font(path):
    if path not in _fonts:
        _fonts[path] = TTFont(path)
    return _fonts[path]


def _cmap(font):
    return font.getBestCmap()


def text_width(text, font_path=ARIAL_BOLD):
    """Width in font-size units — the same number the page's canvas measures."""
    font = _font(font_path)
    upm = font['head'].unitsPerEm
    hmtx, cmap = font['hmtx'], _cmap(font)
    total = 0
    for ch in text:
        g = cmap.get(ord(ch)) or cmap.get(ord(' '))
        if g is None:
            continue
        total += hmtx[g][0]
    return total / upm


def _glyph_contours(font, name, seen=()):
    """Glyph outline as lists of (x, y) in em units, quadratics flattened."""
    glyf = font['glyf']
    pen = RecordingPen()
    glyf[name].draw(pen, glyf)
    upm = font['head'].unitsPerEm
    contours, cur, start = [], [], (0, 0)
    for op, args in pen.value:
        if op == 'moveTo':
            if len(cur) > 2:
                contours.append(cur)
            start = args[0]
            cur = [start]
        elif op == 'lineTo':
            cur.append(args[0])
        elif op == 'qCurveTo':
            pts = list(args)
            on = pts[-1]
            if on is None:                      # all-off-curve contour
                on = ((pts[0][0] + pts[-2][0]) / 2, (pts[0][1] + pts[-2][1]) / 2)
                pts = pts[:-1] + [on]
            p0 = cur[-1]
            ctrl = pts[:-1]
            # TrueType runs of off-curve points imply on-curve midpoints.
            for i, c in enumerate(ctrl):
                nxt = ctrl[i + 1] if i + 1 < len(ctrl) else pts[-1]
                end = nxt if i + 1 == len(ctrl) else ((c[0] + nxt[0]) / 2, (c[1] + nxt[1]) / 2)
                for k in range(1, 9):
                    t = k / 8
                    u = 1 - t
                    cur.append((u * u * p0[0] + 2 * u * t * c[0] + t * t * end[0],
                                u * u * p0[1] + 2 * u * t * c[1] + t * t * end[1]))
                p0 = end
        elif op == 'curveTo':                   # cubic, in case of a CFF-ish glyph
            p0 = cur[-1]
            c1, c2, end = args[-3], args[-2], args[-1]
            for k in range(1, 13):
                t = k / 12
                u = 1 - t
                cur.append((u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * end[0],
                            u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * end[1]))
        elif op == 'closePath':
            if len(cur) > 2:
                contours.append(cur)
            cur = []
    if len(cur) > 2:
        contours.append(cur)
    return [[(x / upm, y / upm) for x, y in c] for c in contours]


def text_shape(text, font_path, size, x, baseline_y):
    """The glyphs of `text` as a shapely geometry, y-up, baseline at baseline_y."""
    font = _font(font_path)
    hmtx, cmap, upm = font['hmtx'], _cmap(font), font['head'].unitsPerEm
    pieces, pen_x = [], x
    for ch in text:
        g = cmap.get(ord(ch))
        if g is None:
            pen_x += size * (hmtx[cmap[ord(' ')]][0] / upm if ord(' ') in cmap else 0.3)
            continue
        for contour in _glyph_contours(font, g):
            pts = [(pen_x + px * size, baseline_y + py * size) for px, py in contour]
            poly = Polygon(pts)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if not poly.is_empty:
                pieces.append(poly)
        pen_x += size * (hmtx[g][0] / upm)
    if not pieces:
        return None
    # Counters (the hole in an O) come back as separate rings; symmetric
    # difference puts the holes back where they belong.
    out = pieces[0]
    for p in pieces[1:]:
        out = out.symmetric_difference(p) if out.intersects(p) else out.union(p)
    return out


# ─── SVG paths ────────────────────────────────────────────────────────────
_TOKENS = re.compile(r'([MmLlCcZz])|(-?\d*\.?\d+(?:e-?\d+)?)')


def path_rings(d):
    """Rings of (x, y) from an SVG path of M/L/C/Z — absolute or relative."""
    nums, cmds = [], []
    for m in _TOKENS.finditer(d):
        if m.group(1):
            cmds.append((m.group(1), len(nums)))
        else:
            nums.append(float(m.group(2)))
    rings, cur, pos, start = [], [], (0.0, 0.0), (0.0, 0.0)
    for i, (cmd, at) in enumerate(cmds):
        end = cmds[i + 1][1] if i + 1 < len(cmds) else len(nums)
        args = nums[at:end]
        rel = cmd.islower()
        c = cmd.upper()
        if c == 'Z':
            if len(cur) > 2:
                rings.append(cur)
            cur, pos = [], start
            continue
        step = {'M': 2, 'L': 2, 'C': 6}[c]
        for k in range(0, len(args) - step + 1, step):
            a = args[k:k + step]
            if c == 'M':
                p = (pos[0] + a[0], pos[1] + a[1]) if rel else (a[0], a[1])
                if len(cur) > 2:
                    rings.append(cur)
                cur, start, pos = [p], p, p
                c = 'L'                      # further pairs after an M are line-tos
            elif c == 'L':
                p = (pos[0] + a[0], pos[1] + a[1]) if rel else (a[0], a[1])
                cur.append(p)
                pos = p
            else:                            # cubic
                if rel:
                    c1 = (pos[0] + a[0], pos[1] + a[1]); c2 = (pos[0] + a[2], pos[1] + a[3]); p = (pos[0] + a[4], pos[1] + a[5])
                else:
                    c1, c2, p = (a[0], a[1]), (a[2], a[3]), (a[4], a[5])
                p0 = pos
                for j in range(1, 13):
                    t = j / 12
                    u = 1 - t
                    cur.append((u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * p[0],
                                u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * p[1]))
                pos = p
    if len(cur) > 2:
        rings.append(cur)
    return rings


def path_shape(d, flip_y=True):
    """An SVG path as a shapely geometry, even-odd filled, y flipped to y-up."""
    out = None
    for ring in path_rings(d):
        pts = [(x, -y) for x, y in ring] if flip_y else ring
        poly = Polygon(pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        out = poly if out is None else (out.symmetric_difference(poly) if out.intersects(poly) else out.union(poly))
    return out


def qr_shape(rows, x, y, w, flip_y=True):
    """The QR modules as squares, laid out exactly as the page draws them."""
    n = len(rows)
    mod = w / n
    squares = []
    for r, row in enumerate(rows):
        run = None
        for c, v in enumerate(list(row) + ['0']):
            if v == '1':
                run = c if run is None else run
                continue
            if run is not None:
                x0, x1 = x + run * mod, x + c * mod
                y0, y1 = y + r * mod, y + (r + 1) * mod
                if flip_y:
                    y0, y1 = -y1, -y0
                squares.append(Polygon([(x0, y0), (x1, y0), (x1, y1), (x0, y1)]))
                run = None
    if not squares:
        return None
    # Modules that only touch at an edge or a corner are nudged into one solid:
    # left touching, they triangulate into something no slicer can read.
    return unary_union(squares).buffer(0.006, join_style=2)


# ─── name layout (the page's rules, to the millimetre) ────────────────────
def key_name_fit(text):
    """Biggest one- or two-line layout that fits the blade (keyNameFit)."""
    w = (KEY_NAME['x1'] - KEY_NAME['x0']) * KEY_NAME['fill']
    h = KEY_NAME['y1'] - KEY_NAME['y0']
    def width(t):
        return max(text_width(t) / ARIAL_CAP, 0.01)
    if not text:
        return {'lines': [''], 'cap': h}
    best = {'lines': [text], 'cap': min(h, w / width(text))}
    for i, ch in enumerate(text):
        if ch != ' ':
            continue
        a, b = text[:i], text[i + 1:]
        cap = min(h / (2 + KEY_NAME['gapRatio']), w / max(width(a), width(b)))
        if cap > best['cap']:
            best = {'lines': [a, b], 'cap': cap}
    return best


def name_layout(text, room, cap1, one_min, cap_two, font_path, cap_ratio):
    """One line, a stretched line, or two lines (nameLayout)."""
    def cap_for(w, r):
        return ((r - 2 * NAME_PAD) / w) * cap_ratio
    if not text:
        return {'lines': [''], 'cap': cap1}
    whole = text_width(text, font_path)
    if cap_for(whole, room) >= cap1:
        return {'lines': [text], 'cap': cap1}
    cap = min(cap1, cap_for(whole, room))
    one = {'lines': [text], 'cap': cap}
    spaces = [i for i, ch in enumerate(text) if ch == ' ']
    if cap >= one_min or not spaces:
        return one
    best, best_w = None, float('inf')
    for i in spaces:
        a, b = text[:i], text[i + 1:]
        w = max(text_width(a, font_path), text_width(b, font_path))
        if w < best_w:
            best_w, best = w, [a, b]
    cap2 = min(cap_two, cap_for(best_w, room))
    return {'lines': best, 'cap': cap2} if cap2 > cap else one
