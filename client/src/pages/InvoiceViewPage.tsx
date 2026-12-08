import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Printer, Loader2, XCircle, CheckCircle2, CreditCard, Mail, Download } from 'lucide-react';
import { getToken } from '@/lib/session';

interface PublicInvoice {
  id: number;
  invoice_number: string;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address: unknown;
  items: Array<{ description?: string; quantity?: number; unit_price?: number; total?: number; shipping_cost?: number; color?: string; size?: string }> | string;
  subtotal: number | string;
  tax: number | string;
  shipping: number | string;
  discount: number | string;
  total: number | string;
  amount_paid: number | string;
  amount_due: number | string;
  // What this invoice is asking for right now — the deposit while one is
  // outstanding, otherwise the remaining balance. Computed server-side so the
  // button and the Stripe session can never disagree.
  amount_due_now?: number;
  card_fee_now?: number;
  payments?: Array<{ amount: number; method?: string | null; date?: string | null }>;
  // Server-computed reconciliation against the card statement: the tax backed
  // out of a tax-inclusive subtotal, and per payment the amount applied to
  // this invoice, the 3% card surcharge collected with it, and the gross the
  // customer's card was charged. Same figures the PDF prints.
  receipt?: {
    merchandise: number;
    taxAmount: number;
    taxRate: number | null;
    taxIncluded: boolean;
    total: number;
    // total + fees collected: what prints as "Invoice Total".
    grandTotal: number;
    amountPaid: number;
    paidWithFees: number;
    payments: Array<{
      date: string | null;
      method: string | null;
      label: string;
      detail: string | null;
      brand: string | null;
      last4: string | null;
      reference: string | null;
      receiptUrl: string | null;
      isCard: boolean;
      applied: number;
      fee: number | null;
      charged: number;
      fromStripe: boolean;
    }>;
    totalApplied: number;
    totalFees: number;
    totalCharged: number;
    hasFees: boolean;
    balance: number;
    cardFeePct: number;
  };
  payment_type?: 'deposit' | 'balance' | 'full';
  deposit_percent?: number | string | null;
  status: string;
  due_date: string | null;
  notes: string | null;
  created_at: string;
  mockup_id: number | null;
  mockup_preview_url: string | null;
  mockup_preview_url_back: string | null;
  mockup_preview_url_sleeve?: string | null;
  mockup_preview_url_sleeve_left?: string | null;
  extra_mockups?: Array<{
    mockup_id: number | null;
    front: string | null;
    back: string | null;
    sleeve?: string | null;
    sleeve_left?: string | null;
  }> | null;
  quote_id?: number | string | null;
  // Token-carrying PDF link, built server-side so it works for an admin
  // print view as well as a customer's emailed link.
  pdf_url?: string | null;
}

// Line total for one invoice item. The admin editor never stores a per-line
// total, so items usually arrive with only quantity + unit_price (+ optional
// per-unit shipping_cost); reading `total` alone printed $0.00 on every row.
// Mirrors the editor's own line math so the rows add up to the subtotal.
function lineTotal(it: { quantity?: number; unit_price?: number; total?: number; shipping_cost?: number }): number {
  if (it.total != null && Number(it.total) > 0) return Number(it.total);
  const qty = Number(it.quantity) || 1;
  return qty * (Number(it.unit_price) || 0) + qty * (Number(it.shipping_cost) || 0);
}

