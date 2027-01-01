// The 2027 keychain — type a name and a link, see it, print it.
//
// The printer is on the shop Wi-Fi, so this page can't talk to it. It queues
// the print through /api/admin/keychain-printer; a helper on the shop Mac
// picks it up, builds the model, and sends it to the printer. The status
// strip at the top says whether that Mac and the printer are ready.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Printer, Loader2, KeyRound, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import {
  fetchKeychainQr, fetchKeychainPrinter, printKeychain, cancelKeychainJob, linkKeychainPrinter,
  type KeychainQr, type KeychainJob, type KeychainPrinterLink,
} from '@/lib/api';

const MAX_NAME = 22;

// Keychain face in millimetres — the same numbers the model is built from
// (~/3dprints/keychain-2027-tracker/keychain_rect.py on the shop Mac).
const W = 103, H = 38.1;
const BEIGE = '#d8c3a0', GROOVE = '#a98f66', BLACK = '#151515';
const DIGITS = { x: 13.5, w: 48.7, top: 4, h: 21.1 };
const BAR = { x: 2.5, y: 28.6, w: 59.7, h: 7 };
const QR = { zone: 68.2, zoneW: 32.3, x: 70.6, y: 5.3, w: 27.5 };
const HOLE = { x: 6.1, y: 6.1, r: 2.5 };

function KeychainPreview({ name, qr }: { name: string; qr: KeychainQr | null }) {
  const nameRef = useRef<SVGTextElement>(null);
  const [squeeze, setSqueeze] = useState<number | undefined>(undefined);
  const maxName = BAR.w - 3;
  useLayoutEffect(() => {
    const el = nameRef.current;
    if (!el) return;
    el.removeAttribute('textLength');
    setSqueeze(el.getComputedTextLength() > maxName ? maxName : undefined);
  }, [name, maxName]);

  const mod = qr ? QR.w / qr.size : 0;
  return (
    <svg viewBox={`-2 -2 ${W + 4} ${H + 4}`} className="w-full h-auto" role="img" aria-label="Keychain preview">
      <defs>
        <pattern id="kc-weave" width="9" height="9" patternUnits="userSpaceOnUse" x="-1.25" y="-0.45">
          {[0, 1, 2].map((k) => (
            <g key={k} fill={BEIGE}>
              <rect x={0.225} y={0.225 + k * 1.5} width={4.05} height={1.05} />
              <rect x={4.725} y={4.725 + k * 1.5} width={4.05} height={1.05} />
              <rect x={4.725 + k * 1.5} y={0.225} width={1.05} height={4.05} />
              <rect x={0.225 + k * 1.5} y={4.725} width={1.05} height={4.05} />
            </g>
          ))}
        </pattern>
        <clipPath id="kc-field"><rect x={1.2} y={1.2} width={W - 2.4} height={H - 2.4} rx={1.8} /></clipPath>
      </defs>
      <rect x={0.6} y={0.8} width={W} height={H} rx={3} fill="#00000030" />
      <rect width={W} height={H} rx={3} fill={BEIGE} stroke="#555" strokeWidth={0.25} />
      <g clipPath="url(#kc-field)">
        <rect width={W} height={H} fill={GROOVE} />
        <rect width={W} height={H} fill="url(#kc-weave)" />
      </g>
      {/* smooth beige wherever something sits on the face */}
      <rect x={QR.zone} y={(H - QR.zoneW) / 2} width={QR.zoneW} height={QR.zoneW} fill={BEIGE} />
      <circle cx={HOLE.x} cy={HOLE.y} r={HOLE.r + 1.6} fill={BEIGE} />
      <rect x={BAR.x - 0.6} y={BAR.y - 0.6} width={BAR.w + 1.2} height={BAR.h + 1.2} rx={1.8} fill={BEIGE} />
      <circle cx={HOLE.x} cy={HOLE.y} r={HOLE.r} fill="#8c8f94" stroke="#555" strokeWidth={0.2} />
      <text
        x={DIGITS.x} y={DIGITS.top + DIGITS.h} textLength={DIGITS.w} lengthAdjust="spacingAndGlyphs"
        fontFamily="Impact, 'Haettenschweiler', 'Arial Narrow Bold', sans-serif" fontSize={26.7}
        fill={BLACK} stroke={BEIGE} strokeWidth={1.2} strokeLinejoin="round" paintOrder="stroke"
      >2027</text>
      <rect x={BAR.x} y={BAR.y} width={BAR.w} height={BAR.h} rx={1.2} fill={BLACK} />
      <text
        ref={nameRef} x={BAR.x + BAR.w / 2} y={BAR.y + BAR.h / 2 + 2.2} textAnchor="middle"
        textLength={squeeze} lengthAdjust="spacingAndGlyphs"
        fontFamily="Arial, Helvetica, sans-serif" fontWeight={700} fontSize={6.15} fill={BEIGE}
      >{name}</text>
      {qr ? qr.rows.map((row, r) => row.split('').map((v, c) => (v === '1'
        ? <rect key={`${r}-${c}`} x={QR.x + c * mod} y={QR.y + r * mod} width={mod + 0.03} height={mod + 0.03} fill={BLACK} />
        : null)))
        : <text x={QR.x + QR.w / 2} y={H / 2 + 1} textAnchor="middle" fontSize={3} fill="#7a6a4c">QR code</text>}
    </svg>
  );
}

