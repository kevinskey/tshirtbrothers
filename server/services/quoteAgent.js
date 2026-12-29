// Quote Agent — reads the inbound mailbox once a day, works out which
// messages are quote requests, decides whether each one fits what we
// actually do, prices the ones that do with the SAME engine as /quote, puts
// our number next to the market, and queues the lot for Doc.
//
// NOTHING HERE EMAILS A CUSTOMER. Triage only ever writes a
// quote_agent_requests row. The customer hears from us when Doc approves in
// the admin panel, which goes out through the normal invoice/quote send
// path — so the quote a customer receives is always the branded document,
// never a model's prose.
//
// Division of labour, deliberately:
//   the model   — reads English, pulls out quantities/garments/deadlines,
//                 and says what it COULDN'T determine
//   this file   — decides fit, and does every piece of arithmetic
// The model never sets a price and never decides scope. Its output is
// treated as an unreliable reading of the email, which is what it is: every
// field is clamped, and anything it leaves vague becomes an open question
// for Doc rather than a default that silently prices wrong.

import OpenAI from 'openai';
import pool from '../db.js';
import { computeQuote, loadPricingTables } from '../routes/instantQuote.js';
import { compareToMarket, marketPositionSummary, SURVEY_ONLY } from './competitorBenchmarks.js';
import { sendQuoteAgentDigest } from './email.js';

const MODEL = 'deepseek-chat';

// How far back a daily run looks. Wider than 24h so a missed run (deploy,
// reboot, API outage) catches up rather than dropping a day of leads on the
// floor; the unique index on mail_id makes the overlap a no-op.
const LOOKBACK_DAYS = 4;

// Per-run ceiling, so a spam flood can't run up an API bill.
const MAX_PER_RUN = 40;

// Documented refusal: embroidery past this count goes to a contract shop,
// so we quote it by conversation, not by formula.
const EMBROIDERY_MAX_PIECES = 1000;

// Above this we don't have the capacity to promise anything by formula.
const CAPACITY_MAX_PIECES = 5000;

// Senders that are never customers asking for a quote.
const IGNORED_SENDER_PATTERNS = [
  /(^|[.@])no-?reply@/i,
  /(^|[.@])do-?not-?reply@/i,
  // Automated senders name themselves in EITHER half of the address:
  // bounces@mail.example.com and support@bounces.example.com are both
  // robots. Matching only the domain half missed the commoner of the two.
  /^(mailer-?daemon|bounces?|notifications?|postmaster|automated|alerts?)@/i,
  /@(mailer|bounces?|notifications?|postmaster)\./i,
  /@(stripe|resend|twilio|easypost|ssactivewear|sanmar|jdsindustries|purelymail)\.com$/i,
  /@tshirtbrothers\.com$/i, // our own aliases, incl. the outbox archive
];

const CATEGORIES = [
  'screen_print', 'dtf', 'dtg', 'embroidery',
  'gang_sheet', 'rhinestone', 'promo', 'blanks', 'unknown',
];

/* ---------------------------------------------------------------------------
 * Candidate selection
 * ------------------------------------------------------------------------- */

export function isIgnoredSender(addr) {
  const a = String(addr || '').toLowerCase();
  if (!a) return true;
  return IGNORED_SENDER_PATTERNS.some((re) => re.test(a));
}

/**
 * Inbound mail from the lookback window that hasn't been triaged yet.
 * LEFT JOIN rather than NOT IN: a NULL mail_id row (its message pruned)
 * would make NOT IN return no rows at all and quietly stop the agent.
 */
export async function findCandidates({ lookbackDays = LOOKBACK_DAYS, limit = MAX_PER_RUN } = {}) {
  const { rows } = await pool.query(
    `SELECT m.id, m.from_name, m.from_addr, m.subject, m.snippet,
            m.body_text, m.attachments, m.msg_date
       FROM mail_messages m
       LEFT JOIN quote_agent_requests r ON r.mail_id = m.id
      WHERE NOT m.outgoing
        AND NOT m.deleted
        AND m.folder <> 'Drafts'
        AND m.from_addr IS NOT NULL
        -- Windowed on created_at (when we synced it), not msg_date (which
        -- the sender sets). A spam message in this mailbox is dated 2063:
        -- on msg_date it sits inside every lookback window forever, while a
        -- real email with a skewed clock could fall outside all of them.
        AND m.created_at > NOW() - make_interval(days => $1)
        AND r.id IS NULL
      ORDER BY m.created_at DESC
      LIMIT $2`,
    [lookbackDays, limit],
  );
  return rows.filter((m) => !isIgnoredSender(m.from_addr));
}

