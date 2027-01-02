"""Turn a keychain job into something the K2 can print.

A job arrives as the design the operator approved on the page — name, QR
modules, colours, style — and leaves as a sliced .gcode plus the STLs, zipped
up for the page's "Save file" button.

The thin tags are built as a stack of flat bands:

    3.0 – 3.6   the raised lettering and QR, in the "top" colour
    1.8 – 3.0   the lid, printed over the sticker
    1.0 – 1.8   the pocket layer: a 25 mm disc of air for the tap sticker
    0.0 – 1.0   the floor

which gives the print exactly two stops: one with the pocket open, to drop the
sticker in, and one where the colour changes for the lettering. Those are the
two the page promises the operator.

The 2027 tag is a different animal — four colour bands, an AirTag pocket and a
woven face — and its model lives beside the K1 Max. This helper says so rather
than inventing a shape that is not the one on the page.
"""
import io
import math
import os
import re
import shutil
import subprocess
import tempfile
import zipfile

import numpy as np
import trimesh
from shapely.geometry import Point
from shapely.ops import unary_union

import keychain_paths as P
import keychain_shapes as S

HERE = os.path.dirname(os.path.abspath(__file__))
ORCA = '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer'
VENDOR = '/Applications/OrcaSlicer.app/Contents/Resources/profiles/Creality'
# Creality's own K2 profiles, used as they ship. Only the print settings are
# ours (profiles/k2_process.json), and they inherit the shipped ones.
MACHINE = f'{VENDOR}/machine/Creality K2 Plus 0.4 nozzle.json'
FILAMENT = f'{VENDOR}/filament/Creality Generic PLA @K2-all.json'
PROCESS = os.path.join(HERE, 'profiles', 'k2_process.json')

# The shipped profile describes the K2 Plus, whose bed is 350 mm against this
# machine's 250. Rather than re-tune a whole profile around that one number,
# the model is placed on the bed here and the slicer is told not to arrange —
# so the difference never reaches the gcode.
BED_CENTRE = (125.0, 125.0)

# The bands, in millimetres. `ink` sits on top of `body`; the pocket is a disc
# of air inside the body, open at `pocket_top` for as long as it takes to drop
# a sticker in.
BODY = 3.0
INK = 0.6
POCKET_FLOOR = 1.0
POCKET_TOP = 1.8
POCKET_DIA = 25.4          # a 25 mm sticker, with room to land

LAYER_H = 0.2


def ready():
    """True, or (False, why) — whether this helper can build and slice."""
    for path in (S.ARIAL_BOLD, S.HERCULANUM):
        if not os.path.exists(path):
            return (False, f'missing font {path}')
    for path in (ORCA, MACHINE, FILAMENT, PROCESS):
        if not os.path.exists(path):
            return (False, f'missing {os.path.basename(path)}')
    return True


def safe_name(job):
    base = re.sub(r'[^A-Za-z0-9]+', '_', f"{job.get('name', 'keychain')}").strip('_')[:40]
    return f"{base or 'keychain'}_{job.get('style', '2027')}_{job['id']}"


# ─── the shapes ───────────────────────────────────────────────────────────
def _centre_lines(lines, cap, font, cap_ratio, xc, line_ys_down):
    """Glyph outlines for each line, centred on xc, y-down positions flipped."""
    size = cap / cap_ratio
    out = []
    for line, y_down in zip(lines, line_ys_down):
        if not line:
            continue
        w = S.text_width(line, font) * size
        shape = S.text_shape(line, font, size, xc - w / 2, -(y_down + cap / 2))
        if shape is not None:
            out.append(shape)
    return out


def key_faces(job):
    body = S.path_shape(P.KEY_OUTLINE)
    lay = S.key_name_fit(job['name'])
    cap = lay['cap']
    yc = (S.KEY_NAME['y0'] + S.KEY_NAME['y1']) / 2
    xc = (S.KEY_NAME['x0'] + S.KEY_NAME['x1']) / 2
    gap = cap * S.KEY_NAME['gapRatio']
    ys = [yc] if len(lay['lines']) == 1 else [yc - (cap + gap) / 2, yc + (cap + gap) / 2]
    ink = _centre_lines(lay['lines'], cap, S.ARIAL_BOLD, S.ARIAL_CAP, xc, ys)
    art = S.path_shape(P.KEY_ART)          # the bezel ring around the head
    if art is not None:
        ink.append(art)
    q = S.KEY_QR
    qr = S.qr_shape(job['qr_rows'], q['x'], q['y'], q['w'])
    if qr is not None:
        ink.append(qr)
    pocket = (q['x'] + q['w'] / 2, -(q['y'] + q['w'] / 2))
    return body, unary_union(ink), pocket, lay


