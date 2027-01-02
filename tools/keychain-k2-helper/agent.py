#!/usr/bin/env python3
"""Keychain helper for the Creality K2 on the jtown network.

The admin page (https://tshirtbrothers.com/admin/keychain-printer) cannot reach
the printer: the printer is on a home network and the site is on a droplet. So
this helper sits beside the printer and does the reaching itself — it only ever
makes outbound HTTPS calls to the site, and talks to the printer over the LAN.

    agent.py pair     make this helper's key and print its pairing code
    agent.py run      check in, take jobs, print them (what the service runs)
    agent.py status   one check-in's worth of state, for a human

The key in `key` is what tells the server WHICH printer a check-in describes,
so it must not be copied to the machine beside another printer. Pair each
helper separately; the server refuses a code already linked elsewhere.
"""
import fcntl
import hashlib
import json
import os
import secrets
import ssl
import sys
import time
import traceback
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
KEY_FILE = os.path.join(HERE, 'key')
LOG_FILE = os.path.join(HERE, 'agent.log')
LOCK_FILE = os.path.join(HERE, '.running')

SERVER = os.environ.get('KEYCHAIN_SERVER', 'https://tshirtbrothers.com')
MOONRAKER = os.environ.get('KEYCHAIN_MOONRAKER', 'http://192.168.1.134:7125')
POLL_SEC = 5
HTTP_TIMEOUT = 30

_ssl = ssl.create_default_context()


def log(msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, 'a') as fh:
            fh.write(line + '\n')
    except OSError:
        pass


# ─── the key ──────────────────────────────────────────────────────────────
def load_key(make=False):
    if os.path.exists(KEY_FILE):
        with open(KEY_FILE) as fh:
            key = fh.read().strip()
        if key:
            return key
    if not make:
        sys.exit('No key yet. Run:  agent.py pair')
    key = secrets.token_hex(32)
    with open(KEY_FILE, 'w') as fh:
        fh.write(key + '\n')
    os.chmod(KEY_FILE, 0o600)
    return key


def pairing_code(key):
    return hashlib.sha256(key.encode()).hexdigest()


# ─── talking to the site ──────────────────────────────────────────────────
def site(path, body=None, raw=None, query='', method=None):
    url = f'{SERVER}{path}{query}'
    # Cloudflare sits in front of the site and turns away the stock urllib
    # agent string with a 403, so say who we actually are.
    headers = {'Authorization': f'Bearer {load_key()}',
               'User-Agent': 'TSB-keychain-helper/1.0 (Creality K2, jtown)'}
    if raw is not None:
        data, headers['Content-Type'] = raw, 'application/zip'
    elif body is not None:
        data, headers['Content-Type'] = json.dumps(body).encode(), 'application/json'
    else:
        data = None
    req = urllib.request.Request(url, data=data, headers=headers, method=method or ('POST' if data is not None else 'GET'))
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT, context=_ssl) as r:
        text = r.read().decode()
    return json.loads(text) if text else {}


# ─── talking to the printer ───────────────────────────────────────────────
def moon(path, body=None, timeout=15):
    url = f'{MOONRAKER}{path}'
    data = json.dumps(body).encode() if body is not None else None
    headers = {'Content-Type': 'application/json'} if data else {}
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


# States Klipper reports while the machine is committed to a job. 'paused'
# counts as busy: the bed is not clear, it is mid-print waiting on a colour.
BUSY_STATES = {'printing', 'paused'}


def printer_state():
    """What the page's status strip is built from. Never raises."""
    try:
        q = moon('/printer/objects/query?print_stats&virtual_sdcard&idle_timeout')
        st = q['result']['status']
        stats = st.get('print_stats', {})
        sd = st.get('virtual_sdcard', {})
        state = str(stats.get('state') or '')
        busy = state in BUSY_STATES
        progress = sd.get('progress')
        return {
            'reachable': True,
            'busy': busy,
            'state': None,
            # Only while something is actually running: the printer keeps the
            # last job's 100% sitting there, and the page would read that as a
            # print still going.
            'progress': round(progress * 100) if busy and isinstance(progress, (int, float)) else None,
            'file': stats.get('filename') if busy else None,
            '_klipper': state,
        }
    except Exception as err:  # noqa: BLE001
        return {'reachable': False, 'busy': False, 'state': None, 'progress': None, 'file': None,
                '_klipper': None, '_why': f'{type(err).__name__}: {err}'}


# ─── jobs ─────────────────────────────────────────────────────────────────
def can_build():
    """Whether this helper can turn a job into a printable file.

    Kept honest on purpose: a helper that says it can build and then fails
    leaves the operator watching a queue that never moves. If the toolchain is
    not there, we take no jobs and say so in the log.
    """
    try:
        import keychain_build  # noqa: F401
        return keychain_build.ready()
    except Exception as err:  # noqa: BLE001
        return (False, str(err))


def report(job_id, status, detail=None, progress=None):
    body = {'status': status}
    if detail is not None:
        body['detail'] = detail[:500]
    if progress is not None:
        body['progress'] = progress
    try:
        site(f'/api/keychain-helper/jobs/{job_id}', body)
    except Exception as err:  # noqa: BLE001
        log(f'  could not report {status}: {err}')


