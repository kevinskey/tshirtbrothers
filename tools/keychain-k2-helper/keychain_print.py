"""Hand a sliced file to the K2.

The K2 runs Klipper with Moonraker on the LAN, so this is two calls: upload the
file into the printer's gcode folder, and start it. Nothing here decides
whether a print *should* start — the site does that, and only after someone has
ticked "the bed is clear".
"""
import json
import os
import urllib.request
import uuid

MOONRAKER = os.environ.get('KEYCHAIN_MOONRAKER', 'http://192.168.1.134:7125')


def _multipart(path, start):
    """An upload body Moonraker accepts, built by hand to keep this stdlib-only."""
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    with open(path, 'rb') as fh:
        blob = fh.read()
    parts = []
    for key, value in (('root', 'gcodes'), ('print', 'true' if start else 'false')):
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode())
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
        f'Content-Type: application/octet-stream\r\n\r\n'.encode())
    parts.append(blob)
    parts.append(f'\r\n--{boundary}--\r\n'.encode())
    return b''.join(parts), f'multipart/form-data; boundary={boundary}'


def send(gcode_path, log=print, start=True):
    """Upload and (by default) start it. Returns the name on the printer."""
    body, content_type = _multipart(gcode_path, start)
    req = urllib.request.Request(
        f'{MOONRAKER}/server/files/upload', data=body,
        headers={'Content-Type': content_type}, method='POST')
    with urllib.request.urlopen(req, timeout=120) as r:
        result = json.loads(r.read().decode())
    name = (result.get('item') or {}).get('path') or os.path.basename(gcode_path)
    log(f'  sent {name} to the printer ({len(body) // 1024} kB)'
        + ('' if start else ' — not started'))
    return name