def ticket_faces(job):
    body = S.path_shape(P.TICKET_OUTLINE)
    t = S.TICKET_NAME
    room = t['x1'] - t['x0'] + 2 * S.NAME_PAD
    lay = S.name_layout(job['name'], room, t['cap1'], t['oneMin'], t['cap2'], S.HERCULANUM, t['capRatio'])
    cap = lay['cap']
    xc = (t['x0'] + t['x1']) / 2
    ys = [t['yc']] if len(lay['lines']) == 1 else [t['yc'] - (cap + t['gap']) / 2, t['yc'] + (cap + t['gap']) / 2]
    ink = _centre_lines(lay['lines'], cap, S.HERCULANUM, t['capRatio'], xc, ys)
    # The page strokes the ticket lettering; the plastic gets the same weight.
    ink = [g.buffer(0.15) for g in ink]
    art = S.path_shape(P.TICKET_ART)
    if art is not None:
        ink.append(art)
    q = S.TICKET_QR
    qr = S.qr_shape(job['qr_rows'], q['x'], q['y'], q['w'])
    if qr is not None:
        ink.append(qr)
    pocket = (q['x'] + q['w'] / 2, -(q['y'] + q['w'] / 2))
    return body, unary_union(ink), pocket, lay


FACES = {'sold-key': key_faces, 'africa-ticket': ticket_faces}


# ─── the solid ────────────────────────────────────────────────────────────
def _solid(poly, height):
    """Extrude one polygon, nudging it if it will not triangulate.

    A ring whose hole grazes its outside — a QR finder square, the counter of
    an O — comes out as a surface rather than a solid, and a slicer quietly
    prints the wrong thing. Round it by a few microns and try again; give up
    rather than hand back something that is not a volume.
    """
    for clean in (lambda p: p,
                  lambda p: p.buffer(0.004).buffer(-0.004),
                  lambda p: p.simplify(0.002).buffer(0)):
        try:
            p = clean(poly)
            if p.is_empty or p.geom_type != 'Polygon':
                continue
            m = trimesh.creation.extrude_polygon(p, height)
            if m.is_volume:
                return m
        except Exception:  # noqa: BLE001
            continue
    return None


def _extrude(shape, z0, z1):
    if shape is None or shape.is_empty:
        return None
    polys = list(shape.geoms) if shape.geom_type == 'MultiPolygon' else [shape]
    parts = []
    for p in polys:
        if p.area < 0.01:
            continue
        m = _solid(p, z1 - z0)
        if m is None:
            continue
        m.apply_translation([0, 0, z0])
        parts.append(m)
    if not parts:
        return None
    return trimesh.util.concatenate(parts)


def build(job, log=print):
    style = job.get('style') or '2027'
    if style not in FACES:
        raise RuntimeError(
            'The K2 helper builds the key and ticket designs. The 2027 tag is '
            'built from the model beside the K1 Max — send that one to the K1 Max.')
    body2d, ink2d, pocket_xy, lay = FACES[style](job)
    if ink2d is None or ink2d.is_empty:
        raise RuntimeError('Nothing to raise on the face — check the name and QR code.')
    # Nothing may hang over the edge of the tag.
    ink2d = ink2d.intersection(body2d.buffer(-0.4))
    if ink2d.is_empty:
        raise RuntimeError('The lettering does not fit on this tag.')

    pocket = Point(*pocket_xy).buffer(POCKET_DIA / 2, 64)
    bands = [
        _extrude(body2d, 0, POCKET_FLOOR),
        _extrude(body2d.difference(pocket), POCKET_FLOOR, POCKET_TOP),
        _extrude(body2d, POCKET_TOP, BODY),
    ]
    solid = trimesh.boolean.union([b for b in bands if b is not None])
    ink = _extrude(ink2d, BODY - 0.01, BODY + INK)
    whole = trimesh.boolean.union([solid, ink])
    if not whole.is_watertight:
        whole.fill_holes()
    log(f"  built {style}: {lay['lines']} at {lay['cap']:.1f} mm, "
        f"{whole.bounds[1][0] - whole.bounds[0][0]:.1f} x {whole.bounds[1][1] - whole.bounds[0][1]:.1f} mm")

    work = tempfile.mkdtemp(prefix='keychain-')
    name = safe_name(job)
    stl = os.path.join(work, f'{name}.stl')
    centre = whole.bounds.mean(axis=0)
    whole.apply_translation([BED_CENTRE[0] - centre[0], BED_CENTRE[1] - centre[1], -whole.bounds[0][2]])
    whole.export(stl)
    body_stl = os.path.join(work, f'{name}_body.stl')
    ink_stl = os.path.join(work, f'{name}_lettering.stl')
    solid.export(body_stl)
    ink.export(ink_stl)
    return {
        'job': job, 'style': style, 'work': work, 'name': name,
        'stl': stl, 'body_stl': body_stl, 'ink_stl': ink_stl,
        'layout': lay,
        # Where the print has to stop, and what the operator does there.
        'stops': [
            (POCKET_TOP, 'DROP THE 25MM STICKER IN, STICKY SIDE DOWN'),
            (BODY, f"LOAD {str(job['colors']['top']).upper()} FILAMENT"),
        ],
    }


