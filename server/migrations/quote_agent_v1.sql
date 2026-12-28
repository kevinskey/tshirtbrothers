-- Quote Agent: daily triage of inbound quote-request email into a reviewable
-- queue, plus the competitor price benchmarks the comparison block reads.
--
-- NOTHING in this schema sends a customer anything. A row reaches the
-- customer only when an admin approves it in the Quote Agent panel, which
-- goes out through the normal invoice/quote send path.

CREATE TABLE IF NOT EXISTS quote_agent_requests (
  id serial PRIMARY KEY,
  -- The email this came from. mail_messages rows are soft-deleted, never
  -- hard-deleted, so this stays resolvable; ON DELETE SET NULL is still
  -- correct for the day someone prunes the table.
  mail_id integer REFERENCES mail_messages(id) ON DELETE SET NULL,

  customer_name text,
  customer_email text NOT NULL,
  customer_phone text,
  subject text,

  -- pending  — triaged, waiting on Doc
  -- approved — Doc approved; invoice created and quote emailed
  -- declined — Doc declined; nothing sent unless he sent a note himself
  -- skipped  — triage decided this is not a quote request at all
  status text NOT NULL DEFAULT 'pending',

  -- fits      — squarely in what we do, engine priced it
  -- review    — in our lane but something needs a human (odd qty, vague spec)
  -- out_of_scope — we don't do this (or not at this scale)
  fit_verdict text,
  fit_reason text,

  -- screen_print | dtf | dtg | embroidery | gang_sheet | rhinestone |
  -- promo | blanks | unknown
  category text,

  -- What the model read out of the email: {items:[{quantity, description,
  -- garment, method, colors, locations}], deadline, event, budget_hint}
  parsed jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- What computeQuote returned, per item plus a roll-up. Advisory only —
  -- the admin edits the invoice before it goes out.
  draft_quote jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Anything production needs that the email doesn't answer.
  open_questions jsonb NOT NULL DEFAULT '[]'::jsonb,

  -- Benchmark snapshot used for this request: {rows:[{competitor, unit, total,
  -- captured_at, source_url}], tsb_unit, verdict, delta_pct}
  competitor jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Set once approved. Deliberately NOT a foreign key: `invoices` predates
  -- the migrations directory, so its id type can't be verified from the
  -- repo, and the whole file is applied as ONE multi-statement query — a
  -- type-mismatch FK would roll back every table here on boot.
  invoice_id integer,

  -- Suggested reply the admin can edit; never auto-sent.
  draft_reply text,

  -- Carried into the customer email when the admin leaves it on. Defaults
  -- OFF: a competitor number in a customer-facing email is a comparative
  -- advertising claim, so it ships only on a deliberate per-quote choice.
  include_comparison boolean NOT NULL DEFAULT false,

  error text,
  triaged_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by integer,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One triage row per email, so a re-run of the daily job (or a boot-time
-- catch-up) can't queue the same request twice.
CREATE UNIQUE INDEX IF NOT EXISTS quote_agent_requests_mail_id_key
  ON quote_agent_requests (mail_id) WHERE mail_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS quote_agent_requests_status_idx
  ON quote_agent_requests (status, triaged_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON quote_agent_requests TO tsbadmin;
GRANT USAGE, SELECT ON SEQUENCE quote_agent_requests_id_seq TO tsbadmin;


-- Competitor prices for a fixed basket, refreshed weekly rather than looked
-- up per request: cheaper, faster at quote time, far lighter on the
-- competitors' sites, and it accumulates a trend of how TSB tracks the
-- market instead of just a spot number.
CREATE TABLE IF NOT EXISTS competitor_price_benchmarks (
  id serial PRIMARY KEY,
  competitor text NOT NULL,          -- 'Custom Ink', 'Printful', ...
  -- Canonical spec key so a quote can look up its nearest basket entry:
  -- '<method>:<garment>:<colors>c:<locations>loc:<qty>'
  spec_key text NOT NULL,
  method text NOT NULL,
  garment text NOT NULL,
  colors integer NOT NULL DEFAULT 1,
  locations integer NOT NULL DEFAULT 1,
  quantity integer NOT NULL,
  unit_price numeric(10,2),          -- per garment, as the competitor shows it
  total_price numeric(10,2),
  currency text NOT NULL DEFAULT 'USD',
  source_url text,
  -- 'live' when we read it off their site this run, 'manual' when Doc (or a
  -- survey) entered it. Manual rows are never overwritten by a live run.
  source text NOT NULL DEFAULT 'live',
  notes text,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS competitor_price_benchmarks_lookup_idx
  ON competitor_price_benchmarks (spec_key, captured_at DESC);
CREATE INDEX IF NOT EXISTS competitor_price_benchmarks_competitor_idx
  ON competitor_price_benchmarks (competitor, captured_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON competitor_price_benchmarks TO tsbadmin;
GRANT USAGE, SELECT ON SEQUENCE competitor_price_benchmarks_id_seq TO tsbadmin;


-- Agent settings live in one row so Doc can change behaviour from the panel
-- without a deploy. Autonomy is OFF: every quote waits for him.
CREATE TABLE IF NOT EXISTS quote_agent_settings (
  id integer PRIMARY KEY DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  -- When false (the default) nothing is ever emailed to a customer without
  -- an explicit approval, regardless of the cap below.
  auto_send_enabled boolean NOT NULL DEFAULT false,
  auto_send_max_total numeric(10,2) NOT NULL DEFAULT 0,
  -- Instant "we got it, quote coming" reply. Also off until Doc asks.
  auto_acknowledge boolean NOT NULL DEFAULT false,
  digest_hour_utc integer NOT NULL DEFAULT 12,   -- 12:00 UTC = 7am ET
  digest_to text,                                -- defaults to ADMIN_EMAIL
  -- Default for include_comparison on new rows.
  comparison_in_customer_email boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quote_agent_settings_singleton CHECK (id = 1)
);

INSERT INTO quote_agent_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON quote_agent_settings TO tsbadmin;
