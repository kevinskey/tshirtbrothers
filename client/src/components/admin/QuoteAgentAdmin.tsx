// Quote Agent — the approval queue for quote requests that arrive by email.
//
// The agent reads the inbound mailbox once a day, prices what it can with
// the same engine as /quote, and puts each request here. Nothing has been
// sent to any of these customers: Approve is what sends, and it sends the
// branded invoice/quote, not anything a model wrote.
//
// Three things this screen has to make impossible to miss, because each one
// has a cost if it's missed:
//   1. what the agent GUESSED in order to price (an assumed ink-colour count
//      moves a screen-print total a long way)
//   2. that approving emails a real customer right now
//   3. whether a competitor number is fresh enough to stand behind — a
//      stale benchmark shown as current is worse than none
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Loader2, RefreshCw, Send, X, AlertTriangle, TrendingDown, TrendingUp,
  Mail, ChevronDown, ChevronRight, BarChart3, History,
} from 'lucide-react';
import {
  fetchQuoteAgentRequests, fetchQuoteAgentSettings, updateQuoteAgentSettings,
  runQuoteAgentNow, updateQuoteAgentRequest, approveQuoteAgentRequest,
  declineQuoteAgentRequest, fetchCompetitorBenchmarks, runCompetitorBenchmarks,
  type QuoteAgentRequest, type QuoteAgentComparison,
} from '@/lib/api';

const money = (n?: number | null) => (n == null ? '—' : `$${Number(n).toFixed(2)}`);

// 'review' is also the fallback for a null/unrecognised verdict — kept as a
// named constant so the lookup below has something non-optional to land on.
const REVIEW_VERDICT = { label: 'Needs your read', cls: 'bg-amber-100 text-amber-800' };
const VERDICT: Record<string, { label: string; cls: string } | undefined> = {
  fits: { label: 'Priced — ready to approve', cls: 'bg-green-100 text-green-800' },
  review: REVIEW_VERDICT,
  out_of_scope: { label: 'Needs a call', cls: 'bg-red-100 text-red-800' },
};

