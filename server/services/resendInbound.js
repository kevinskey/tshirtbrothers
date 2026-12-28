// Inbound email via Resend, as a second source for the admin mailbox.
//
// WHY THIS EXISTS: the Purelymail IMAP sync is the only way mail currently
// reaches mail_messages, and when its app password lapsed the whole thing
// went quiet for 24 days with nothing but "Command failed" in a log. This
// path has no stored credential to expire: Resend pushes to us.
//
// It is ADDITIVE, not a replacement. MX stays on Purelymail — moving it to
// Resend would turn the mailbox into a webhook and cost Doc his iPhone
// inbox. A Purelymail routing rule forwards a COPY to the Resend receiving
// address; both paths write the same mail_messages shape and dedupe on
// message_id, so whichever arrives first wins and the other is a no-op.
// That also means the Quote Agent needs no changes at all.

import crypto from 'crypto';
import pool from '../db.js';

const MAIL_DOMAIN = process.env.MAIL_DOMAIN || 'tshirtbrothers.com';

export function inboundConfigured() {
  return !!process.env.RESEND_INBOUND_WEBHOOK_SECRET;
}

/* ---------------------------------------------------------------------------
 * Signature verification (Svix scheme, which is what Resend signs with).
 *
 * This endpoint is public and writes rows the Quote Agent will later price
 * and quote from, so an unverified POST is an open door to injecting fake
 * customers. Implemented directly rather than pulling in the svix package:
 * the scheme is a documented HMAC and this is ~20 lines, versus a new
 * dependency in a server that already ships.
 * ------------------------------------------------------------------------- */

const TOLERANCE_SECONDS = 5 * 60;

/**
 * @param {Buffer|string} rawBody MUST be the raw bytes. Re-stringified JSON
 *   will not match — key order and whitespace both change the digest.
 */
export function verifySignature(rawBody, headers, secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET) {
  if (!secret) return { ok: false, reason: 'No webhook secret configured' };

  const id = headers['svix-id'] || headers['webhook-id'];
  const timestamp = headers['svix-timestamp'] || headers['webhook-timestamp'];
  const signature = headers['svix-signature'] || headers['webhook-signature'];
  if (!id || !timestamp || !signature) return { ok: false, reason: 'Missing signature headers' };

  // Replay window. Without this a captured POST stays valid forever.
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) {
    return { ok: false, reason: 'Timestamp outside tolerance' };
  }

  // Secrets are given as "whsec_<base64>"; the base64 part is the key.
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected = crypto.createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');

  // The header carries a space-separated list of "v1,<sig>" so a secret can
  // be rotated without dropping deliveries — ANY valid one is enough.
  const provided = String(signature).split(' ')
    .map((p) => p.split(',')[1])
    .filter(Boolean);

  const expBuf = Buffer.from(expected);
  const match = provided.some((p) => {
    const pBuf = Buffer.from(p);
    // timingSafeEqual throws on a length mismatch, which is itself a
    // non-match — guard rather than let it reject the request as a 500.
    return pBuf.length === expBuf.length && crypto.timingSafeEqual(pBuf, expBuf);
  });

  return match ? { ok: true } : { ok: false, reason: 'Signature mismatch' };
}

/* ---------------------------------------------------------------------------
 * Content fetch. The webhook carries METADATA ONLY — no body, by design, so
 * big attachments don't blow up serverless request limits. The body has to
 * be pulled separately or every triage would read an empty email.
 * ------------------------------------------------------------------------- */