def handle(job):
    import keychain_build
    import keychain_print

    jid = job['id']
    mode = job.get('mode')
    built = None
    log(f"job {jid}: {job.get('name')!r} ({job.get('style')}, {mode})")
    try:
        report(jid, 'building', 'Building the model on the K2 helper…')
        built = keychain_build.build(job, log=log)
        report(jid, 'building', 'Slicing for the K2…')
        sliced = keychain_build.slice_for_k2(built, log=log)

        zip_bytes = keychain_build.bundle(built, sliced)
        name = keychain_build.safe_name(job) + '.zip'
        site(f'/api/keychain-helper/jobs/{jid}/file', raw=zip_bytes, query=f'?name={name}')

        if mode == 'file':
            report(jid, 'done', 'File ready to download.')
            log(f'  job {jid}: file built ({len(zip_bytes)} bytes)')
            return

        keychain_print.send(sliced['gcode_path'], log=log)
        report(jid, 'printing', 'Sent to the K2. It starts in a moment.', progress=0)
        log(f'  job {jid}: printing')
        watch(jid, os.path.basename(sliced['gcode_path']))
    except Exception as err:  # noqa: BLE001
        log(f'  job {jid} failed: {err}\n{traceback.format_exc()}')
        report(jid, 'failed', str(err))
    finally:
        # The zip is on the site and the gcode is on the printer by now; the
        # scratch copies would otherwise pile up a few MB per keychain.
        if built:
            keychain_build.cleanup(built)


def watch(jid, filename):
    """Follow the print to the end, so the page's progress is real."""
    last = -1
    started = time.time()
    while True:
        time.sleep(POLL_SEC)
        p = printer_state()
        if not p['reachable']:
            continue
        k = p['_klipper']
        if k == 'complete':
            report(jid, 'done', 'Printed. Take it off the bed.', progress=100)
            return
        if k in ('error', 'cancelled'):
            report(jid, 'failed', f'The print {k} at the printer.')
            return
        if k == 'paused':
            report(jid, 'printing', 'Paused at the printer — load the next colour and press resume.', progress=p['progress'])
        elif p['progress'] is not None and p['progress'] != last:
            last = p['progress']
            report(jid, 'printing', None, progress=last)
        # A print that never starts should not hold the queue for ever.
        if k not in BUSY_STATES and time.time() - started > 180:
            report(jid, 'failed', 'The printer never started this one. Check it at the machine.')
            return


# ─── the loop ─────────────────────────────────────────────────────────────
_lock_handle = None


def take_the_lock():
    """Hold a lock for as long as this helper runs, and say so if it cannot.

    Two helpers sharing one key would both claim jobs and both report on them.
    A lock on a file beats looking for sibling processes by name: the check
    cannot race against a process that is still in the middle of starting up.
    """
    global _lock_handle
    _lock_handle = open(LOCK_FILE, 'w')
    try:
        fcntl.flock(_lock_handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    _lock_handle.write(f'{os.getpid()}\n')
    _lock_handle.flush()
    return True


def run():
    key_ok = os.path.exists(KEY_FILE)
    if not key_ok:
        sys.exit('No key yet. Run:  agent.py pair')
    if not take_the_lock():
        sys.exit(f'A keychain helper is already running (see {LOCK_FILE}). Nothing to do.')
    build_ok = can_build()
    if build_ok is not True:
        log(f'build toolchain not ready — taking no jobs: {build_ok[1] if isinstance(build_ok, tuple) else build_ok}')
    log(f'helper starting · site {SERVER} · printer {MOONRAKER}')
    warned = None
    while True:
        try:
            p = printer_state()
            accepts = []
            if can_build() is True:
                accepts = ['file'] + (['print'] if p['reachable'] and not p['busy'] else [])
            body = {'printer': {k: v for k, v in p.items() if not k.startswith('_')}, 'accepts': accepts}
            r = site('/api/keychain-helper/checkin', body)
            if r.get('printer') and r['printer'] != 'k2':
                # The key resolved to another printer: this helper would slice
                # K2 jobs for the wrong machine. Stop rather than print.
                sys.exit(f"This helper's key is linked to {r['printer']}, not the K2. Delete `key`, run pair again and link it to the K2.")
            if warned != p['reachable']:
                warned = p['reachable']
                log('printer reachable' if p['reachable']
                    else f"cannot reach the printer at {MOONRAKER} — {p.get('_why', '')}")
            job = r.get('job')
            if job:
                handle(job)
        except urllib.error.HTTPError as err:
            if err.code == 401:
                log('the site says this helper is not linked — paste its pairing code on the admin page')
                time.sleep(30)
            else:
                log(f'check-in failed: {err}')
        except Exception as err:  # noqa: BLE001
            log(f'check-in failed: {err}')
        time.sleep(POLL_SEC)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'run'
    if cmd == 'pair':
        key = load_key(make=True)
        print('\nPairing code for this helper:\n')
        print('  ' + pairing_code(key))
        print('\nOn https://tshirtbrothers.com/admin/keychain-printer, pick the')
        print('Creality K2, open the status chip, and paste that code.\n')
    elif cmd == 'status':
        p = printer_state()
        print(json.dumps(p, indent=1))
        print('build:', can_build())
        if os.path.exists(KEY_FILE):
            print('pairing code:', pairing_code(load_key()))
    elif cmd == 'run':
        run()
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main()
