// The 2027 keychain — type a name and a link, see it, print it.
//
// The printer is on the shop Wi-Fi, so this page can't talk to it. It queues
// the print through /api/admin/keychain-printer; a helper on the shop Mac
// picks it up, builds the model, and sends it to the printer. The status
// strip at the top says whether that Mac and the printer are ready.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Printer, Loader2, KeyRound, CheckCircle2, AlertTriangle, XCircle, Download } from 'lucide-react';
import {
  fetchKeychainQr, fetchKeychainPrinter, printKeychain, cancelKeychainJob, linkKeychainPrinter, downloadKeychainFile,
  fetchKeychainOrders, setKeychainOrderStatus, fetchKeychainCoupon, saveKeychainCoupon,
  type KeychainJob, type KeychainPrinterLink, type KeychainOrder,
} from '@/lib/api';
import { STYLES, filamentPlan, useKeychainDesign, KeychainStage, KeychainFields } from '@/components/keychain/KeychainDesigner';

const NAVY = '#1f2a44';   // TSB navy, as on the Christmas gift page

const STATUS: Record<KeychainJob['status'], { label: string; cls: string }> = {
  queued:    { label: 'Waiting for its helper',  cls: 'bg-amber-100 text-amber-800' },
  building:  { label: 'Building',                 cls: 'bg-blue-100 text-blue-800' },
  printing:  { label: 'Printing',                 cls: 'bg-blue-100 text-blue-800' },
  done:      { label: 'Printed',                  cls: 'bg-green-100 text-green-800' },
  failed:    { label: 'Failed',                   cls: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled',                cls: 'bg-gray-100 text-gray-600' },
  expired:   { label: 'Not printed',              cls: 'bg-gray-100 text-gray-600' },
};

function readiness(link: KeychainPrinterLink | null): { ok: boolean; short: string; title: string; body: string } {
  if (!link) return { ok: false, short: 'Checking…', title: 'Checking the printer…', body: '' };
  const name = link.label || 'printer';
  // "helper", not "shop Mac": the printers are on different networks, each
  // with its own machine running the agent.
  if (!link.linked) return { ok: false, short: 'Not linked', title: `No helper is linked to the ${name} yet`, body: 'Link its helper below before printing.' };
  if (!link.online) return { ok: false, short: 'Helper offline', title: `The helper for the ${name} is not connected`, body: 'It has to be awake and on the same network as that printer.' };
  if (!link.printer?.reachable) return { ok: false, short: 'Printer off', title: `That helper cannot reach the ${name}`, body: 'Check that the printer is switched on.' };
  if (link.printer.busy) return { ok: false, short: link.printer.progress != null ? `Busy ${link.printer.progress}%` : 'Busy', title: `The ${name} is busy`, body: link.printer.progress != null ? `Current print is ${link.printer.progress}% done.` : '' };
  return { ok: true, short: 'Ready', title: `${name} ready`, body: 'Its helper is connected and the printer is free.' };
}

export default function KeychainPrinterPage() {
  const d = useKeychainDesign(fetchKeychainQr);
  const { cleanName, qrText, colors, style, styleInfo, thin, designOk, sameTopFace } = d;
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  // A "Save file" job we are waiting on; its zip downloads by itself once the shop Mac has built it.
  const [awaitingFile, setAwaitingFile] = useState<number | null>(null);
  const downloaded = useRef<Set<number>>(new Set());
  const [printers, setPrinters] = useState<KeychainPrinterLink[]>([]);
  // Which printer the next job goes to. Null until the first load tells us
  // what exists; it then sticks to whatever was chosen.
  const [printerSlug, setPrinterSlug] = useState<string | null>(null);
  const [jobs, setJobs] = useState<KeychainJob[]>([]);
  const [orders, setOrders] = useState<KeychainOrder[]>([]);
  const [couponCode, setCouponCode] = useState('');
  const [savedCoupon, setSavedCoupon] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState('');
  const [showLink, setShowLink] = useState(false);

  // What happens at the printer, in order. The key starts in its own colour,
  // stops for the tap sticker, then for the lettering colour.
  const plan = thin
    ? { start: colors.face, changes: colors.top === colors.face ? [] : [colors.top] }
    : filamentPlan(colors);
  const stops = (thin ? 1 : 0) + plan.changes.length;
  const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', then ')}, then ${items[items.length - 1]}`);

  const load = useCallback(async () => {
    try {
      const data = await fetchKeychainPrinter();
      const list = data.printers ?? (data.link ? [data.link] : []);
      setPrinters(list);
      // First load picks a sensible default: one that is ready, else one with
      // a Mac paired, else the first. After that the choice is the operator's.
      setPrinterSlug((cur) => {
        if (cur && list.some((p) => p.slug === cur)) return cur;
        return (list.find((p) => readiness(p).ok) ?? list.find((p) => p.linked) ?? list[0])?.slug ?? null;
      });
      setJobs(data.jobs); setLoadError(null);
      void fetchKeychainOrders().then((o) => setOrders(o.orders)).catch(() => {});
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(t);
  }, [load]);


  const link = printers.find((p) => p.slug === printerSlug) ?? null;
  const ready = readiness(link);
  // An unclaimed job could still land on either printer, so it counts as
  // active here regardless of which one is selected.
  const active = jobs.find((j) => j.mode !== 'file'
    && (j.status === 'queued' || j.status === 'building' || j.status === 'printing')
    && (j.printer_slug == null || j.printer_slug === printerSlug));

  const canSave = designOk && !!link?.online && !saving && awaitingFile == null;
  const canPrint = ready.ok && !active && designOk && confirmed && !sending;

  async function onPrint() {
    setSending(true);
    try {
      await printKeychain({ name: cleanName, qrText: qrText.trim(), colors, confirmed, style, printer: printerSlug ?? undefined });
      toast.success(`Sent to the ${link?.label ?? 'printer'}. Its Mac will start the print in about a minute.`);
      setConfirmed(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not send the print');
    } finally {
      setSending(false);
    }
  }

  async function onDownload(id: number) {
    try { await downloadKeychainFile(id); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Download failed'); }
  }

  async function onSave() {
    setSaving(true);
    try {
      const { job } = await printKeychain({ name: cleanName, qrText: qrText.trim(), colors, confirmed: false, mode: 'file', style, printer: printerSlug ?? undefined });
      setAwaitingFile(job.id);
      toast.success(`Building the file on the ${link?.label ?? 'printer'}’s helper. It will download in a few seconds.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not build the file');
    } finally {
      setSaving(false);
    }
  }

  // The file we asked for: download it once it is ready, or stop waiting if it failed.
  useEffect(() => {
    if (awaitingFile == null) return;
    const job = jobs.find((j) => j.id === awaitingFile);
    if (!job) return;
    if (job.has_file && job.status === 'done') {
      setAwaitingFile(null);
      if (!downloaded.current.has(job.id)) { downloaded.current.add(job.id); void onDownload(job.id); }
    } else if (job.status === 'failed' || job.status === 'expired' || job.status === 'cancelled') {
      setAwaitingFile(null);
      toast.error(job.detail ?? 'The file could not be built.');
    }
  }, [jobs, awaitingFile]);

  async function onCancel(id: number) {
    try { await cancelKeychainJob(id); toast.success('Cancelled'); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Could not cancel'); }
    await load();
  }

  useEffect(() => {
    fetchKeychainCoupon().then((c) => { setCouponCode(c.code); setSavedCoupon(c.code); }).catch(() => {});
  }, []);

  async function onSaveCoupon() {
    try {
      const c = await saveKeychainCoupon(couponCode);
      setCouponCode(c.code); setSavedCoupon(c.code);
      toast.success(c.code ? 'Coupon code saved.' : 'Coupon code turned off.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save the code');
    }
  }

  // Put a customer's order into the designer, ready to print.
  function onLoadOrder(o: KeychainOrder) {
    d.load({ name: o.name, qrText: o.qr_text, style: o.style, colors: o.colors });
    setConfirmed(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast.success(`Loaded order #${o.id}. Check the preview, then print.`);
  }

  async function onOrderStatus(id: number, status: 'paid' | 'done' | 'cancelled') {
    try { await setKeychainOrderStatus(id, status); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Could not update the order'); }
    await load();
  }

  async function onLink() {
    try {
      const r = await linkKeychainPrinter(pairingCode, printerSlug ?? undefined);
      toast.success(`Linked to the ${r.printer}. It will show as connected within a few seconds.`);
      setPairingCode(''); setShowLink(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not link');
    }
  }

  return (
    <div className="min-h-screen bg-[#f7f1e8]">
      {/* Hero — the TShirt Brothers look: navy, logo, heavy headline, orange accents. */}
      <header style={{ backgroundColor: NAVY }} className="border-t-4 border-orange-500">
        <div className="max-w-5xl mx-auto px-4 pt-4 pb-7 sm:pb-9">
          <div className="flex items-center justify-between gap-2">
            <Link to="/admin" className="inline-flex items-center gap-1.5 text-sm text-gray-300 hover:text-white">
              <ArrowLeft className="w-4 h-4" /> Admin
            </Link>
            {/* Printer status, kept small in the corner; tap it for the details and to link a Mac. */}
            <button onClick={() => setShowLink((v) => !v)} aria-expanded={showLink} title={ready.title}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${ready.ok ? 'bg-green-400/15 text-green-300 ring-1 ring-green-400/40' : 'bg-orange-400/15 text-orange-300 ring-1 ring-orange-400/40'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${ready.ok ? 'bg-green-400' : 'bg-orange-400'}`} />
              {ready.short}
            </button>
          </div>
          <div className="mt-5 flex items-center gap-4">
            <img src="https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png" alt="TShirt Brothers"
              className="h-14 w-14 sm:h-16 sm:w-16 object-contain shrink-0" />
            <div>
              <p className="font-black uppercase tracking-[0.25em] text-orange-400 text-[11px] sm:text-xs">TShirt Brothers</p>
              <h1 className="font-black text-3xl sm:text-5xl leading-none text-white" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
                2027 <span className="text-orange-400">Thank You</span> Gift
              </h1>
            </div>
          </div>
          <p className="mt-3 text-sm sm:text-base text-gray-300 max-w-2xl">
            A keychain made for each customer. Pick a design, set their name, QR code and colours, then send it to the 3D printer.
          </p>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 py-6">
        {loadError && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{loadError}</div>
        )}

        {showLink && (
          <div className="mb-6 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex items-start gap-2 mb-3 pb-3 border-b border-gray-100">
              {ready.ok ? <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5" /> : <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5" />}
              <div>
                <div className="text-sm font-semibold text-gray-900">{ready.title}</div>
                {ready.body && <div className="text-sm text-gray-600">{ready.body}</div>}
              </div>
            </div>
            <div className="text-sm font-semibold text-gray-900 mb-1 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" /> {link?.linked ? 'Re-link' : 'Link'} the helper for the {link?.label ?? 'printer'}
            </div>
            <p className="text-sm text-gray-600 mb-3">
              On a machine on the same network as that printer, run{' '}
              <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">~/3dprints/keychain-agent/agent.py pair</code>{' '}
              in Terminal and paste the code it prints here. Which printer it links to is whichever one is selected
              above &mdash; the helper never names a printer, so it needs no changes to pair.
            </p>
            <p className="text-sm text-gray-600 mb-3">
              Each printer needs its own helper with its <strong>own key</strong>, which is automatic on a separate
              machine. They do not have to share a network with each other or with this site. Copying a helper folder
              between machines copies its key too, and the same code cannot be linked twice &mdash; delete the copied
              key and pair again if that happens. Linking again replaces whatever was paired to the {link?.label ?? 'printer'}.
            </p>
            <div className="flex gap-2">
              <input value={pairingCode} onChange={(e) => setPairingCode(e.target.value)} placeholder="Pairing code"
                className="flex-1 border border-gray-300 rounded-md px-3 py-2 text-sm font-mono" />
              <button onClick={() => void onLink()} disabled={!pairingCode.trim()}
                className="px-4 py-2 rounded-md bg-black text-white text-sm font-semibold disabled:opacity-40">Link</button>
            </div>
          </div>
        )}

        <div className="grid lg:grid-cols-5 gap-6">
          {/* The preview stays on screen while the options scroll: pinned to the
              top on a phone, beside the options on a wide screen. */}
          <div className="lg:col-span-3 sticky top-0 z-10 self-start -mx-4 px-4 py-2 bg-[#f7f1e8] lg:mx-0 lg:px-0 lg:py-0 lg:top-4 lg:bg-transparent">
            <KeychainStage d={d} />
          </div>

          <div className="lg:col-span-2 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5 space-y-5 shadow-sm">
            {/* Which printer. Hidden when there is only one, so the common
                single-printer case looks exactly as it did. */}
            {printers.length > 1 && (
              <div>
                <div className="text-xs font-black uppercase tracking-widest text-[#1f2a44] mb-1.5">Printer</div>
                <div className="grid grid-cols-2 gap-2">
                  {printers.map((p) => {
                    const r = readiness(p);
                    const on = p.slug === printerSlug;
                    return (
                      <button key={p.slug} onClick={() => { setPrinterSlug(p.slug); setConfirmed(false); }}
                        title={r.title}
                        className={`rounded-xl border-2 px-3 py-2 text-left transition ${on ? 'border-orange-500 bg-orange-50' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                        <div className="text-sm font-black text-[#1f2a44] leading-tight">{p.label}</div>
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-gray-600">
                          <span className={`w-1.5 h-1.5 rounded-full ${r.ok ? 'bg-green-500' : 'bg-orange-400'}`} />
                          {r.short}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <KeychainFields d={d} onTouched={() => setConfirmed(false)} />

            <div className="rounded-xl bg-orange-50 border border-orange-200 p-3 text-xs text-gray-700">
              <div className="font-semibold text-gray-900 mb-1">This print needs you at the printer</div>
              {stops === 0
                ? `It prints start to finish in ${plan.start}, with no filament changes. About ${styleInfo.minutes} minutes.`
                : thin
                  ? `It starts in ${plan.start} and pauses a few minutes in: drop a 25 mm tap sticker into the round pocket, sticky side down, and press resume (no sticker? just resume).${plan.changes.length ? ` It pauses once more near the end to change to ${plan.changes[0]}.` : ''} About ${styleInfo.minutes} minutes of printing, plus the stops.`
                  : `It starts in ${plan.start}, then pauses ${plan.changes.length === 1 ? 'once' : plan.changes.length === 2 ? 'twice' : 'three times'} for a filament change: ${list(plan.changes)}. Load the colour and press resume on the printer each time. About ${styleInfo.minutes} minutes of printing, plus the changes.`}
            </div>

            <label className="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
              <span>The print bed is clear and {plan.start} filament is loaded.</span>
            </label>

            <button onClick={() => void onPrint()} disabled={!canPrint}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-lg font-black transition disabled:opacity-40 disabled:hover:bg-orange-500">
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} Print keychain
            </button>
            <button onClick={() => void onSave()} disabled={!canSave}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl border-2 border-[#1f2a44] bg-white hover:bg-gray-50 text-[#1f2a44] font-black transition disabled:opacity-40">
              {saving || awaitingFile != null ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Save file
            </button>
            <div className="text-xs text-gray-500">
              Save file downloads a zip without printing: the print-ready file for the {link?.label ?? 'printer'}, a colour 3MF and the STL{thin ? '' : 's'}.
              {link && !link.online && ' It needs that printer’s Mac connected, because that is where the file is built.'}
            </div>
            {!canPrint && !sending && (
              <div className="text-xs text-gray-500">
                {active ? 'A keychain is already on its way to the printer.'
                  : !ready.ok ? ready.title + '.'
                  : sameTopFace ? 'Pick two different colours for the numbers and the face.'
                  : !designOk ? 'Fix the name and QR code above.'
                  : 'Tick the box once the bed is clear.'}
              </div>
            )}
          </div>
        </div>

        <h2 className="mt-8 mb-2 text-xs font-black uppercase tracking-widest text-[#1f2a44]">
          Customer orders{orders.some((o) => o.status === 'paid') && ` · ${orders.filter((o) => o.status === 'paid').length} to make`}
        </h2>
        <div className="rounded-2xl border border-gray-200 bg-white divide-y divide-gray-100 shadow-sm overflow-hidden">
          {orders.length === 0 && <div className="px-4 py-6 text-sm text-gray-500">No orders from the store yet. Customers order at /thank-you-gift.</div>}
          {orders.map((o) => (
            <div key={o.id} className={`px-4 py-3 flex flex-wrap items-center gap-3 ${o.status === 'paid' ? '' : 'opacity-60'}`}>
              <div className="flex-1 min-w-[220px]">
                <div className="text-sm font-semibold text-gray-900">
                  #{o.id} &middot; {o.qty} &times; {o.name}
                  <span className="font-normal text-gray-500"> &middot; {STYLES.find((s) => s.key === o.style)?.label} &middot; {o.version === 'airtag' ? 'AirTag' : 'tap tag'}</span>
                </div>
                <div className="text-xs text-gray-500 break-all">{o.qr_text}</div>
                <div className="text-xs text-gray-600 mt-0.5">
                  {o.customer_name ? `${o.customer_name}, ` : ''}{o.customer_email} &middot;{' '}
                  {o.delivery === 'pickup' ? 'Pickup'
                    : `Mail to ${[o.shipping_address?.line1, o.shipping_address?.line2, o.shipping_address?.city, o.shipping_address?.state, o.shipping_address?.postal_code].filter(Boolean).join(', ')}`}
                  {' '}&middot; {o.free_units + (o.coupon_units ?? 0) > 0 ? `${o.free_units + (o.coupon_units ?? 0)} free${o.coupon_units ? ' (code)' : ''}, ` : ''}${(o.total_cents / 100).toFixed(2)} paid
                </div>
              </div>
              <div className="text-xs text-gray-500">{new Date(o.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
              <span className={`text-xs font-semibold px-2 py-1 rounded-full ${o.status === 'paid' ? 'bg-amber-100 text-amber-800' : o.status === 'done' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>
                {o.status === 'paid' ? 'To make' : o.status === 'done' ? 'Done' : 'Cancelled'}
              </span>
              <button onClick={() => onLoadOrder(o)} className="text-xs font-semibold text-orange-600 hover:text-orange-800">Load design</button>
              {o.status === 'paid'
                ? <button onClick={() => void onOrderStatus(o.id, 'done')} className="text-xs text-gray-700 hover:text-black">Mark done</button>
                : <button onClick={() => void onOrderStatus(o.id, 'paid')} className="text-xs text-gray-500 hover:text-black">Reopen</button>}
            </div>
          ))}
        </div>

        <h2 className="mt-8 mb-2 text-xs font-black uppercase tracking-widest text-[#1f2a44]">Coupon code</h2>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex gap-2 max-w-md">
            <input value={couponCode} onChange={(e) => setCouponCode(e.target.value)} placeholder="No code set" autoCapitalize="none" spellCheck={false}
              className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono" />
            <button onClick={() => void onSaveCoupon()} disabled={savedCoupon === null || couponCode.trim().toLowerCase() === savedCoupon}
              className="px-4 py-2 rounded-lg bg-black text-white text-sm font-semibold disabled:opacity-40">Save</button>
          </div>
          <p className="mt-2 text-xs text-gray-500">
            Private: it is not shown anywhere on the site. A signed-in customer can use it once, for one free tap keychain.
            Signed in as an admin, it makes the whole order free, as many times as you like. Clear it and save to turn it off.
          </p>
        </div>

        <h2 className="mt-8 mb-2 text-xs font-black uppercase tracking-widest text-[#1f2a44]">Recent prints</h2>
        <div className="rounded-2xl border border-gray-200 bg-white divide-y divide-gray-100 shadow-sm overflow-hidden">
          {jobs.length === 0 && <div className="px-4 py-6 text-sm text-gray-500">Nothing printed from here yet.</div>}
          {jobs.map((j) => (
            <div key={j.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[200px]">
                <div className="text-sm font-semibold text-gray-900">
                  {j.name}
                  {j.style !== '2027' && <span className="font-normal text-gray-500"> &middot; {STYLES.find((s) => s.key === j.style)?.label}</span>}
                  {/* Only worth showing once there is more than one printer to confuse it with. */}
                  {printers.length > 1 && j.printer_slug && (
                    <span className="font-normal text-gray-500"> &middot; {printers.find((p) => p.slug === j.printer_slug)?.label ?? j.printer_slug}</span>
                  )}
                </div>
                <div className="text-xs text-gray-500 break-all">{j.qr_text}</div>
                {j.detail && <div className="text-xs text-gray-600 mt-0.5">{j.detail}</div>}
              </div>
              <div className="text-xs text-gray-500">{new Date(j.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
              <span className={`text-xs font-semibold px-2 py-1 rounded-full ${STATUS[j.status].cls}`}>
                {j.mode === 'file' && j.status === 'done' ? 'File ready' : STATUS[j.status].label}{j.status === 'printing' && j.progress != null ? ` ${j.progress}%` : ''}
              </span>
              {j.has_file && (
                <button onClick={() => void onDownload(j.id)} className="text-xs text-gray-700 hover:text-black inline-flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> File
                </button>
              )}
              {j.status === 'queued' && (
                <button onClick={() => void onCancel(j.id)} className="text-xs text-red-600 hover:text-red-800 inline-flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" /> Cancel
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