export async function fetchReceivedEmail(emailId) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not configured');
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Resend receiving API ${res.status}`);
  return res.json();
}

/* ---------------------------------------------------------------------------
 * Storage — same shape the IMAP sync writes, so everything downstream
 * (admin Mail tab, Quote Agent) treats both sources identically.
 * ------------------------------------------------------------------------- */

const addrOf = (v) => {
  if (!v) return null;
  const s = Array.isArray(v) ? v[0] : v;
  const m = String(s).match(/<([^>]+)>/);
  return (m ? m[1] : String(s)).trim().toLowerCase() || null;
};
const nameOf = (v) => {
  const s = Array.isArray(v) ? v[0] : v;
  const m = String(s || '').match(/^\s*"?([^"<]+?)"?\s*</);
  return m ? m[1].trim() : null;
};
const listOf = (v) => (Array.isArray(v) ? v : v ? [v] : [])
  .map((x) => addrOf(x)).filter(Boolean);

function htmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Which @tshirtbrothers.com address this was really for.
 *
 * On a forwarded copy `to` is the *.resend.app address, which would make
 * every row look like it was addressed to the same place and destroy the
 * admin inbox's alias grouping. Resend puts the ORIGINAL recipient in
 * `received_for`, so that wins when present.
 */
export function pickAlias(payload) {
  const candidates = [
    ...listOf(payload.received_for),
    ...listOf(payload.to),
    ...listOf(payload.cc),
  ];
  return candidates.find((a) => a.endsWith(`@${MAIL_DOMAIN}`)) || candidates[0] || null;
}

/**
 * Insert one received email. Returns {stored:boolean, id?, reason?}.
 * Dedupes on message_id so a message arriving down BOTH paths (IMAP and
 * webhook) is stored once.
 */
export async function storeReceivedEmail(payload) {
  const fromAddr = addrOf(payload.from);
  if (!fromAddr) return { stored: false, reason: 'No sender address' };

  const to = listOf(payload.to);
  const cc = listOf(payload.cc);
  const alias = pickAlias(payload);

  // Our own Resend sends are BCC'd to outbox@ and may loop back through a
  // forwarding rule. Classify them the way the IMAP path does rather than
  // letting our own outbound show up as a new customer enquiry.
  const outgoing = fromAddr.endsWith(`@${MAIL_DOMAIN}`);

  // Postgres rejects NUL in text, and a spam body carrying one once made
  // an insert fail then retry every 2 minutes forever on the IMAP side.
  const clean = (s) => (s == null ? null : String(s).replace(/\u0000/g, ''));
  const text = clean(payload.text || htmlToText(payload.html)) || '';

  const attachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
    .slice(0, 25)
    .map((a) => ({
      filename: a.filename || 'attachment',
      contentType: a.content_type || null,
      // No URL stored: Resend's attachment download links are temporary, so
      // a saved one would be a dead link by the time anyone clicked it. The
      // id is what the Attachments API needs to mint a fresh one.
      resendAttachmentId: a.id || null,
      resendEmailId: payload.id || payload.email_id || null,
    }));

  const messageId = payload.message_id
    || (payload.id ? `resend-${payload.id}@inbound.local` : null);

  const { rows } = await pool.query(
    `INSERT INTO mail_messages
       (folder, message_id, from_name, from_addr, to_addrs, cc_addrs, alias,
        subject, snippet, body_text, body_html, attachments, msg_date, seen, outgoing)
     VALUES ('INBOX',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,FALSE,$13)
     ON CONFLICT (message_id) DO NOTHING
     RETURNING id`,
    [
      messageId,
      nameOf(payload.from),
      fromAddr,
      JSON.stringify(to),
      JSON.stringify(cc),
      alias,
      clean(payload.subject),
      text.slice(0, 180),
      text,
      clean(payload.html),
      JSON.stringify(attachments),
      payload.created_at ? new Date(payload.created_at) : new Date(),
      outgoing,
    ],
  );

  if (!rows.length) return { stored: false, reason: 'Already stored (duplicate message_id)' };
  return { stored: true, id: rows[0].id };
}

/** Full handler: verify → fetch content → store. */
export async function handleInboundWebhook(rawBody, headers) {
  const verified = verifySignature(rawBody, headers);
  if (!verified.ok) return { status: 401, body: { error: verified.reason } };

  let event;
  try {
    event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    return { status: 400, body: { error: 'Invalid JSON' } };
  }

  if (event.type !== 'email.received') {
    // Other event types are not an error — acknowledge so Resend stops
    // retrying something we simply don't act on.
    return { status: 200, body: { ignored: event.type || 'unknown' } };
  }

  const emailId = event.data?.email_id || event.data?.id;
  if (!emailId) return { status: 400, body: { error: 'No email_id in payload' } };

  let full;
  try {
    full = await fetchReceivedEmail(emailId);
  } catch (err) {
    // 500 so Resend RETRIES: the metadata alone isn't worth storing, and a
    // 200 here would silently drop the email for good.
    console.error('[resend-inbound] content fetch failed:', err.message);
    return { status: 500, body: { error: 'Could not retrieve email content' } };
  }

  // The webhook metadata carries received_for; the content API may not.
  const merged = { ...event.data, ...full, received_for: event.data?.received_for };
  const result = await storeReceivedEmail(merged);
  console.log(`[resend-inbound] ${result.stored ? 'stored' : 'skipped'} ${emailId}`
    + (result.reason ? ` (${result.reason})` : ''));
  return { status: 200, body: result };
}