# ─── slicing ──────────────────────────────────────────────────────────────
def slice_for_k2(built, log=print):
    out_dir = os.path.join(built['work'], 'out')
    os.makedirs(out_dir, exist_ok=True)
    cmd = [
        ORCA, '--load-settings', f'{MACHINE};{PROCESS}',
        '--load-filaments', FILAMENT,
        '--arrange', '0', '--orient', '0',
        '--slice', '0', '--outputdir', out_dir, built['stl'],
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    gcodes = [f for f in os.listdir(out_dir) if f.endswith('.gcode')]
    if not gcodes:
        tail = (r.stderr or r.stdout or '').strip().splitlines()[-6:]
        raise RuntimeError('The slicer produced nothing: ' + ' / '.join(tail))
    raw = os.path.join(out_dir, gcodes[0])
    final = os.path.join(out_dir, built['name'] + '.gcode')
    minutes = add_stops(raw, final, built['stops'], log=log)
    log(f"  sliced: {os.path.basename(final)}{f', about {minutes} min' if minutes else ''}")
    return {'gcode_path': final, 'minutes': minutes}


_Z = re.compile(r'^;Z:([0-9.]+)', re.M)


def add_stops(src, dst, stops, log=print):
    """Insert a PAUSE at each stop height, at the layer change that reaches it.

    The printer's own PAUSE macro parks the head and keeps the heaters going;
    the operator presses resume on the screen. Klipper has no standard
    "change filament" stop, so the message on the screen is the instruction.
    """
    left = sorted(stops)
    out, minutes = [], None
    with open(src) as fh:
        for line in fh:
            m = _Z.match(line)
            if m and left:
                z = float(m.group(1))
                # ;Z: is the height this layer prints AT, so the stop belongs
                # one layer past the feature: the pocket is only closed, and
                # the lettering only begun, on the layer after it.
                while left and z >= left[0][0] + LAYER_H - 1e-6:
                    _, msg = left.pop(0)
                    out += [f'; keychain stop at {z:.2f} mm\n', f'M117 {msg}\n', 'PAUSE\n']
            if minutes is None and line.startswith('; estimated printing time'):
                minutes = _minutes(line)
            out.append(line)
    if left:
        log(f'  warning: {len(left)} stop(s) above the top of the print were not inserted')
    with open(dst, 'w') as fh:
        fh.writelines(out)
    return minutes


def _minutes(line):
    total = 0
    for value, unit in re.findall(r'(\d+)([dhms])', line.split('=')[-1]):
        total += int(value) * {'d': 1440, 'h': 60, 'm': 1, 's': 0}[unit]
    return total or None


# ─── what the page downloads ──────────────────────────────────────────────
def bundle(built, sliced):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(sliced['gcode_path'], os.path.basename(sliced['gcode_path']))
        z.write(built['stl'], built['name'] + '.stl')
        z.write(built['body_stl'], os.path.basename(built['body_stl']))
        z.write(built['ink_stl'], os.path.basename(built['ink_stl']))
        z.writestr('README.txt', _readme(built, sliced))
    return buf.getvalue()


def _readme(built, sliced):
    job = built['job']
    lines = [
        f"{job['name']} — {built['style']} keychain, for the Creality K2",
        '',
        f"QR code opens: {job['qr_text']}",
        f"Tag colour: {job['colors']['face']}   Lettering and QR: {job['colors']['top']}",
        f"About {sliced['minutes']} minutes of printing." if sliced.get('minutes') else '',
        '',
        'The print stops twice:',
    ]
    for z, msg in built['stops']:
        lines.append(f'  at {z:.1f} mm — {msg.lower()}, then press resume')
    lines += ['', 'The .gcode is ready for the K2. The STLs are the same shape if you',
              'want to slice it yourself.']
    return '\n'.join(l for l in lines if l is not None) + '\n'


def cleanup(built):
    shutil.rmtree(built.get('work', ''), ignore_errors=True)