/* ---------------------------------------------------------------------------
 * Reading the email
 * ------------------------------------------------------------------------- */

function systemPrompt(options, today = new Date()) {
  // WITHOUT TODAY'S DATE THE MODEL GUESSES THE YEAR. On the 2026-12-29 sweep
  // it read "by Thursday, Dec 31" as 2025-12-31 and "for Friday" as
  // 2025-11-20 — both in the past, which then clamped rushDaysFor() to the
  // full ladder and tripped the SAME-DAY 75% premium. One DTF shirt priced
  // at $45.33 instead of about $26.
  return `Today is ${today.toISOString().slice(0, 10)}. Resolve every relative date ("Friday", "next week", "Dec 31") against that date, and never return a date in the past.

You read email sent to a custom apparel shop (T-Shirt Brothers, Fairburn GA) and extract what was requested. You do NOT price anything and you do NOT decide whether the shop will take the job.

Return ONLY a JSON object:
{
  "is_quote_request": boolean,   // true only if the sender wants a price or to order apparel/merch
  "not_a_request_reason": string|null,
  "customer_name": string|null,
  "customer_phone": string|null,
  "organization": string|null,
  "category": one of ${JSON.stringify(CATEGORIES)},
  "items": [
    {
      "quantity": number|null,            // null if the email never says
      "description": string,              // what they asked for, in their terms
      "garment": one of ${JSON.stringify(options.garments)} | null,
      "quality_tier": one of ${JSON.stringify(options.tiers)} | null,
      "method": one of ${JSON.stringify(options.methods)} | null,
      "colors_per_location": number|null, // ink colours; null if unstated
      "num_locations": number|null,       // 1 = front only, 2 = front+back
      "sizes": [{"size": string, "quantity": number}] | null
    }
  ],
  "needed_by": string|null,       // ISO date if a deadline is stated or clearly implied
  "event": string|null,
  "open_questions": [string]      // what the email does NOT answer that is needed to quote or produce
}

Rules:
- NEVER invent a quantity, garment, colour count, or deadline. If the email doesn't say, use null and add an open question.
- Pick garment/quality_tier/method ONLY from the lists above, and only when the email supports the choice. Otherwise null.
- "Screen Print" for ink on many shirts, "DTF"/"DTG" for digital/full-colour or small runs, "Embroidery" for stitched. If the customer didn't specify a method, leave it null — do not guess from quantity.
- A reply in an existing thread about an order already placed is NOT a new quote request.
- Vendor solicitations, marketing email, and job applications are NOT quote requests.`;
}