const STATUS: Record<KeychainJob['status'], { label: string; cls: string }> = {
  queued:    { label: 'Waiting for the shop Mac', cls: 'bg-amber-100 text-amber-800' },
  building:  { label: 'Building',                 cls: 'bg-blue-100 text-blue-800' },
  printing:  { label: 'Printing',                 cls: 'bg-blue-100 text-blue-800' },
  done:      { label: 'Printed',                  cls: 'bg-green-100 text-green-800' },
  failed:    { label: 'Failed',                   cls: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled',                cls: 'bg-gray-100 text-gray-600' },
  expired:   { label: 'Not printed',              cls: 'bg-gray-100 text-gray-600' },
};

function readiness(link: KeychainPrinterLink | null): { ok: boolean; title: string; body: string } {
  if (!link) return { ok: false, title: 'Checking the printer…', body: '' };
  if (!link.linked) return { ok: false, title: 'No Mac is linked to the printer yet', body: 'Link the shop Mac below before printing.' };
  if (!link.online) return { ok: false, title: 'The shop Mac is not connected', body: 'It has to be awake and on the same Wi-Fi as the printer.' };
  if (!link.printer?.reachable) return { ok: false, title: 'The shop Mac cannot reach the printer', body: 'Check that the printer is switched on.' };
  if (link.printer.busy) return { ok: false, title: 'The printer is busy', body: link.printer.progress != null ? `Current print is ${link.printer.progress}% done.` : '' };
  return { ok: true, title: 'Printer ready', body: 'The shop Mac is connected and the printer is free.' };
}

export default function KeychainPrinterPage() {
  const [name, setName] = useState('TSHIRT BROTHERS');
  const [qrText, setQrText] = useState('https://tshirtbrothers.com');
  const [qr, setQr] = useState<KeychainQr | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [link, setLink] = useState<KeychainPrinterLink | null>(null);
  const [jobs, setJobs] = useState<KeychainJob[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState('');
  const [showLink, setShowLink] = useState(false);

  const cleanName = name.replace(/\s+/g, ' ').trim().toUpperCase();

  const load = useCallback(async () => {
    try {
      const data = await fetchKeychainPrinter();
      setLink(data.link); setJobs(data.jobs); setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(t);
  }, [load]);

  // QR preview follows the typing, a beat behind.
  useEffect(() => {
    const text = qrText.trim();
    if (!text) { setQr(null); setQrError(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      fetchKeychainQr(text)
        .then((q) => { if (!stale) { setQr(q); setQrError(null); } })
        .catch((err: unknown) => { if (!stale) { setQr(null); setQrError(err instanceof Error ? err.message : 'Could not make the QR code'); } });
    }, 300);
    return () => { stale = true; clearTimeout(t); };
  }, [qrText]);

  const ready = readiness(link);
  const active = jobs.find((j) => j.status === 'queued' || j.status === 'building' || j.status === 'printing');
  const qrCurrent = !!qr && qr.text === qrText.trim();
  const canPrint = ready.ok && !active && !!cleanName && cleanName.length <= MAX_NAME && qrCurrent && confirmed && !sending;

  async function onPrint() {
    setSending(true);
    try {
      await printKeychain({ name: cleanName, qrText: qrText.trim(), confirmed });
      toast.success('Sent. The shop Mac will start the printer in about a minute.');
      setConfirmed(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not send the print');
    } finally {
      setSending(false);
    }
  }

  async function onCancel(id: number) {
    try { await cancelKeychainJob(id); toast.success('Cancelled'); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Could not cancel'); }
    await load();
  }

  async function onLink() {
    try {
      await linkKeychainPrinter(pairingCode);
      toast.success('Linked. It will show as connected within a few seconds.');
      setPairingCode(''); setShowLink(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not link');
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 border-t-4 border-orange-500">
      <div className="max-w-5xl mx-auto px-4 py-8">
        <div className="mb-6">
          <Link to="/admin" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-black mb-1">
            <ArrowLeft className="w-4 h-4" /> Admin
          </Link>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Printer className="w-6 h-6 text-orange-500" /> Keychain Printer
          </h1>
          <p className="text-sm text-gray-500">The 2027 keychain with an AirTag and tap-disc pocket. Set the name and the QR code, then send it to the 3D printer.</p>
        </div>

        {loadError && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{loadError}</div>
        )}

        <div className={`mb-6 rounded-lg border px-4 py-3 flex items-start gap-3 ${ready.ok ? 'border-green-200 bg-green-50' : 'border-amber-200 bg-amber-50'}`}>
          {ready.ok ? <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5" /> : <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5" />}
          <div className="flex-1">
            <div className="text-sm font-semibold text-gray-900">{ready.title}</div>
            {ready.body && <div className="text-sm text-gray-600">{ready.body}</div>}
          </div>
          <button onClick={() => setShowLink((v) => !v)} className="text-xs text-gray-500 hover:text-black inline-flex items-center gap-1">
            <KeyRound className="w-3.5 h-3.5" /> {link?.linked ? 'Re-link Mac' : 'Link Mac'}
          </button>
        </div>

        {showLink && (
          <div className="mb-6 rounded-lg border border-gray-200 bg-white p-4">
            <div className="text-sm font-semibold text-gray-900 mb-1">Link the shop Mac</div>
            <p className="text-sm text-gray-600 mb-3">
              On the Mac that sits on the printer&rsquo;s Wi-Fi, run{' '}
              <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">~/3dprints/keychain-agent/agent.py pair</code>{' '}
              in Terminal and paste the code it prints. Linking a new Mac unlinks the old one.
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
          <div className="lg:col-span-3 rounded-lg border border-gray-200 bg-white p-4">
            <div className="rounded-md bg-[#bfc3ca] p-4">
              <KeychainPreview name={cleanName} qr={qrCurrent ? qr : null} />
            </div>
            <p className="mt-3 text-xs text-gray-500">
              Actual size 4.06 &times; 1.5 in, just under half an inch thick. The name is cut through the black bar. Screen fonts are close, not exact.
              {qrCurrent && qr && <> QR squares will be {qr.moduleMm} mm wide.</>}
            </p>
          </div>

          <div className="lg:col-span-2 rounded-lg border border-gray-200 bg-white p-4 space-y-4">
            <div>
              <label htmlFor="kc-name" className="block text-sm font-semibold text-gray-900 mb-1">Name on the bar</label>
              <input id="kc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm uppercase" />
              <div className={`mt-1 text-xs ${cleanName.length > MAX_NAME ? 'text-red-600' : 'text-gray-500'}`}>
                {cleanName.length > MAX_NAME
                  ? `Too long by ${cleanName.length - MAX_NAME}. Letters get too thin to print past ${MAX_NAME} characters.`
                  : `${cleanName.length} of ${MAX_NAME} characters. Prints in capitals.`}
              </div>
            </div>
            <div>
              <label htmlFor="kc-qr" className="block text-sm font-semibold text-gray-900 mb-1">QR code opens</label>
              <input id="kc-qr" value={qrText} onChange={(e) => setQrText(e.target.value)} placeholder="https://…"
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
              <div className={`mt-1 text-xs ${qrError ? 'text-red-600' : 'text-gray-500'}`}>
                {qrError ?? 'A web link, or any short text. Shorter links print as bigger, easier-to-scan squares.'}
              </div>
            </div>

            <div className="rounded-md bg-gray-50 border border-gray-200 p-3 text-xs text-gray-600">
              <div className="font-semibold text-gray-900 mb-1">This print needs you at the printer</div>
              It starts in black, then pauses three times for a filament change: white, then beige, then black again. Load the colour and press resume on the printer each time. About 45 minutes of printing, plus the changes.
            </div>

            <label className="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
              <span>The print bed is clear and black filament is loaded.</span>
            </label>

            <button onClick={() => void onPrint()} disabled={!canPrint}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-orange-500 hover:bg-orange-600 text-white font-semibold disabled:opacity-40 disabled:hover:bg-orange-500">
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} Print keychain
            </button>
            {!canPrint && !sending && (
              <div className="text-xs text-gray-500">
                {active ? 'A keychain is already on its way to the printer.'
                  : !ready.ok ? ready.title + '.'
                  : !qrCurrent || !cleanName || cleanName.length > MAX_NAME ? 'Fix the name and QR code above.'
                  : 'Tick the box once the bed is clear.'}
              </div>
            )}
          </div>
        </div>

        <h2 className="mt-8 mb-2 text-sm font-semibold text-gray-900">Recent prints</h2>
        <div className="rounded-lg border border-gray-200 bg-white divide-y divide-gray-100">
          {jobs.length === 0 && <div className="px-4 py-6 text-sm text-gray-500">Nothing printed from here yet.</div>}
          {jobs.map((j) => (
            <div key={j.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[200px]">
                <div className="text-sm font-semibold text-gray-900">{j.name}</div>
                <div className="text-xs text-gray-500 break-all">{j.qr_text}</div>
                {j.detail && <div className="text-xs text-gray-600 mt-0.5">{j.detail}</div>}
              </div>
              <div className="text-xs text-gray-500">{new Date(j.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
              <span className={`text-xs font-semibold px-2 py-1 rounded-full ${STATUS[j.status].cls}`}>
                {STATUS[j.status].label}{j.status === 'printing' && j.progress != null ? ` ${j.progress}%` : ''}
              </span>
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