function fmt(v: unknown): string {
  const n = typeof v === 'number' ? v : parseFloat(String(v || 0));
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

export default function InvoiceViewPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  // ?print=1 is how the admin "Print" buttons open this page: fire the print
  // dialog once the invoice has rendered and its mockup images have loaded,
  // so the printed sheet is exactly what the customer sees.
  const autoPrint = searchParams.get('print') === '1';
  const [inv, setInv] = useState<PublicInvoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const toggleGroup = (k: string) => setOpenGroups((p) => ({ ...p, [k]: !p[k] }));

  // The capability token from the emailed link. Invoices sent before the
  // token existed have none, so `needsEmail` drives the recovery prompt
  // below rather than dead-ending a customer who is trying to pay us.
  const [token, setToken] = useState<string | null>(searchParams.get('token'));
  const [needsEmail, setNeedsEmail] = useState(false);
  const [emailTry, setEmailTry] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Admins (the ?print=1 view) and the signed-in customer whose invoice this
  // is are both allowed through without a token — the server checks the JWT.
  const authHeaders = (): Record<string, string> => {
    const jwt = getToken();
    return jwt ? { Authorization: `Bearer ${jwt}` } : {};
  };
  const withToken = (path: string) => (token ? `${path}?token=${encodeURIComponent(token)}` : path);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    fetch(withToken(`/api/invoices/public/${id}`), { headers: authHeaders() })
      .then(async (r) => {
        if (r.status === 403) {
          // Known invoice, wrong/absent credential — recoverable.
          const err = new Error('needs-email');
          (err as Error & { recoverable?: boolean }).recoverable = true;
          throw err;
        }
        if (!r.ok) throw new Error('Invoice not found');
        return r.json();
      })
      .then((data) => { if (!cancelled) { setInv(data); setNeedsEmail(false); } })
      .catch((e) => {
        if (cancelled) return;
        if ((e as Error & { recoverable?: boolean }).recoverable) setNeedsEmail(true);
        else setError(e?.message || 'Failed to load invoice');
      });
    return () => { cancelled = true; };
  }, [id, token]);

  // Trade the email the invoice was sent to for its token, then let the
  // effect above re-run and load the invoice.
  const verifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !emailTry.trim()) return;
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await fetch(`/api/invoices/public/${id}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailTry.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || 'Could not verify that email.');
      setToken(data.token);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Could not verify that email.');
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (!autoPrint || !inv) return;
    let cancelled = false;
    const imgs = Array.from(document.images).filter((im) => !im.complete);
    const waits = imgs.map((im) => new Promise<void>((resolve) => {
      im.addEventListener('load', () => resolve(), { once: true });
      im.addEventListener('error', () => resolve(), { once: true });
    }));
    // Don't hang forever on a slow CDN image — print after 4s regardless.
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 4000));
    Promise.race([Promise.all(waits), timeout]).then(() => {
      if (!cancelled) setTimeout(() => window.print(), 150);
    });
    return () => { cancelled = true; };
  }, [autoPrint, inv]);

  // Ask the server for a fresh Checkout session every time. Nothing about the
  // payment link is stored or reused, so this works whether the customer got
  // here from a week-old email, a bookmark, or by backing out of Stripe once.
  const startPayment = async () => {
    if (!id) return;
    setPaying(true);
    setPayError(null);
    try {
      const res = await fetch(withToken(`/api/invoices/public/${id}/create-checkout`), {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkoutUrl) {
        throw new Error(data.error || 'Could not start checkout. Please try again.');
      }
      window.location.href = data.checkoutUrl;
    } catch (e) {
      setPayError(e instanceof Error ? e.message : 'Could not start checkout.');
      setPaying(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center text-center px-4 bg-gray-50">
        <XCircle className="w-16 h-16 text-red-500 mb-4" />
        <h1 className="text-2xl font-bold text-gray-900">Invoice Not Found</h1>
        <p className="text-gray-500 mt-2">{error}</p>
      </div>
    );
  }
  // Older invoice emails carry no token, so confirm the recipient instead of
  // turning a customer who wants to pay away at the door.
  if (needsEmail) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <form
          onSubmit={verifyEmail}
          className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-gray-200 p-6 text-center"
        >
          <Mail className="w-12 h-12 text-orange-600 mx-auto mb-3" />
          <h1 className="text-xl font-bold text-gray-900">Confirm it&rsquo;s you</h1>
          <p className="text-gray-600 mt-2 text-sm">
            This invoice link is an older one. Enter the email address we sent the invoice to and
            we&rsquo;ll open it right up.
          </p>
          <input
            type="email"
            required
            autoComplete="email"
            value={emailTry}
            onChange={(e) => setEmailTry(e.target.value)}
            placeholder="you@example.com"
            aria-label="The email address this invoice was sent to"
            className="mt-4 w-full rounded-xl border border-gray-300 px-4 py-3 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600"
          />
          {verifyError && <p className="mt-3 text-sm text-red-600">{verifyError}</p>}
          <button
            type="submit"
            disabled={verifying}
            className="mt-4 w-full rounded-xl bg-orange-600 px-4 py-3 font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
          >
            {verifying ? 'Checking&hellip;' : 'View my invoice'}
          </button>
          <p className="mt-4 text-xs text-gray-600">
            Trouble getting in? Call us at (470) 622-1392 and we&rsquo;ll send a fresh link.
          </p>
        </form>
      </div>
    );
  }
  if (!inv) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <Loader2 className="w-8 h-8 animate-spin text-gray-500" />
      </div>
    );
  }

  const items = Array.isArray(inv.items) ? inv.items : (() => { try { return JSON.parse(String(inv.items || '[]')); } catch { return []; } })();
  const isPaid = inv.status === 'paid' || Number(inv.amount_due) <= 0;

  // Every print location of every attached mockup, flattened once so the
  // markup below is a single loop. Labels are prefixed only when there is
  // more than one mockup to tell apart.
  const mockupViews: Array<{ key: string; src: string; label: string }> = [];
  {
    const extras = inv.extra_mockups ?? [];
    const many = extras.length > 0;
    const add = (src: string | null | undefined, side: string, prefix: string) => {
      if (!src) return;
      mockupViews.push({ key: `${src}-${side}`, src, label: `${prefix}${side}`.trim() });
    };
    const p1 = many ? 'Mockup 1 · ' : '';
    add(inv.mockup_preview_url, 'Front', p1);
    add(inv.mockup_preview_url_back, 'Back', p1);
    add(inv.mockup_preview_url_sleeve, 'Right Sleeve', p1);
    add(inv.mockup_preview_url_sleeve_left, 'Left Sleeve', p1);
    extras.forEach((m, i) => {
      const prefix = `Mockup ${i + 2} · `;
      add(m?.front, 'Front', prefix);
      add(m?.back, 'Back', prefix);
      add(m?.sleeve, 'Right Sleeve', prefix);
      add(m?.sleeve_left, 'Left Sleeve', prefix);
    });
  }

  // Group identical design+color runs so a 27-row size breakdown reads as a
  // handful of summary lines with expandable size detail. Groups of one
  // render as plain rows.
  type Item = { description?: string; quantity?: number; unit_price?: number; total?: number; shipping_cost?: number; color?: string; size?: string };
  const groups: { key: string; description: string; color: string; items: Item[]; qty: number; total: number }[] = [];
  for (const it of items as Item[]) {
    const key = `${it.description || ''}|${it.color || ''}`;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { key, description: it.description || '—', color: it.color || '', items: [], qty: 0, total: 0 };
      groups.push(g);
    }
    g.items.push(it);
    g.qty += Number(it.quantity) || 1;
    g.total += lineTotal(it);
  }

  return (
    <div className="min-h-screen bg-gray-100 p-4 md:p-8 print:bg-white print:p-0">
      <div className="max-w-3xl mx-auto bg-white rounded-xl shadow p-8 print:shadow-none print:rounded-none">
        {/* Actions (hidden on print) */}
        <div className="flex items-center justify-between mb-6 print:hidden">
          <a href="/" className="text-sm text-gray-500 hover:text-gray-700">← Home</a>
          <button
            onClick={() => window.print()}
            className="flex items-center gap-2 bg-gray-900 hover:bg-gray-800 text-white px-4 py-2 rounded-lg text-sm font-medium"
          >
            <Printer className="w-4 h-4" /> Print
          </button>
        </div>

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-2">
          <div className="flex items-center gap-3">
            <img
              src="https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png"
              alt="TShirt Brothers"
              className="h-12 w-12 object-contain"
            />
            <div>
              <h1 className="text-2xl sm:text-3xl font-black text-gray-900 leading-tight">TSHIRT <span className="text-orange-600">BROTHERS</span></h1>
              <p className="text-xs text-gray-500">6010 Renaissance Parkway, Fairburn, GA 30213 · (470) 622-1392</p>
            </div>
          </div>
          <div className="text-left sm:text-right">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-wide">INVOICE</h2>
            <p className="text-sm text-gray-500">{inv.invoice_number}</p>
            {inv.quote_id != null && (
              <p className="text-sm text-gray-500">Order # TSB-{inv.quote_id}</p>
            )}
            {isPaid && (
              <span className="inline-flex items-center gap-1 mt-2 px-3 py-1 rounded-full bg-green-100 text-green-800 text-xs font-bold uppercase">
                <CheckCircle2 className="w-3 h-3" /> Paid
              </span>
            )}
          </div>
        </div>
        <div className="h-1 rounded-full bg-orange-600 mb-8" />

        {/* Bill to */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8 text-sm">
          <div>
            <p className="text-xs uppercase text-gray-400 font-semibold mb-1">Bill To</p>
            <p className="font-medium text-gray-900">{inv.customer_name}</p>
            {inv.customer_email && <p className="text-gray-600 break-all">{inv.customer_email}</p>}
            {inv.customer_phone && <p className="text-gray-600">{inv.customer_phone}</p>}
          </div>
          <div className="sm:text-right flex sm:block gap-8">
            <p className="text-xs uppercase text-gray-400 font-semibold mb-1">Date</p>
            <p className="text-gray-900">{new Date(inv.created_at).toLocaleDateString()}</p>
            {inv.due_date ? (
              <>
                <p className="text-xs uppercase text-gray-400 font-semibold mb-1 mt-2">Due</p>
                <p className="text-gray-900">{new Date(inv.due_date).toLocaleDateString()}</p>
              </>
            ) : !isPaid ? (
              <>
                <p className="text-xs uppercase text-gray-400 font-semibold mb-1 mt-2">Due</p>
                <p className="text-gray-900">{inv.payment_type === 'balance' ? 'On delivery' : 'Upon receipt'}</p>
              </>
            ) : null}
          </div>
        </div>

        {/* Approved mockups — every mockup, every print location. One flat
            list built up front: the extras loop used to be nested inside the
            back-image block AND repeated after it, so an invoice with a back
            print rendered its extras twice while one with no back rendered
            them once. */}
        {mockupViews.length > 0 && (
          <div className="mb-8 border border-gray-200 rounded-lg overflow-hidden bg-gray-50">
            <div className="px-4 py-2 text-xs uppercase text-gray-500 font-semibold border-b border-gray-200">
              {mockupViews.length > 1 ? 'Approved Mockups' : 'Approved Mockup'}
            </div>
            <div className={`p-3 bg-white grid gap-3 ${mockupViews.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
              {mockupViews.map((v) => (
                <div key={v.key} className="flex flex-col items-center">
                  <img src={v.src} alt={v.label || 'Mockup'} className="max-h-96 w-auto object-contain" />
                  {mockupViews.length > 1 && (
                    <span className="mt-1 text-[11px] uppercase tracking-wider text-gray-500">{v.label}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Items — grouped by design+color; size detail expands on tap and
            is always shown when printing. Cards on phones, table from sm. */}
        <div className="sm:hidden mb-8 border-t border-gray-200 divide-y divide-gray-100">
          {groups.map((g, gi) => {
            const single = g.items.length === 1;
            const it0 = g.items[0]!;
            const open = !!openGroups[g.key];
            return (
              <div key={g.key} className={`py-3 px-2 -mx-2 transition-colors hover:bg-orange-50/60 active:bg-orange-50 ${gi % 2 ? 'bg-gray-50' : ''}`}>
                <button
                  type="button"
                  onClick={() => !single && toggleGroup(g.key)}
                  className="w-full text-left"
                  disabled={single}
                >
                  <div className="flex justify-between gap-3">
                    <p className="text-sm font-medium text-gray-900 leading-snug">
                      {!single && <span className="text-gray-400 mr-1 print:hidden">{open ? '▾' : '▸'}</span>}
                      {g.description}
                    </p>
                    <p className="text-sm font-semibold text-gray-900 whitespace-nowrap">${fmt(g.total)}</p>
                  </div>
                  <p className="mt-1 text-xs text-gray-500">
                    {g.color && `${g.color} · `}
                    {single
                      ? `${it0.size ? `${it0.size} · ` : ''}${it0.quantity || 1} × $${fmt(it0.unit_price)}`
                      : `${g.qty} pieces · ${g.items.length} sizes${open ? '' : ' — tap for detail'}`}
                  </p>
                </button>
                {!single && (
                  <div className={`${open ? 'block' : 'hidden'} print:block mt-2 ml-3 border-l-2 border-gray-100 pl-3 space-y-1`}>
                    {g.items.map((it, j) => (
                      <p key={j} className="text-xs text-gray-500 flex justify-between">
                        <span>{it.size || '—'} · {it.quantity || 1} × ${fmt(it.unit_price)}</span>
                        <span>${fmt(lineTotal(it))}</span>
                      </p>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <table className="hidden sm:table w-full text-sm mb-8 border-t border-b border-gray-200">
          <thead>
            <tr className="text-xs uppercase text-gray-500">
              <th className="py-3 text-left font-semibold">Description</th>
              <th className="py-3 text-left font-semibold">Color</th>
              <th className="py-3 text-left font-semibold">Size</th>
              <th className="py-3 text-center font-semibold">Qty</th>
              <th className="py-3 text-right font-semibold">Unit</th>
              <th className="py-3 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {groups.map((g, gi) => {
              const single = g.items.length === 1;
              const it0 = g.items[0]!;
              const open = !!openGroups[g.key];
              const stripe = gi % 2 ? 'bg-gray-50' : '';
              if (single) {
                return (
                  <tr key={g.key} className={`${stripe} hover:bg-orange-50/60 transition-colors print:hover:bg-transparent`}>
                    <td className="py-3 text-gray-900">{g.description}</td>
                    <td className="py-3 text-gray-600">{g.color || '—'}</td>
                    <td className="py-3 text-gray-600">{it0.size || '—'}</td>
                    <td className="py-3 text-center text-gray-600">{it0.quantity || 1}</td>
                    <td className="py-3 text-right text-gray-600">${fmt(it0.unit_price)}</td>
                    <td className="py-3 text-right font-medium text-gray-900">${fmt(lineTotal(it0))}</td>
                  </tr>
                );
              }
              return [
                <tr key={g.key} onClick={() => toggleGroup(g.key)} className={`cursor-pointer hover:bg-orange-50/60 transition-colors print:hover:bg-transparent ${stripe}`}>
                  <td className="py-3 text-gray-900 font-medium">
                    <span className="text-gray-400 mr-1 print:hidden">{open ? '▾' : '▸'}</span>{g.description}
                  </td>
                  <td className="py-3 text-gray-600">{g.color || '—'}</td>
                  <td className="py-3 text-gray-500 text-xs">{g.items.length} sizes</td>
                  <td className="py-3 text-center text-gray-600">{g.qty}</td>
                  <td className="py-3 text-right text-gray-400 text-xs print:hidden">{open ? '' : 'view'}</td>
                  <td className="py-3 text-right font-medium text-gray-900">${fmt(g.total)}</td>
                </tr>,
                ...g.items.map((it, j) => (
                  <tr key={`${g.key}-${j}`} className={`${open ? '' : 'hidden'} print:table-row hover:bg-orange-50/50 transition-colors print:hover:bg-transparent ${gi % 2 ? 'bg-gray-100/70' : 'bg-gray-50/60'}`}>
                    <td className="py-1.5 pl-6 text-xs text-gray-400" colSpan={2}>↳</td>
                    <td className="py-1.5 text-xs text-gray-600">{it.size || '—'}</td>
                    <td className="py-1.5 text-center text-xs text-gray-600">{it.quantity || 1}</td>
                    <td className="py-1.5 text-right text-xs text-gray-600">${fmt(it.unit_price)}</td>
                    <td className="py-1.5 text-right text-xs text-gray-600">${fmt(lineTotal(it))}</td>
                  </tr>
                )),
              ];
            })}
          </tbody>
        </table>

        {/* Totals */}
        <div className="flex justify-end mb-6">
          <div className="w-full sm:w-64 space-y-1 text-sm">
            <div className="flex justify-between text-gray-600">
              <span>{inv.receipt?.taxIncluded ? 'Merchandise' : 'Subtotal'}</span>
              <span>${fmt(inv.receipt ? inv.receipt.merchandise : inv.subtotal)}</span>
            </div>
            {/* A quote-derived invoice carries its tax inside the line
                prices (invoices.tax is 0 by design), so the tax is backed
                out server-side rather than left off the page entirely. */}
            {Number(inv.receipt?.taxAmount ?? inv.tax) > 0 && (
              <div className="flex justify-between text-gray-600">
                <span>
                  Tax{inv.receipt?.taxRate ? ` (${inv.receipt.taxRate}%)` : ''}
                  {inv.receipt?.taxIncluded ? ' incl.' : ''}
                </span>
                <span>${fmt(inv.receipt?.taxAmount ?? inv.tax)}</span>
              </div>
            )}
            {Number(inv.shipping) > 0 && (
              <div className="flex justify-between text-gray-600">
                <span>Shipping</span><span>${fmt(inv.shipping)}</span>
              </div>
            )}
            {Number(inv.discount) > 0 && (
              <div className="flex justify-between text-gray-600">
                <span>Discount</span><span>−${fmt(inv.discount)}</span>
              </div>
            )}
            {/* The card surcharge sits with tax, above the total, so the
                one bold number here is the one on the card statement. */}
            {inv.receipt?.hasFees && (
              <div className="flex justify-between text-gray-600">
                <span>Card processing fee ({inv.receipt.cardFeePct}%)</span>
                <span>${fmt(inv.receipt.totalFees)}</span>
              </div>
            )}
            <div className="flex justify-between pt-2 border-t border-gray-200 text-base font-bold text-gray-900">
              <span>Invoice Total</span><span>${fmt(inv.receipt?.grandTotal ?? inv.total)}</span>
            </div>
            {Number(inv.receipt?.paidWithFees ?? inv.amount_paid) > 0 && (
              <div className="flex justify-between text-green-700 font-semibold">
                <span>Paid</span><span>−${fmt(inv.receipt?.paidWithFees ?? inv.amount_paid)}</span>
              </div>
            )}
            <div className="flex justify-between pt-2 border-t-2 border-gray-900 text-lg font-bold">
              <span>Balance</span>
              <span className={Number(inv.amount_due) <= 0 ? 'text-green-700' : 'text-gray-900'}>${fmt(inv.receipt?.balance ?? inv.amount_due)}</span>
            </div>
            {/* What the Pay button will charge, when that is less than the
                balance (a deposit). Read next to "Balance" it answers the
                question the customer actually has: how much right now? */}
            {!isPaid && inv.amount_due_now != null && Number(inv.amount_due_now) > 0 && Number(inv.amount_due_now) < Number(inv.amount_due) - 0.005 && (
              <div className="flex justify-between text-base font-bold text-orange-600">
                <span>Due now ({Number(inv.deposit_percent)}% deposit)</span>
                <span>${fmt(inv.amount_due_now)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Pay Now — the invoice's own payment affordance. Before this existed
            the only way to pay was the link in the emailed copy, which died
            with its Stripe session 24h after the invoice was sent. */}
        {!isPaid && (
          <div className="mt-6 print:hidden">
            <button
              onClick={startPayment}
              disabled={paying}
              className="w-full flex items-center justify-center gap-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-60 disabled:cursor-not-allowed text-white px-6 py-4 rounded-lg font-bold text-base transition-colors"
            >
              <CreditCard className="w-5 h-5" />
              {paying
                ? 'Opening secure checkout…'
                : `Pay $${fmt(inv.amount_due_now ?? inv.amount_due)} Now`}
            </button>
            {Number(inv.card_fee_now ?? 0) > 0 && (
              <p className="text-center text-xs text-gray-500 mt-2">
                A 3% card processing fee (${fmt(inv.card_fee_now ?? 0)}) is added at checkout for
                online card payments — total charged: $
                {fmt(Number(inv.amount_due_now ?? inv.amount_due) + Number(inv.card_fee_now ?? 0))}.
                Paying by cash or check? No fee — contact us to arrange it.
              </p>
            )}
            {inv.payment_type === 'deposit' && (
              <p className="text-center text-xs text-gray-500 mt-2">
                This is the {Number(inv.deposit_percent)}% deposit, due upon receipt. The balance of $
                {fmt(Number(inv.total) - Number(inv.amount_due_now ?? 0))} is due on delivery.
              </p>
            )}
            {inv.payment_type === 'balance' && (
              <p className="text-center text-xs text-gray-500 mt-2">
                Remaining balance — due on delivery.
              </p>
            )}
            {payError && (
              <p className="text-center text-sm text-red-600 mt-2">{payError}</p>
            )}
            <p className="text-center text-xs text-gray-400 mt-2">
              Secure payment processed by Stripe.
            </p>
          </div>
        )}

        {/* Payment history. One line per payment showing the gross that hit
            the card, so the entries add up to the Paid figure above; the fee
            itself is a total line now rather than a per-payment breakdown. */}
        {(inv.receipt?.payments?.length ?? 0) > 0 ? (
          <div className="mt-6 text-sm border-t border-gray-100 pt-4">
            <p className="text-xs uppercase font-semibold text-gray-400 mb-2">Payments received</p>
            <ul className="space-y-3">
              {inv.receipt!.payments.map((p, i) => (
                <li key={i} className="text-gray-700">
                  <div className="flex justify-between font-medium">
                    <span>{p.label}</span>
                    <span className="text-green-700">${fmt(p.charged)}</span>
                  </div>
                  {/* Everything needed to match this to a line on a bank
                      statement: credit vs debit, wallet, when it cleared,
                      and the charge id to quote if it has to be traced. */}
                  <div className="text-xs text-gray-500">
                    {[
                      p.detail,
                      p.date
                        ? new Date(p.date).toLocaleString(undefined, {
                          year: 'numeric', month: 'short', day: 'numeric',
                          hour: 'numeric', minute: '2-digit',
                        })
                        : null,
                    ].filter(Boolean).join(' · ')}
                  </div>
                  {p.fee != null && (
                    <div className="text-xs text-gray-500">
                      Includes ${fmt(p.fee)} card processing fee
                    </div>
                  )}
                  {p.reference && (
                    <div className="text-[11px] text-gray-400 break-all">Ref {p.reference}</div>
                  )}
                </li>
              ))}
            </ul>
            {inv.receipt!.hasFees && (
              <p className="text-xs text-gray-500 mt-2">
                The {inv.receipt!.cardFeePct}% card processing fee applies to online card payments
                only — cash and check payments carry no fee.
              </p>
            )}
          </div>
        ) : Array.isArray(inv.payments) && inv.payments.length > 0 ? (
          <div className="mt-6 text-sm border-t border-gray-100 pt-4">
            <p className="text-xs uppercase font-semibold text-gray-400 mb-2">Payments received</p>
            <ul className="space-y-1">
              {inv.payments.map((p, i) => (
                <li key={i} className="flex justify-between text-gray-700">
                  <span>{p.date ? new Date(p.date).toLocaleDateString() : ''}{p.method ? ` · ${String(p.method).replace(/^stripe$/i, 'card')}` : ''}</span>
                  <span className="font-medium text-green-700">${fmt(p.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-6 flex flex-wrap justify-center gap-3 print:hidden">
          <a
            // Server-built, token included — an admin arriving via ?print=1
            // has no token in the URL to borrow, and the anchor cannot send
            // their session header.
            href={inv.pdf_url || `/api/invoices/${inv.id}/pdf${token ? `?token=${encodeURIComponent(token)}` : ''}`}
            target="_blank"
            rel="noopener"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            <Download className="w-4 h-4" /> {isPaid ? 'Download receipt (PDF)' : 'Download PDF'}
          </a>
        </div>

        {inv.notes && (
          <div className="text-xs text-gray-500 border-t border-gray-100 pt-4">
            <p className="uppercase font-semibold text-gray-400 mb-1">Notes</p>
            <p className="whitespace-pre-line leading-relaxed">{inv.notes}</p>
          </div>
        )}

        <p className="text-center text-xs text-gray-400 mt-8">Thank you for your business!</p>
      </div>
    </div>
  );
}