export async function readEmail(mail, options, now = new Date()) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) return null;
  const client = new OpenAI({ baseURL: 'https://api.deepseek.com', apiKey: key });
  const body = (mail.body_text || mail.snippet || '').slice(0, 8000);
  const names = (Array.isArray(mail.attachments) ? mail.attachments : [])
    .map((a) => a.filename).filter(Boolean).join(', ');
  const completion = await client.chat.completions.create({
    model: MODEL,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt(options, now) },
      {
        role: 'user',
        content: `From: ${mail.from_name || ''} <${mail.from_addr}>\n`
          + `Subject: ${mail.subject || '(none)'}\n`
          + (names ? `Attachments (filenames only, contents not readable here): ${names}\n` : '')
          + `\n${body}`,
      },
    ],
  });
  try {
    return JSON.parse(completion.choices?.[0]?.message?.content || 'null');
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
 * Normalisation — the model's output is untrusted input.
 * ------------------------------------------------------------------------- */

const int = (v, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export function normalizeParsed(raw, options) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const items = (Array.isArray(p.items) ? p.items : [])
    .filter((it) => it && (it.description || it.quantity))
    .slice(0, 12)
    .map((it) => ({
      quantity: int(it.quantity, 1, 100_000),
      description: String(it.description || '').slice(0, 500),
      // A name the engine doesn't know is dropped, not passed through — an
      // unknown garment makes computeQuote throw, and a throw per item would
      // read as "we can't price this" when the real cause is a typo.
      garment: options.garments.includes(it.garment) ? it.garment : null,
      quality_tier: options.tiers.includes(it.quality_tier) ? it.quality_tier : null,
      method: options.methods.includes(it.method) ? it.method : null,
      colors_per_location: int(it.colors_per_location, 1, 12),
      num_locations: int(it.num_locations, 1, 6),
      sizes: Array.isArray(it.sizes)
        ? it.sizes
          .map((s) => ({ size: String(s?.size || '').trim().toUpperCase().slice(0, 6), quantity: int(s?.quantity, 1, 100_000) }))
          .filter((s) => s.size && s.quantity)
          .slice(0, 20)
        : null,
    }));

  return {
    is_quote_request: p.is_quote_request === true,
    not_a_request_reason: p.not_a_request_reason ? String(p.not_a_request_reason).slice(0, 300) : null,
    customer_name: p.customer_name ? String(p.customer_name).slice(0, 255) : null,
    customer_phone: p.customer_phone ? String(p.customer_phone).slice(0, 40) : null,
    organization: p.organization ? String(p.organization).slice(0, 255) : null,
    category: CATEGORIES.includes(p.category) ? p.category : 'unknown',
    items,
    needed_by: /^\d{4}-\d{2}-\d{2}/.test(String(p.needed_by || '')) ? String(p.needed_by).slice(0, 10) : null,
    event: p.event ? String(p.event).slice(0, 255) : null,
    open_questions: (Array.isArray(p.open_questions) ? p.open_questions : [])
      .filter((q) => typeof q === 'string' && q.trim())
      .slice(0, 10)
      .map((q) => q.slice(0, 300)),
  };
}

/* ---------------------------------------------------------------------------
 * Fit — deterministic, never the model's call.
 *
 * Only rules we can actually defend live here. Everything uncertain lands on
 * 'review' so a person looks at it; the agent never declines a job on its
 * own reading of an ambiguous email.
 * ------------------------------------------------------------------------- */

/**
 * Is this message about a quote we ALREADY sent?
 *
 * Found in production on the first sweep: a customer forwarded our own
 * "Your T-Shirt Brothers quote — $72.52 for 2 t-shirts" back to us with
 * questions. Triage read it as a fresh request and drafted $51.80 — a
 * number $20.72 under the one he was holding. Re-pricing an existing quote
 * from the customer's own forward is never right: the original has context
 * (rush, a picked product, an admin edit) that the email body doesn't carry.
 *
 * So these are flagged for a human and never priced as new work. Matching
 * is on OUR OWN outbound wording, which is stable and ours to change.
 */
export function referencesExistingQuote({ subject, body }) {
  const hay = `${subject || ''}\n${String(body || '').slice(0, 4000)}`;
  const patterns = [
    /Your T-?Shirt Brothers quote/i,     // sendInstantQuoteToCustomer subject
    /\bInvoice\s+TSB-\d+/i,              // invoice number
    /\bQuote\s*#\s*\d+/i,                // admin quote references
    /(Deposit|Balance)\s+due\s+—\s+Invoice/i,
    /tshirtbrothers\.com\/invoice\/view\//i,
    /tshirtbrothers\.com\/quote\?id=/i,
  ];
  const hit = patterns.find((re) => re.test(hay));
  return hit ? hay.match(hit)?.[0]?.trim().slice(0, 120) || true : null;
}

export function assessFit(parsed, context = {}) {
  if (context.existingQuoteRef) {
    return {
      verdict: 'review',
      reason: `This is about a quote we already sent ("${context.existingQuoteRef}") — open that quote and reply there. `
        + 'Nothing here was priced, because re-pricing from a forwarded email loses whatever the original carried '
        + '(rush, a picked product, your edits) and can undercut the number the customer is already holding.',
    };
  }

  const totalQty = parsed.items.reduce((n, it) => n + (it.quantity || 0), 0);

  if (parsed.category === 'embroidery' && totalQty > EMBROIDERY_MAX_PIECES) {
    return {
      verdict: 'out_of_scope',
      reason: `Embroidery at ${totalQty} pieces is past our ${EMBROIDERY_MAX_PIECES}-piece formula — this one gets quoted by conversation, not by the engine.`,
    };
  }
  if (totalQty > CAPACITY_MAX_PIECES) {
    return {
      verdict: 'out_of_scope',
      reason: `${totalQty} pieces is beyond what we can promise on a formula — worth a call before any number goes out.`,
    };
  }
  if (!parsed.items.length) {
    return { verdict: 'review', reason: 'Nothing specific enough to price — the email asks about work but names no product or quantity.' };
  }
  if (totalQty === 0) {
    return { verdict: 'review', reason: 'No quantity anywhere in the email.' };
  }
  if (parsed.category === 'unknown') {
    return { verdict: 'review', reason: 'Decoration method is unclear from the email.' };
  }
  // In our lane and specific enough that the engine can have a go. Whether
  // it actually priced is decided after pricing, not here.
  return { verdict: 'fits', reason: null };
}

/* ---------------------------------------------------------------------------
 * Pricing — the same computeQuote the website calculator uses, so a quote
 * drafted here can never drift from the one a customer gets at /quote.
 * ------------------------------------------------------------------------- */

const DEFAULTS = {
  // Used ONLY to produce an indicative number, and every one of them is
  // recorded in assumptions[] so the panel shows Doc exactly what was
  // guessed. They are not treated as facts about the order.
  quality_tier: 'Standard',
  num_locations: 1,
  colors_per_location: 1,
};

/**
 * How many days EARLIER than our standard turnaround the customer needs it —
 * what the engine charges rush against.
 *
 * This used to be hardcoded to 0, so EVERY drafted quote was priced as a
 * non-rush job even when the email named a date. On the first production
 * sweep that produced a draft $20.72 BELOW a quote we had already sent the
 * same customer (the original carried a 2-day rush), which is the worst
 * possible direction for the error to go: approving it would have undercut
 * our own live quote.
 *
 * Calendar days, matching how the /quote wizard counts them.
 */
/**
 * A deadline already in the past is far more often a misread than a real
 * request. Clamping it to the full ladder silently applies the same-day
 * premium — the most expensive possible reading of a parsing error — so
 * anything past due is treated as UNKNOWN and sent to a human instead.
 */
export function deadlineIsSuspect(neededBy, now = new Date()) {
  if (!neededBy) return false;
  const due = new Date(`${neededBy}T00:00:00Z`);
  if (Number.isNaN(due.getTime())) return false;
  return due.getTime() < now.getTime() - 86_400_000;
}

export function rushDaysFor(neededBy, tables, now = new Date()) {
  if (!neededBy) return 0;
  const due = new Date(`${neededBy}T00:00:00Z`);
  if (Number.isNaN(due.getTime())) return 0;
  // Past due => don't price it at all; see deadlineIsSuspect.
  if (deadlineIsSuspect(neededBy, now)) return 0;
  const standard = Number(tables.settings?.standard_turnaround) || 10;
  const daysOut = Math.ceil((due.getTime() - now.getTime()) / 86_400_000);
  return Math.max(0, Math.min(standard, standard - daysOut));
}

export async function priceRequest(parsed, tables, now = new Date()) {
  const assumptions = [];
  const lines = [];
  const pooled = parsed.items.reduce((n, it) => n + (it.quantity || 0), 0);
  const rushDays = rushDaysFor(parsed.needed_by, tables, now);
  if (deadlineIsSuspect(parsed.needed_by, now)) {
    assumptions.push(
      `The deadline reads as ${parsed.needed_by}, which is in the past — almost certainly a misread date. `
      + 'Priced with NO rush charge; confirm the real date, because a genuine rush changes this number a lot.',
    );
  }
  if (rushDays > 0) {
    assumptions.push(
      `Priced as a rush job — ${rushDays} day(s) inside our standard turnaround, from the ${parsed.needed_by} date in the email.`,
    );
  }

  for (const it of parsed.items) {
    if (!it.quantity) {
      lines.push({ description: it.description, priced: false, reason: 'no quantity stated' });
      continue;
    }
    const method = it.method || methodForCategory(parsed.category, tables);
    if (!method) {
      lines.push({ description: it.description, priced: false, reason: 'decoration method not determined' });
      continue;
    }
    if (it.method === null) assumptions.push(`Priced "${trim(it.description)}" as ${method} (the email didn't say).`);

    const garment = it.garment || defaultGarment(tables);
    if (!it.garment) assumptions.push(`Assumed garment "${garment}" for "${trim(it.description)}".`);
    const tier = it.quality_tier || DEFAULTS.quality_tier;
    if (!it.quality_tier) assumptions.push(`Assumed ${tier} quality for "${trim(it.description)}".`);
    const locations = it.num_locations || DEFAULTS.num_locations;
    if (!it.num_locations) assumptions.push(`Assumed ${locations} print location for "${trim(it.description)}".`);
    const colors = it.colors_per_location || DEFAULTS.colors_per_location;
    if (!it.colors_per_location && /screen/i.test(method)) {
      assumptions.push(`Assumed ${colors} ink colour for "${trim(it.description)}" — this one moves the price a lot.`);
    }

    try {
      const result = computeQuote({
        garmentName: garment,
        qualityTier: tier,
        methodName: method,
        numLocations: locations,
        colorsPerLocation: colors,
        // Size mix only when the email gave one; otherwise the engine treats
        // the whole run as base-size and the 2XL+ upcharges are simply
        // absent, which is flagged as an open question rather than guessed.
        ...(it.sizes?.length ? { sizes: it.sizes } : { quantity: it.quantity }),
        // Pool the discount across lines, same as a multi-line web quote.
        discountQuantity: pooled,
        rushDays,
      }, tables);
      lines.push({
        description: it.description,
        priced: true,
        quantity: result.quantity,
        garment, quality_tier: tier, method, num_locations: locations, colors_per_location: colors,
        per_shirt: result.per_shirt,
        total: result.total,
        turnaround_days: result.turnaround_days,
        breakdown: result.breakdown,
      });
    } catch (err) {
      // An engine refusal is information, not a crash: it usually means the
      // garment/tier pair isn't stocked at that tier.
      lines.push({ description: it.description, priced: false, reason: err.message });
    }
  }

  const priced = lines.filter((l) => l.priced);
  const total = priced.reduce((n, l) => n + l.total, 0);
  const qty = priced.reduce((n, l) => n + l.quantity, 0);
  return {
    lines,
    assumptions,
    all_priced: priced.length > 0 && priced.length === lines.length,
    any_priced: priced.length > 0,
    total: Number(total.toFixed(2)),
    quantity: qty,
    per_shirt: qty > 0 ? Number((total / qty).toFixed(2)) : null,
    turnaround_days: priced[0]?.turnaround_days ?? null,
    // Stamped so a quote reviewed days later shows which table it was priced
    // against — admin edits to pricing are frequent.
    priced_at: new Date().toISOString(),
  };
}

function trim(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}

// Category → engine method name, matched against the live table so a
// renamed method doesn't resolve to a string the engine rejects.
function methodForCategory(category, tables) {
  const names = tables.printMethods.map((m) => m.name);
  const want = {
    screen_print: /screen/i,
    dtf: /dtf/i,
    dtg: /dtg/i,
    embroidery: /embroid/i,
  }[category];
  if (!want) return null;
  return names.find((n) => want.test(n)) || null;
}

function defaultGarment(tables) {
  const tee = tables.garments.find((g) => /t-?shirt/i.test(g.name));
  return (tee || tables.garments[0])?.name || null;
}

/* ---------------------------------------------------------------------------
 * The draft reply Doc edits. Plain text, deliberately: it's a cover note,
 * not the quote. The quote itself is the branded invoice the approve action
 * sends, so nothing a model wrote ever becomes the priced document.
 * ------------------------------------------------------------------------- */

export function buildDraftReply(parsed, quote, fit) {
  const name = (parsed.customer_name || '').split(/\s+/)[0] || 'there';
  const l = [`Hi ${name},`, ''];

  if (fit.verdict === 'out_of_scope') {
    l.push(
      'Thanks for thinking of T-Shirt Brothers — and for the detail in your note.',
      '',
      "An order this size is one I'd rather put a real number on than a formula, so I'd like to talk it through with you before quoting. Give me a call at (470) 622-1392 or tell me a good time and I'll ring you.",
    );
  } else if (parsed.open_questions.length || !quote.all_priced) {
    l.push(
      'Thanks for reaching out to T-Shirt Brothers — happy to get you a price on this.',
      '',
      'A couple of things I need before I can quote it properly:',
      '',
      ...parsed.open_questions.map((q) => `  • ${q}`),
      ...quote.lines.filter((x) => !x.priced).map((x) => `  • ${trim(x.description)} — ${x.reason}`),
      '',
      'Send those over and I\'ll have a full quote back to you the same day.',
    );
  } else {
    l.push(
      'Thanks for reaching out to T-Shirt Brothers. Your quote is attached below —',
      `${quote.quantity} pieces at $${quote.per_shirt} each, $${quote.total.toFixed(2)} all in,`,
      `about ${quote.turnaround_days} business days once the art is approved.`,
      '',
      'That includes the garments, the printing, and setup. If you want to change the',
      'shirt, the colours, or the count, say the word and I\'ll requote it.',
    );
  }

  l.push('', 'Kevin', 'T-Shirt Brothers · Fairburn, GA');
  return l.join('\n');
}

/* ---------------------------------------------------------------------------
 * Triage one message.
 * ------------------------------------------------------------------------- */

export async function triageMail(mail, { tables, options }) {
  const raw = await readEmail(mail, options);
  // No model (key unset) or unparseable output: queue it for Doc as a review
  // item rather than dropping it. A lead a human has to read beats a lead
  // nobody sees.
  if (!raw) {
    return insertRequest(mail, {
      status: 'pending',
      fit_verdict: 'review',
      fit_reason: process.env.DEEPSEEK_API_KEY
        ? 'Could not read this email automatically — needs a human read.'
        : 'DEEPSEEK_API_KEY not configured, so nothing was parsed — needs a human read.',
      parsed: {},
      draft_quote: {},
      open_questions: [],
      competitor: {},
      draft_reply: null,
    });
  }

  const parsed = normalizeParsed(raw, options);
  if (!parsed.is_quote_request) {
    return insertRequest(mail, {
      status: 'skipped',
      fit_verdict: null,
      fit_reason: parsed.not_a_request_reason || 'Not a quote request',
      parsed,
      draft_quote: {},
      open_questions: [],
      competitor: {},
      draft_reply: null,
    });
  }

  const existingQuoteRef = referencesExistingQuote({
    subject: mail.subject,
    body: mail.body_text || mail.snippet,
  });
  const fit = assessFit(parsed, { existingQuoteRef });
  // Neither an out-of-scope job nor a follow-up on an existing quote gets a
  // number: in both cases a drafted price would be actively misleading.
  const quote = (fit.verdict === 'out_of_scope' || existingQuoteRef)
    ? { lines: [], assumptions: [], all_priced: false, any_priced: false, total: 0, quantity: 0, per_shirt: null }
    : await priceRequest(parsed, tables);

  // A quote that only priced because we guessed the colour count or the
  // garment is not a quote Doc should be able to approve without seeing the
  // guesses — so assumptions become open questions too.
  const questions = [...parsed.open_questions];
  if (!parsed.items.some((it) => it.sizes?.length) && quote.any_priced) {
    questions.push('No size breakdown given — priced at base size, so 2XL+ upcharges are not in this number.');
  }

  let competitor = {};
  if (quote.any_priced && quote.per_shirt) {
    const firstPriced = quote.lines.find((l) => l.priced);
    competitor = await compareToMarket({
      method: firstPriced.method,
      quantity: quote.quantity,
      tsbUnit: quote.per_shirt,
    });
  }

  const verdict = fit.verdict === 'fits' && !quote.all_priced ? 'review' : fit.verdict;
  return insertRequest(mail, {
    status: 'pending',
    fit_verdict: verdict,
    fit_reason: fit.reason
      || (quote.all_priced ? null : 'Some lines could not be priced automatically.'),
    parsed,
    draft_quote: quote,
    open_questions: questions,
    competitor,
    draft_reply: buildDraftReply(parsed, quote, fit),
  });
}

async function insertRequest(mail, f) {
  const { rows } = await pool.query(
    `INSERT INTO quote_agent_requests
       (mail_id, customer_name, customer_email, customer_phone, subject,
        status, fit_verdict, fit_reason, category, parsed, draft_quote,
        open_questions, competitor, draft_reply, include_comparison)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
             COALESCE((SELECT comparison_in_customer_email FROM quote_agent_settings WHERE id = 1), false))
     ON CONFLICT (mail_id) WHERE mail_id IS NOT NULL DO NOTHING
     RETURNING id, status, fit_verdict`,
    [
      mail.id,
      f.parsed?.customer_name || mail.from_name || null,
      mail.from_addr,
      f.parsed?.customer_phone || null,
      mail.subject || null,
      f.status,
      f.fit_verdict,
      f.fit_reason,
      f.parsed?.category || null,
      JSON.stringify(f.parsed || {}),
      JSON.stringify(f.draft_quote || {}),
      JSON.stringify(f.open_questions || []),
      JSON.stringify(f.competitor || {}),
      f.draft_reply,
    ],
  );
  return rows[0] || null;
}

/* ---------------------------------------------------------------------------
 * The daily run.
 * ------------------------------------------------------------------------- */

/**
 * @param {object} [opts]
 * @param {number} [opts.lookbackDays] widen for a one-off backlog sweep.
 * @param {number} [opts.limit]        raise alongside it; still bounded.
 *
 * The daily cron takes the defaults. The wide window exists for the case
 * where the mailbox was down for a while and comes back with weeks of mail
 * at once: the normal 4-day window would silently skip everything older,
 * and those are real leads nobody has answered.
 */
export async function runQuoteAgentTriage(opts = {}) {
  const { rows: cfg } = await pool.query('SELECT * FROM quote_agent_settings WHERE id = 1');
  if (cfg[0] && cfg[0].enabled === false) {
    console.log('[quote-agent] disabled in settings — skipping');
    return { triaged: 0, skipped: 0, failed: 0, disabled: true };
  }

  // With no model there is no way to tell a quote request from a newsletter,
  // and triaging anyway would queue EVERY inbound message as "needs a human
  // read" — a second copy of the Mail inbox, which helps nobody. Bail with a
  // reason the panel can show instead.
  if (!process.env.DEEPSEEK_API_KEY) {
    console.warn('[quote-agent] DEEPSEEK_API_KEY not set — cannot tell quote requests from other mail; skipping');
    return { triaged: 0, skipped: 0, failed: 0, disabled: true, reason: 'DEEPSEEK_API_KEY is not set on the server' };
  }

  const lookbackDays = Math.max(1, Math.min(180, Number(opts.lookbackDays) || LOOKBACK_DAYS));
  const limit = Math.max(1, Math.min(200, Number(opts.limit) || MAX_PER_RUN));
  const candidates = await findCandidates({ lookbackDays, limit });
  if (!candidates.length) return { triaged: 0, skipped: 0, failed: 0, lookback_days: lookbackDays };

  const tables = await loadPricingTables();
  const options = {
    garments: [...new Set(tables.garments.map((g) => g.name))],
    tiers: [...new Set(tables.garments.map((g) => g.quality_tier).filter(Boolean))],
    methods: tables.printMethods.map((m) => m.name),
  };

  let triaged = 0; let skipped = 0; let failed = 0;
  for (const mail of candidates) {
    try {
      const row = await triageMail(mail, { tables, options });
      if (!row) continue;                       // already triaged by a concurrent run
      if (row.status === 'skipped') skipped += 1;
      else triaged += 1;
    } catch (err) {
      console.error(`[quote-agent] mail ${mail.id} failed:`, err.message);
      failed += 1;
      // Record the failure so the message isn't retried forever AND doesn't
      // vanish — it shows in the panel as something to read by hand.
      try {
        await insertRequest(mail, {
          status: 'pending',
          fit_verdict: 'review',
          fit_reason: 'Triage failed — read this one by hand.',
          parsed: {}, draft_quote: {}, open_questions: [], competitor: {}, draft_reply: null,
        });
        await pool.query(
          'UPDATE quote_agent_requests SET error = $2 WHERE mail_id = $1',
          [mail.id, String(err.message).slice(0, 500)],
        );
      } catch { /* the log line above is enough */ }
    }
  }
  // Filling the limit means there is very likely MORE untriaged mail behind
  // it. Saying so matters most on a backlog sweep, where "40 processed"
  // silently reads as "the backlog is done" when it isn't — run it again
  // until more_available comes back false.
  const moreAvailable = candidates.length >= limit;
  console.log(`[quote-agent] triaged ${triaged} request(s), ${skipped} not quote requests, ${failed} failed`
    + ` (${lookbackDays}d window${moreAvailable ? '; hit the per-run limit, more mail remains' : ''})`);
  return {
    triaged, skipped, failed,
    lookback_days: lookbackDays,
    examined: candidates.length,
    more_available: moreAvailable,
  };
}

/* ---------------------------------------------------------------------------
 * The morning digest — "clarify with me" in Doc's words. Triage queues the
 * work; this is the part that actually asks him.
 * ------------------------------------------------------------------------- */

// One line on where our prices sit and whether the benchmarks behind that
// claim are fresh enough to trust. A stale benchmark quietly reported as
// current is worse than no benchmark, so staleness is stated outright.
async function marketNote() {
  let rows;
  try {
    rows = await marketPositionSummary();
  } catch {
    return null;
  }
  if (!rows.length) {
    return `No competitor benchmarks on file yet — comparisons are off until the weekly run collects some. ${SURVEY_ONLY.join(', ')} price behind a configurator and need a hand survey.`;
  }
  const newest = rows.reduce((a, r) => (new Date(r.captured_at) > new Date(a.captured_at) ? r : a));
  const ageDays = Math.round((Date.now() - new Date(newest.captured_at).getTime()) / 86_400_000);
  const stale = rows.filter((r) => (Date.now() - new Date(r.captured_at).getTime()) / 86_400_000 > 45);
  const parts = [`Benchmarks: ${rows.length} on file, newest ${ageDays === 0 ? 'today' : `${ageDays}d old`}.`];
  if (stale.length) {
    parts.push(`${stale.length} are over 45 days old (${[...new Set(stale.map((s) => s.competitor))].join(', ')}) — re-survey before leaning on them.`);
  }
  return parts.join(' ');
}

/**
 * Is the mailbox actually delivering?
 *
 * WHY THIS EXISTS: on the day this shipped, IMAP auth had been failing for
 * 25 days (Purelymail rejecting a stale app password) and mail_messages had
 * stopped growing. An agent whose input is dead reports "nothing new
 * overnight" every morning, which reads as "no leads came in" rather than
 * "we are not receiving mail" — the most expensive possible way to fail.
 * So a quiet mailbox is treated as suspicious and SAID, not assumed empty.
 */
async function mailboxHealth() {
  try {
    // created_at, not msg_date — the Date header is the sender's to set, and
    // one spam message dated 2063 is enough to make a dead sync look alive.
    const { rows } = await pool.query(
      `SELECT MAX(created_at) AS newest FROM mail_messages WHERE NOT outgoing`,
    );
    const newest = rows[0]?.newest ? new Date(rows[0].newest) : null;
    if (!newest) return { ok: false, warning: 'No inbound mail has EVER been synced — check the mailbox connection in Admin → Mail.' };
    const hours = (Date.now() - newest.getTime()) / 3_600_000;
    // Two days of total silence on a shop mailbox is a broken sync, not a
    // quiet week: this address gets spam if nothing else.
    if (hours > 48) {
      return {
        ok: false,
        warning: `No inbound mail since ${newest.toLocaleString('en-US')} (${Math.floor(hours / 24)} days). `
          + 'The mailbox sync is probably broken, so the agent cannot see new quote requests — '
          + 'check Admin → Mail; a rejected Purelymail app password shows there as "Command failed".',
      };
    }
    return { ok: true, newest };
  } catch {
    return { ok: true }; // never let a health check block the digest
  }
}

export async function runQuoteAgentDigest() {
  const { rows: cfg } = await pool.query('SELECT * FROM quote_agent_settings WHERE id = 1');
  if (cfg[0] && cfg[0].enabled === false) return { sent: false, disabled: true };

  const { rows: pending } = await pool.query(
    `SELECT * FROM quote_agent_requests
      WHERE status = 'pending'
      ORDER BY
        -- Priced-and-ready first: those are the ones a single click turns
        -- into revenue, so they shouldn't sit below the ambiguous ones.
        CASE fit_verdict WHEN 'fits' THEN 0 WHEN 'review' THEN 1 ELSE 2 END,
        triaged_at DESC
      LIMIT 40`,
  );

  const health = await mailboxHealth();
  await sendQuoteAgentDigest(pending, {
    market: await marketNote(),
    digestTo: cfg[0]?.digest_to || null,
    warning: health.ok ? null : health.warning,
  });
  return { sent: true, pending: pending.length, mailbox_ok: health.ok };
}

/** Triage, then tell Doc. What the daily cron actually runs. */
export async function runQuoteAgentDaily() {
  const triage = await runQuoteAgentTriage();
  if (triage.disabled) return triage;
  const digest = await runQuoteAgentDigest();
  return { ...triage, digest };
}
