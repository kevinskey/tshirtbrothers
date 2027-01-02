# Keychain helper — Creality K2 (jtown)

This is the half of `/admin/keychain-printer` that lives beside the printer.
The site runs on a droplet and cannot see the K2; this helper polls the site
over HTTPS, takes a job, builds and slices the model here, and hands the file
to the printer over the LAN.

    printer   Creality K2 "K2-A039" · 192.168.1.134 · Moonraker on :7125
    site      https://tshirtbrothers.com  (printer slug `k2`)
    paired    yes — the key in ./key is linked to the k2 row

## Day to day

Nothing, while it is running. Check it with:

    ./agent.py status          # printer state, and whether it can build
    tail -f agent.log          # what it has been doing

## After a reboot — start it again

    ~/3dprints/keychain-agent/start.sh

**It does not start by itself, and this is the one rough edge.** macOS decides
per process whether it may reach the local network, and a launchd agent is
refused: it gets "No route to host" from a printer that the same command
reaches fine from Terminal. So the helper has to be started from a Terminal
window, once per reboot. The page shows the K2 as "Helper offline" until it is.

Two ways to make that automatic, both needing a human at the keyboard once:

* tick the helper under **System Settings → Privacy & Security → Local
  Network**, then `launchctl load` the plist template in this folder
  (`com.tshirtbrothers.keychain-k2.plist.template` → `~/Library/LaunchAgents/`);
* or install that plist as a root LaunchDaemon in `/Library/LaunchDaemons`
  (`sudo`), which is not subject to the same gate.

Until then, leave the plist where it is — a launchd copy running alongside
would report the printer as unreachable and make the page look broken.

## What it prints

| design | built here | notes |
|---|---|---|
| Key design (`sold-key`) | yes | 129 × 46 mm, ~26 min |
| African ticket (`africa-ticket`) | yes | 112 × 40 mm, ~35 min |
| 2027 tag (`2027`) | no | four colour bands and an AirTag pocket; its model lives beside the K1 Max. Jobs for it fail here with that message — send them to the K1 Max. |

Both thin tags print as four bands and stop twice:

    3.0 – 3.6 mm   lettering and QR, in the "top" colour
    1.8 – 3.0 mm   the lid, bridged over the sticker
    1.0 – 1.8 mm   the pocket — a 25 mm disc of air
    0.0 – 1.0 mm   the floor

so the operator gets a stop with the pocket open ("drop the 25 mm sticker in")
and a stop for the colour change. The printer's own `PAUSE` macro parks the
head; resume is the button on the screen.

## Files

    agent.py            pair / run / status — the loop that talks to the site
    keychain_build.py   job → mesh → sliced gcode → the zip the page downloads
    keychain_shapes.py  outlines, fonts and the page's name-layout rules
    keychain_paths.py   the outlines themselves, exported from the site's
                        keychainKeyShape.ts / keychainTicketShape.ts
    keychain_print.py   upload to Moonraker and start
    profiles/           slicing: Creality's own K2 profile with the infill and
                        top shells this part wants
    key                 this helper's key. One per printer — never copy it to
                        the machine beside another printer.

The shapes and the name layout are ports of what the admin page draws, so the
plastic matches the preview the operator approved. If the page's shapes change,
re-export `keychain_paths.py` from the site's two shape files.

## Slicing

OrcaSlicer's command line, with Creality's shipped **K2 Plus 0.4 nozzle**
machine profile. That machine has a 350 mm bed against this one's 250, so the
model is placed on the bed here and the slicer is told not to arrange
(`--arrange 0`) — the bed difference never reaches the gcode. Everything else
is Creality's tuning, untouched.
