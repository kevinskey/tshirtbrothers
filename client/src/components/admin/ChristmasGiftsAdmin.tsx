import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Gift, Loader2, Search, Download, Check, Undo2, Trash2, Mailbox, UserCheck, Copy,
} from 'lucide-react';
import {
  fetchGiftSignups, updateGiftSignup, deleteGiftSignup, downloadGiftSignupsCsv,
  type GiftSignup,
} from '@/lib/api';

// The 2026 customer Christmas gift list. People sign up at /christmas-gift;
// this is where Doc works the list: see who's in, copy an address onto a
// label, mark it shipped. "Shipped" is a hand action — nothing here buys
// postage, because these go out as a batch at the post office, not per-order
// through EasyPost.
//
// PO boxes are flagged because they can only go USPS — a UPS/FedEx label to
// a PO box is money thrown away.

const STATUS_TABS = [
  { key: 'new', label: 'To mail' },
  { key: 'shipped', label: 'Mailed' },
  { key: 'skipped', label: 'Skipped' },
  { key: '', label: 'All' },
] as const;

export default function ChristmasGiftsAdmin() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>('new');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const listQ = useQuery({
    queryKey: ['admin', 'gift-signups', status, search],
    queryFn: () => fetchGiftSignups({ status: status || undefined, search: search || undefined }),
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin', 'gift-signups'] });

  const patch = useMutation({
    mutationFn: ({ id, ...data }: { id: number } & Parameters<typeof updateGiftSignup>[1]) =>
      updateGiftSignup(id, data),
    onSuccess: () => { setError(null); invalidate(); },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: deleteGiftSignup,
    onSuccess: invalidate,
    onError: (e: Error) => setError(e.message),
  });

  const rows = useMemo(() => listQ.data?.signups ?? [], [listQ.data]);
  const counts = listQ.data?.counts ?? {};
  const poBoxCount = rows.filter((r) => r.is_po_box).length;

  const addressBlock = (r: GiftSignup) => [
    r.name,
    r.address_line1,
    r.address_line2,
    `${r.city}, ${r.state} ${r.zip}`,
  ].filter(Boolean).join('\n');

  async function copyAddress(r: GiftSignup) {
    try {
      await navigator.clipboard.writeText(addressBlock(r));
      setCopiedId(r.id);
      window.setTimeout(() => setCopiedId((c) => (c === r.id ? null : c)), 1500);
    } catch {
      setError('Clipboard blocked by the browser — select the address and copy it by hand.');
    }
  }

  async function exportCsv() {
    try {
      const blob = await downloadGiftSignupsCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'christmas-gift-list.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header + counts */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
            <Gift className="h-6 w-6 text-green-600" /> Christmas Gifts
          </h2>
          <p className="mt-1 text-sm text-gray-500">
            Addresses collected at{' '}
            <a href="/christmas-gift" target="_blank" rel="noreferrer" className="text-orange-600 underline">
              tshirtbrothers.com/christmas-gift
            </a>
            {' '}· mail by Dec 10
          </p>
        </div>
        <button
          onClick={exportCsv}
          className="inline-flex items-center gap-2 rounded-lg border-2 border-gray-300 px-4 py-2 text-sm font-bold text-gray-700 hover:border-gray-400"
        >
          <Download className="h-4 w-4" /> Export CSV
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'To mail', value: counts.new ?? 0, tone: 'text-orange-600' },
          { label: 'Mailed', value: counts.shipped ?? 0, tone: 'text-green-600' },
          { label: 'Skipped', value: counts.skipped ?? 0, tone: 'text-gray-500' },
          { label: 'PO boxes (USPS only)', value: poBoxCount, tone: 'text-blue-600' },
        ].map((c) => (
          <div key={c.label} className="rounded-xl border border-gray-200 bg-white p-4">
            <div className={`text-2xl font-black ${c.tone}`}>{c.value}</div>
            <div className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
              {c.label}
            </div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {STATUS_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setStatus(t.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-bold ${
              status === t.key
                ? 'bg-gray-900 text-white'
                : 'border border-gray-300 text-gray-700 hover:border-gray-400'
            }`}
          >
            {t.label}
          </button>
        ))}
        <div className="relative ml-auto">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, email, city, ZIP"
            className="rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-orange-500 focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{error}</p>
      )}

      {/* List */}
      {listQ.isLoading ? (
        <div className="flex items-center gap-2 p-8 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading the list…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-gray-300 p-10 text-center text-gray-500">
          {status === 'new'
            ? 'Nobody waiting on a gift right now.'
            : 'Nothing here yet.'}
        </div>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-gray-200 bg-white p-4 sm:flex sm:items-start sm:justify-between sm:gap-6"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-gray-900">{r.name}</span>
                  {r.is_po_box && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">
                      <Mailbox className="h-3 w-3" /> PO box · USPS only
                    </span>
                  )}
                  {r.has_account && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-bold text-gray-600">
                      <UserCheck className="h-3 w-3" /> Account
                    </span>
                  )}
                  {r.paid_orders > 0 && (
                    <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-bold text-green-700">
                      {r.paid_orders} paid order{r.paid_orders === 1 ? '' : 's'}
                    </span>
                  )}
                  {r.status === 'shipped' && (
                    <span className="rounded-full bg-green-600 px-2 py-0.5 text-xs font-bold text-white">
                      Mailed{r.shipped_at ? ` ${new Date(r.shipped_at).toLocaleDateString()}` : ''}
                    </span>
                  )}
                  {r.status === 'skipped' && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs font-bold text-gray-600">
                      Skipped
                    </span>
                  )}
                </div>

                <address className="mt-2 whitespace-pre-line text-sm not-italic leading-snug text-gray-700">
                  {addressBlock(r)}
                </address>

                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                  <span>{r.email}</span>
                  {r.phone && <span>{r.phone}</span>}
                  {r.shirt_size && <span>Size {r.shirt_size}</span>}
                  <span>Signed up {new Date(r.created_at).toLocaleDateString()}</span>
                  {r.tracking_code && <span>Tracking {r.tracking_code}</span>}
                </div>
                {r.notes && (
                  <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    {r.notes}
                  </p>
                )}
              </div>

              <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2 sm:mt-0">
                <button
                  onClick={() => copyAddress(r)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-bold text-gray-700 hover:border-gray-400"
                >
                  <Copy className="h-4 w-4" /> {copiedId === r.id ? 'Copied' : 'Copy address'}
                </button>
                {r.status === 'shipped' ? (
                  <button
                    onClick={() => patch.mutate({ id: r.id, status: 'new' })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-bold text-gray-700 hover:border-gray-400"
                  >
                    <Undo2 className="h-4 w-4" /> Not mailed
                  </button>
                ) : (
                  <button
                    onClick={() => patch.mutate({ id: r.id, status: 'shipped' })}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-green-700"
                  >
                    <Check className="h-4 w-4" /> Mark mailed
                  </button>
                )}
                {r.status !== 'skipped' && (
                  <button
                    onClick={() => patch.mutate({ id: r.id, status: 'skipped' })}
                    className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-bold text-gray-500 hover:border-gray-400"
                  >
                    Skip
                  </button>
                )}
                <button
                  onClick={() => {
                    if (window.confirm(`Delete ${r.name}'s gift signup? This removes their address from the gift list.`)) {
                      remove.mutate(r.id);
                    }
                  }}
                  className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"
                  title="Delete signup"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
