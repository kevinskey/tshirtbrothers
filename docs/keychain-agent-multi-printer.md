# Keychain agent: what changes for two printers

The server and the admin page now drive more than one printer. The agent
(`~/3dprints/keychain-agent/agent.py`) is the remaining half, and it is not in
this repo.

**The two printers are on different networks** — the K1 Max at the shop, the
K2 on jtown. That is fine and needs no VPN or port forwarding: an agent only
makes outbound HTTPS calls to tshirtbrothers.com and polls for work, so the
printers never have to reach each other or be reachable from outside. What it
does mean is that each printer needs its own always-on machine beside it
running its own agent — one Mac cannot drive both from the shop.

**Nothing here is urgent.** The existing agent keeps working untouched: it
authenticates as before, checks in as before, and takes any job that is either
aimed at its printer or aimed at none. Until a second agent is paired, the K2
simply shows as "Not linked" and cannot be selected for a print.

## What the server already does

| | Before | Now |
|---|---|---|
| `keychain_printer_link` | one row, `CHECK (id = 1)` | one row per printer, each with `slug` + `label` |
| Agent key | single `key_hash` | one per printer; **the key is what identifies which printer is calling** |
| `keychain_print_jobs` | no printer column | `printer_slug`, stamped when an agent claims the job |
| "already printing" guard | global | per printer (an untargeted job still blocks both) |

Slugs are `k1max` (the existing printer, already paired) and `k2` (created
unlinked by `keychain_multi_printer.sql`). Slugs are permanent — don't reuse one.

## What the agent needs

### 1. Pair once per printer

The page now tells the operator to run:

```
~/3dprints/keychain-agent/agent.py pair --printer k2
```

`--printer` does not exist yet — that flag is the ask. What it has to do is
keep a **separate key per printer** rather than one key for the Mac, because
the key is the only thing telling the server which printer a check-in
describes. Two agents sharing one key would both report as the same printer
and silently overwrite each other's status.

Since the printers are on separate networks this falls out naturally — each
machine keeps its own key, e.g. `~/.keychain-agent/key-k1max` on the shop Mac
and `~/.keychain-agent/key-k2` on the jtown machine. The server rejects a
pairing code already in use by a different printer, so copying a key across
fails loudly instead of quietly.

The jtown machine does not have to be a Mac. The agent needs Python, whatever
slicer it shells out to, and outbound internet — a Mac mini, a spare laptop or
a Raspberry Pi all work, provided the slicer runs on it.

The pairing code itself is unchanged: the SHA-256 of the key, 64 hex chars.

### 2. Check-in is unchanged, with one new field in the reply

`POST /api/keychain-helper/checkin` takes exactly the same body as today
(`{ printer: {reachable, busy, state, progress, file}, accepts: [...] }`).
The response gains `printer`, the slug the server resolved the key to:

```json
{ "job": { "id": 41, "name": "...", "printer_slug": "k2", "...": "..." },
  "printer": "k2" }
```

Worth asserting on at startup: if an agent configured for the K2 gets
`"printer": "k1max"` back, it is holding the wrong key and is about to slice
for the wrong machine. Fail loudly rather than print.

`job.printer_slug` may be `null` on jobs queued before this change — that
means "whoever takes it", and claiming it stamps the claiming printer.

### 3. Slice for the right machine

This is the actual work and it is entirely agent-side: the K1 Max and K2 need
different profiles, and the zip the agent posts back is labelled in the UI as
"the print-ready file for the *<printer>*". The page no longer hard-codes
"K1 Max" anywhere — whatever `label` the row carries is what the operator sees.

Nothing in the server cares what the profile is. It only moves bytes.

### 4. Everything else is untouched

`POST /api/keychain-helper/jobs/:id` (status) and
`POST /api/keychain-helper/jobs/:id/file` (the zip) are unchanged. They are
already scoped by job id, and a job belongs to one printer.

## Until the agent is updated

- The K1 Max works exactly as it does today, with its current agent.
- The K2 appears in the picker as "Not linked" and refuses prints with
  `No Mac is paired with the Creality K2 yet.`
- The printer picker only renders when more than one printer exists, so
  nothing about the page changes visually until the K2 row is there.
