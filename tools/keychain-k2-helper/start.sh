#!/bin/bash
# Start the helper so it keeps running after this Terminal window closes.
#
# Why not launchd: macOS gates connections to the local network per process,
# and a LaunchAgent is refused — it gets "No route to host" from the printer
# while the very same command works from Terminal. Until the helper is ticked
# in System Settings > Privacy & Security > Local Network (or installed as a
# root LaunchDaemon), it has to be started from an approved session. That
# means once per reboot:
#
#     ~/3dprints/keychain-agent/start.sh
#
# Running it twice is harmless — the second one exits rather than letting two
# helpers fight over the same jobs.
cd "$(dirname "$0")" || exit 1

if pgrep -f "agent.py run" > /dev/null; then
  echo "The keychain helper is already running (pid $(pgrep -f 'agent.py run' | head -1))."
  exit 0
fi

.venv/bin/python - "$PWD" <<'PY'
import os, sys
here = sys.argv[1]
if os.fork():                 # parent returns to the shell
    raise SystemExit
os.setsid()                   # own session, so closing Terminal cannot end it
if os.fork():
    os._exit(0)
log = open(os.path.join(here, 'service.log'), 'a')
os.dup2(log.fileno(), 1); os.dup2(log.fileno(), 2)
os.close(0)
os.execv(os.path.join(here, '.venv/bin/python'), [
    os.path.join(here, '.venv/bin/python'), os.path.join(here, 'agent.py'), 'run'])
PY

sleep 3
if pgrep -f "agent.py run" > /dev/null; then
  echo "Keychain helper started. Watch it with:  tail -f $PWD/agent.log"
else
  echo "It did not start — see $PWD/service.log"
  exit 1
fi