function Comparison({ c }: { c: QuoteAgentComparison }) {
  if (!c?.available) {
    return (
      <p className="text-xs text-gray-500">
        <BarChart3 className="mr-1 inline h-3 w-3" aria-hidden />
        No market comparison: {c?.reason || 'no benchmark available'}
        {c?.survey_due?.length ? ` · ${c.survey_due.join(', ')} price behind a configurator and need a hand survey.` : ''}
      </p>
    );
  }
  const Icon = c.verdict === 'over_all' ? TrendingUp : TrendingDown;
  const tone = c.verdict === 'under_all' ? 'text-green-700'
    : c.verdict === 'over_all' ? 'text-red-700' : 'text-amber-700';
  return (
    <div className="rounded-lg bg-gray-50 p-2.5">
      <p className={`flex items-center gap-1.5 text-xs font-semibold ${tone}`}>
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {c.verdict === 'under_all' && `We're under all ${c.of_total} competitors we track`}
        {c.verdict === 'over_all' && `We're OVER every competitor we track — cheapest known is ${money(c.best_competitor_unit)}/pc`}
        {c.verdict === 'mixed' && `Under ${c.cheaper_than} of ${c.of_total} competitors`}
      </p>
      <table className="mt-2 w-full text-xs">
        <tbody>
          <tr className="font-semibold text-gray-900">
            <td className="py-0.5">T-Shirt Brothers</td>
            <td className="py-0.5 text-right">{money(c.tsb_unit)}/pc</td>
            <td className="py-0.5 text-right text-gray-400">{c.quantity} pc</td>
          </tr>
          {c.entries?.map((e) => (
            <tr key={`${e.competitor}-${e.garment}`} className="text-gray-700">
              <td className="py-0.5">
                {e.source_url
                  ? <a href={e.source_url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{e.competitor}</a>
                  : e.competitor}
                {e.stale && (
                  <span className="ml-1 rounded bg-gray-200 px-1 text-[10px] text-gray-600" title={`Captured ${e.age_days} days ago`}>
                    stale {e.age_days}d
                  </span>
                )}
                {/* An anchor at another quantity is still informative, but it
                    is not a like-for-like number and must not read as one. */}
                {!e.same_quantity && (
                  <span className="ml-1 text-[10px] text-gray-500">their listed price at {e.their_quantity} pc</span>
                )}
              </td>
              <td className="py-0.5 text-right">{money(e.their_unit)}/pc</td>
              <td className={`py-0.5 text-right ${e.delta_unit > 0 ? 'text-green-700' : 'text-red-700'}`}>
                {e.delta_unit > 0 ? `we're $${e.delta_unit.toFixed(2)} under` : `we're $${Math.abs(e.delta_unit).toFixed(2)} over`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {c.any_stale && (
        <p className="mt-1.5 text-[11px] text-amber-700">
          Some of these are over 45 days old. Re-run the benchmark before quoting against them.
        </p>
      )}
    </div>
  );
}

function RequestCard({ r }: { r: QuoteAgentRequest }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState(r.draft_reply || '');
  const [includeComparison, setIncludeComparison] = useState(r.include_comparison);
  const [result, setResult] = useState<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['quote-agent-requests'] });

  const approve = useMutation({
    mutationFn: () => approveQuoteAgentRequest(r.id),
    onSuccess: (res) => {
      setResult(res.sent
        ? `Quote ${res.invoice_number} emailed to ${res.to}.`
        : res.error || `Invoice ${res.invoice_number} created but not sent.`);
      invalidate();
    },
    onError: (e: Error) => setResult(e.message),
  });
  const decline = useMutation({
    mutationFn: () => declineQuoteAgentRequest(r.id),
    onSuccess: invalidate,
    onError: (e: Error) => setResult(e.message),
  });
  const save = useMutation({
    mutationFn: () => updateQuoteAgentRequest(r.id, { draft_reply: reply, include_comparison: includeComparison }),
    onSuccess: invalidate,
  });

  const q = r.draft_quote || {};
  const v = VERDICT[r.fit_verdict || 'review'] ?? REVIEW_VERDICT;
  const assumptions = q.assumptions || [];
  const questions = r.open_questions || [];

  return (
    <li className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${v.cls}`}>{v.label}</span>
          <p className="mt-1.5 truncate text-sm font-semibold text-gray-900">
            {r.customer_name || r.customer_email}
            {r.parsed?.organization && <span className="ml-1 font-normal text-gray-500">· {r.parsed.organization}</span>}
          </p>
          <p className="truncate text-xs text-gray-500">
            {r.customer_email}
            {r.subject && <> · {r.subject}</>}
          </p>
        </div>
        {q.any_priced && (
          <div className="text-right">
            <p className="text-lg font-bold text-gray-900">{money(q.total)}</p>
            <p className="text-xs text-gray-500">{q.quantity} pc · {money(q.per_shirt)}/pc</p>
          </div>
        )}
      </div>

      {r.fit_reason && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {r.fit_reason}
        </p>
      )}

      {questions.length > 0 && (
        <div className="mt-2 rounded-lg bg-amber-50 p-2.5">
          <p className="text-xs font-semibold text-amber-900">Needs answering before this is a real quote:</p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-900">
            {questions.map((x, i) => <li key={i}>• {x}</li>)}
          </ul>
        </div>
      )}

      {/* The guesses are shown at the same level as the price, not hidden in
          a detail panel: the number above is only as good as these. */}
      {assumptions.length > 0 && (
        <div className="mt-2 rounded-lg border border-dashed border-gray-300 p-2.5">
          <p className="text-xs font-semibold text-gray-700">This price assumes:</p>
          <ul className="mt-1 space-y-0.5 text-xs text-gray-600">
            {assumptions.map((x, i) => <li key={i}>• {x}</li>)}
          </ul>
        </div>
      )}

      <div className="mt-2"><Comparison c={r.competitor} /></div>

      <button type="button" onClick={() => setOpen((o) => !o)}
        className="mt-2 flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900">
        {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
        {open ? 'Hide' : 'Show'} the email, the lines, and the reply draft
      </button>

      {open && (
        <div className="mt-2 space-y-3">
          {(q.lines?.length ?? 0) > 0 && (
            <table className="w-full text-xs">
              <thead className="text-left text-gray-500">
                <tr><th className="py-1">Line</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Each</th><th className="py-1 text-right">Total</th></tr>
              </thead>
              <tbody>
                {q.lines?.map((l, i) => (
                  <tr key={i} className="border-t border-gray-100">
                    <td className="py-1 pr-2">
                      {l.description}
                      {l.priced
                        ? <span className="block text-[11px] text-gray-500">{[l.quality_tier, l.garment, l.method, `${l.num_locations} loc`, l.colors_per_location ? `${l.colors_per_location}c` : null].filter(Boolean).join(' · ')}</span>
                        : <span className="block text-[11px] text-red-600">not priced — {l.reason}</span>}
                    </td>
                    <td className="py-1 text-right">{l.quantity ?? '—'}</td>
                    <td className="py-1 text-right">{money(l.per_shirt)}</td>
                    <td className="py-1 text-right">{money(l.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div>
            <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-gray-700">
              <Mail className="h-3.5 w-3.5" aria-hidden /> Their email
            </p>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 text-xs text-gray-700">
              {r.body_text || r.snippet || '(no body captured)'}
            </pre>
          </div>

          <div>
            <label htmlFor={`reply-${r.id}`} className="mb-1 block text-xs font-semibold text-gray-700">
              Cover note draft — edit freely. The quote itself is the branded invoice; this is just the note.
            </label>
            <textarea id={`reply-${r.id}`} value={reply} onChange={(e) => setReply(e.target.value)} rows={8}
              className="w-full rounded border border-gray-300 p-2 font-mono text-xs" />
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-gray-700">
                <input type="checkbox" checked={includeComparison}
                  onChange={(e) => setIncludeComparison(e.target.checked)}
                  disabled={!r.competitor?.available} />
                Put the competitor comparison in the customer&apos;s email
              </label>
              <button type="button" onClick={() => save.mutate()} disabled={save.isPending}
                className="rounded border border-gray-300 px-2.5 py-1 text-xs font-medium hover:bg-gray-50">
                {save.isPending ? 'Saving…' : 'Save draft'}
              </button>
            </div>
            {includeComparison && (
              <p className="mt-1 text-[11px] text-amber-700">
                A competitor price in a customer email is a comparative claim. It goes out stamped
                with the date it was captured, and stale rows are left out.
              </p>
            )}
          </div>
        </div>
      )}

      {result && <p className="mt-2 rounded bg-gray-100 p-2 text-xs text-gray-800">{result}</p>}

      {r.status === 'pending' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
          <button type="button"
            onClick={() => {
              // Approving emails a real customer, so it asks once — and says
              // what it's about to do, with the number in it.
              if (!window.confirm(
                `Email this quote to ${r.customer_email} now?\n\n`
                + `${q.quantity} pieces · ${money(q.total)} total\n\n`
                + 'This creates the invoice and sends the branded quote immediately.',
              )) return;
              approve.mutate();
            }}
            disabled={approve.isPending || !q.any_priced}
            title={q.any_priced ? undefined : 'Nothing priced yet — reply by hand from the Mail tab instead'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-40">
            {approve.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            Approve &amp; send quote
          </button>
          <button type="button" onClick={() => decline.mutate()} disabled={decline.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
            <X className="h-4 w-4" aria-hidden /> Dismiss
          </button>
          <span className="text-[11px] text-gray-500">Dismiss files it away. It does not email anyone.</span>
        </div>
      )}

      {r.status === 'approved' && (
        <p className="mt-3 border-t border-gray-100 pt-2 text-xs text-green-700">
          Approved{r.sent_at ? ` and sent ${new Date(r.sent_at).toLocaleString('en-US')}` : ' — invoice created, not yet sent'}
          {r.invoice_id ? <> · <a className="underline" href={`/admin?section=invoices&id=${r.invoice_id}`}>open the invoice</a></> : null}
        </p>
      )}
    </li>
  );
}

function BenchmarkPanel() {
  const qc = useQueryClient();
  const b = useQuery({ queryKey: ['competitor-benchmarks'], queryFn: fetchCompetitorBenchmarks });
  const run = useMutation({
    mutationFn: runCompetitorBenchmarks,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['competitor-benchmarks'] }),
  });

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">Where our prices sit</h3>
        <button type="button" onClick={() => run.mutate()} disabled={run.isPending || !b.data?.live_collection_enabled}
          title={b.data?.live_collection_enabled ? 'Re-read the competitor basket now' : 'Set FIRECRAWL_API_KEY on the server to collect live prices'}
          className="ml-auto inline-flex items-center gap-1.5 rounded border border-gray-300 px-2.5 py-1 text-xs font-medium hover:bg-gray-50 disabled:opacity-40">
          <RefreshCw className={`h-3.5 w-3.5 ${run.isPending ? 'animate-spin' : ''}`} aria-hidden />
          Refresh now
        </button>
      </div>
      {!b.data?.live_collection_enabled && (
        <p className="mt-1.5 text-xs text-amber-700">
          Live collection is off (no FIRECRAWL_API_KEY on the server). The rows below are hand-entered
          surveys; the weekly job will fill in the rest once the key is set.
        </p>
      )}
      {run.data && (
        <p className="mt-1.5 text-xs text-gray-600">
          Last run: {run.data.captured} captured, {run.data.failed} failed, {run.data.skipped} skipped.
        </p>
      )}
      {b.isPending && <Loader2 className="mt-2 h-4 w-4 animate-spin text-gray-400" aria-hidden />}
      {(b.data?.rows.length ?? 0) === 0 && !b.isPending && (
        <p className="mt-2 text-xs text-gray-500">No benchmarks yet.</p>
      )}
      {(b.data?.rows.length ?? 0) > 0 && (
        <table className="mt-2 w-full text-xs">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="py-1">Competitor</th><th className="py-1">Spec</th>
              <th className="py-1 text-right">Qty</th><th className="py-1 text-right">Each</th>
              <th className="py-1 text-right">Captured</th>
            </tr>
          </thead>
          <tbody>
            {b.data?.rows.map((row) => {
              const age = Math.round((Date.now() - new Date(row.captured_at).getTime()) / 86_400_000);
              return (
                <tr key={`${row.competitor}-${row.spec_key}`} className="border-t border-gray-100">
                  <td className="py-1">
                    {row.source_url
                      ? <a href={row.source_url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{row.competitor}</a>
                      : row.competitor}
                    {row.source === 'manual' && <span className="ml-1 text-[10px] text-gray-500">(survey)</span>}
                  </td>
                  <td className="py-1 text-gray-600">{row.method} · {row.garment}</td>
                  <td className="py-1 text-right">{row.quantity}</td>
                  <td className="py-1 text-right">{money(Number(row.unit_price))}</td>
                  <td className={`py-1 text-right ${age > 45 ? 'text-amber-700' : 'text-gray-500'}`}>
                    {age === 0 ? 'today' : `${age}d ago`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function QuoteAgentAdmin() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('pending');
  const [showBenchmarks, setShowBenchmarks] = useState(false);

  const list = useQuery({
    queryKey: ['quote-agent-requests', status],
    queryFn: () => fetchQuoteAgentRequests(status),
  });
  const settings = useQuery({ queryKey: ['quote-agent-settings'], queryFn: fetchQuoteAgentSettings });
  const runNow = useMutation({
    mutationFn: (opts?: { lookbackDays?: number; limit?: number }) => runQuoteAgentNow(opts),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['quote-agent-requests'] }),
  });
  const saveSettings = useMutation({
    mutationFn: updateQuoteAgentSettings,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['quote-agent-settings'] }),
  });

  const counts = list.data?.counts || {};

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Quote Agent</h2>
          <p className="text-xs text-gray-500">
            Reads the inbound mailbox daily and drafts a quote for anything that fits what we do.
            Nothing is sent to a customer until you approve it here.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => runNow.mutate(undefined)} disabled={runNow.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium hover:bg-gray-50 disabled:opacity-40">
            <RefreshCw className={`h-4 w-4 ${runNow.isPending ? 'animate-spin' : ''}`} aria-hidden />
            Check mail now
          </button>
          {/* After a mailbox outage the normal 4-day window would skip
              everything older — these are real leads nobody has answered. */}
          <button type="button"
            onClick={() => {
              if (!window.confirm(
                'Sweep the last 90 days of mail for quote requests?\n\n'
                + 'Use this after the mailbox has been down. It reads older mail and queues '
                + 'anything that looks like a quote request.\n\nStill nothing is sent to anyone.',
              )) return;
              runNow.mutate({ lookbackDays: 90, limit: 200 });
            }}
            disabled={runNow.isPending}
            title="Triage up to 90 days of mail — for catching up after an outage"
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-40">
            <History className="h-4 w-4" aria-hidden />
            Catch up on backlog
          </button>
        </div>
      </div>

      {/* An empty queue because no mail is arriving looks identical to an
          empty queue because it was a quiet night. Say which it is. */}
      {list.data?.mailbox?.stale && (
        <div className="rounded-lg border-l-4 border-red-600 bg-red-50 p-3">
          <p className="flex items-center gap-1.5 text-sm font-bold text-red-900">
            <AlertTriangle className="h-4 w-4" aria-hidden /> Mail is not reaching the agent
          </p>
          <p className="mt-1 text-xs text-red-800">
            {list.data.mailbox.newest_inbound_at
              ? `No inbound mail since ${new Date(list.data.mailbox.newest_inbound_at).toLocaleString('en-US')}`
                + ` (${list.data.mailbox.stale_days} days ago).`
              : 'No inbound mail has ever synced.'}
            {' '}The agent can only see what the mailbox syncs, so quote requests are not reaching this
            queue. Check <a href="/admin?section=mail" className="underline">Admin → Mail</a> — a rejected
            Purelymail app password shows there as &ldquo;Command failed&rdquo;.
          </p>
        </div>
      )}

      {runNow.data && (
        <p className="rounded bg-gray-100 p-2 text-xs text-gray-700">
          {runNow.data.disabled
            ? (runNow.data.reason || 'The agent is switched off in settings.')
            : `${runNow.data.triaged} request(s) queued, ${runNow.data.skipped} message(s) weren't quote requests, `
              + `${runNow.data.failed} failed — read ${runNow.data.examined ?? 0} message(s) from the last `
              + `${runNow.data.lookback_days ?? 4} day(s).`}
          {runNow.data.more_available && (
            <strong className="block text-amber-800">
              That hit the per-run limit, so there is more untriaged mail — run it again.
            </strong>
          )}
        </p>
      )}
      {runNow.isError && <p className="text-xs text-red-600">{(runNow.error as Error).message}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {(['pending', 'approved', 'declined', 'skipped', 'all'] as const).map((s) => (
          <button key={s} type="button" onClick={() => setStatus(s)}
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              status === s ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
            {s === 'pending' ? 'Waiting on you' : s.charAt(0).toUpperCase() + s.slice(1)}
            {counts[s] != null && <span className="ml-1 opacity-70">{counts[s]}</span>}
          </button>
        ))}
        <button type="button" onClick={() => setShowBenchmarks((v) => !v)}
          className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900">
          <BarChart3 className="h-3.5 w-3.5" aria-hidden />
          {showBenchmarks ? 'Hide' : 'Show'} competitor prices
        </button>
      </div>

      {showBenchmarks && <BenchmarkPanel />}

      {settings.data && (
        <div className="flex flex-wrap items-center gap-4 rounded-lg bg-gray-50 p-3 text-xs">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={settings.data.enabled}
              onChange={(e) => saveSettings.mutate({ enabled: e.target.checked })} />
            Agent on
          </label>
          <label className="flex items-center gap-1.5">
            Digest at
            <select value={settings.data.digest_hour_utc}
              onChange={(e) => saveSettings.mutate({ digest_hour_utc: Number(e.target.value) })}
              className="rounded border border-gray-300 px-1 py-0.5" aria-label="Digest hour, UTC">
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{String(h).padStart(2, '0')}:00 UTC</option>
              ))}
            </select>
            <span className="text-gray-500">(12:00 UTC is 7am Atlanta)</span>
          </label>
          <span className="text-gray-500">
            Auto-send is {settings.data.auto_send_enabled ? 'ON' : 'off'} — every quote waits for you.
          </span>
        </div>
      )}

      {list.isPending && <Loader2 className="h-5 w-5 animate-spin text-gray-400" aria-hidden />}
      {list.isError && <p className="text-sm text-red-600">{(list.error as Error).message}</p>}
      {list.data?.requests.length === 0 && (
        <p className="rounded-xl border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500">
          Nothing here. Quote requests appear after the daily run — or press &ldquo;Check mail now&rdquo;.
        </p>
      )}

      <ul className="space-y-3">
        {list.data?.requests.map((r) => <RequestCard key={r.id} r={r} />)}
      </ul>
    </div>
  );
}
