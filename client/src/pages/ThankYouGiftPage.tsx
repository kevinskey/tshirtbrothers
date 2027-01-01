// The 2027 Thank You Gift keychain as a store product.
//
// Anyone who bought from TShirt Brothers before 2027 gets one tap keychain
// free, once — the server checks their account's email against past orders
// (routes/keychainStore.js), so it works like a coupon nobody has to type.
// Every other keychain is $15 with the tap tag, $50 with the AirTag.
import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Gift, Loader2, CheckCircle2, MapPin, Truck } from 'lucide-react';
import Layout from '@/components/layout/Layout';
import Seo from '@/components/Seo';
import { fetchStoreKeychainQr, fetchKeychainGiftStatus, checkoutKeychain, checkKeychainCoupon, type KeychainGiftStatus } from '@/lib/api';
import {
  STYLES, useKeychainDesign, KeychainStage, KeychainFields, type KeychainDesignInit,
} from '@/components/keychain/KeychainDesigner';

const NAVY = '#1f2a44';
const PRICE = { tap: 15, airtag: 50 };
const DRAFT_KEY = 'tsb_keychain_draft';   // keeps the design through the sign-in page and back
type Version = 'tap' | 'airtag';

function readDraft(): KeychainDesignInit & { version?: Version } {
  try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}') as KeychainDesignInit & { version?: Version }; }
  catch { return {}; }
}

export default function ThankYouGiftPage() {
  const [params] = useSearchParams();
  const ordered = params.get('ordered');
  const [draft] = useState(readDraft);
  const d = useKeychainDesign(fetchStoreKeychainQr, { name: 'YOUR BUSINESS', ...draft });
  const [version, setVersion] = useState<Version>(draft.version ?? 'tap');
  const [qty, setQty] = useState(1);
  const [delivery, setDelivery] = useState<'pickup' | 'ship'>('pickup');
  const [email, setEmail] = useState('');
  const [gift, setGift] = useState<KeychainGiftStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [coupon, setCoupon] = useState<{ code: string; mode: 'one' | 'all' } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [done, setDone] = useState(!!ordered);
  // A saved sign-in that has expired counts as signed out.
  const [signedIn, setSignedIn] = useState(() => !!localStorage.getItem('tsb_token'));

  useEffect(() => {
    if (!signedIn) return;
    fetchKeychainGiftStatus().then(setGift).catch(() => { setGift(null); setSignedIn(false); });
  }, [signedIn]);

  // The site header stays stuck to the top of the screen, so the preview has to
  // pin just below it — otherwise it slides underneath and the customer can't
  // see the keychain while picking colours.
  const [headerH, setHeaderH] = useState(0);
  useEffect(() => {
    const nav = document.querySelector('nav.sticky');
    if (!nav) return;
    const measure = () => setHeaderH(Math.round(nav.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, []);

  const { name, qrText, style, colors, pickStyle } = d;
  useEffect(() => {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name, qrText, style, colors, version }));
  }, [name, qrText, style, colors, version]);

  // The AirTag only fits the thick 2027 tag.
  function chooseVersion(v: Version) {
    setVersion(v);
    if (v === 'airtag') pickStyle('2027');
  }

  const freeUnits = gift?.freeAvailable && version === 'tap' ? 1 : 0;
  const couponUnits = !coupon ? 0 : coupon.mode === 'all' ? qty - freeUnits : version === 'tap' ? Math.min(1, qty - freeUnits) : 0;
  const paidUnits = qty - freeUnits - couponUnits;
  const subtotal = paidUnits * PRICE[version];

  async function onApplyCode() {
    setCouponError(null);
    if (!signedIn) { setCouponError('Sign in to use a code.'); return; }
    try {
      const { mode } = await checkKeychainCoupon(code.trim());
      setCoupon({ code: code.trim(), mode });
    } catch (err) {
      setCoupon(null);
      setCouponError(err instanceof Error ? err.message : 'That code is not valid.');
    }
  }
  const needsEmail = !signedIn;
  const emailOk = !needsEmail || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const noCharge = subtotal === 0 && delivery === 'pickup';

  async function onOrder() {
    setBusy(true);
    try {
      const res = await checkoutKeychain({
        version, style, name: d.cleanName, qrText: qrText.trim(), colors, qty, delivery,
        email: needsEmail ? email.trim() : undefined, expectFree: freeUnits > 0,
        code: coupon && couponUnits > 0 ? coupon.code : undefined,
      });
      sessionStorage.removeItem(DRAFT_KEY);
      if (res.checkoutUrl) { window.location.href = res.checkoutUrl; return; }
      setDone(true);
      window.scrollTo({ top: 0 });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not place the order');
    } finally {
      setBusy(false);
    }
  }

  const label = 'block text-xs font-black uppercase tracking-widest mb-1.5 text-[#1f2a44]';
  const choice = (on: boolean) => `text-left rounded-xl border px-3 py-2 transition ${on ? 'border-orange-500 ring-2 ring-orange-500 bg-orange-50' : 'border-gray-300 hover:border-orange-300'}`;

  return (
    <Layout>
      <Seo
        title="2027 Thank You Gift Keychain — T-Shirt Brothers"
        description="A custom 3D-printed keychain with your business name and a QR code. Free for T-Shirt Brothers customers, one per customer. Extra keychains $15 with a tap tag, $50 with an AirTag."
        path="/thank-you-gift"
      />
      <section style={{ backgroundColor: NAVY }}>
        <div className="mx-auto max-w-5xl px-4 py-10 sm:py-14 text-center">
          <p className="font-black uppercase tracking-[0.3em] text-orange-400 text-xs sm:text-sm">TShirt Brothers</p>
          <h1 className="mt-2 font-black text-4xl sm:text-6xl leading-tight text-white">
            2027 <span className="text-orange-400">Thank You</span> Gift
          </h1>
          <p className="mt-4 text-base sm:text-lg text-gray-200 max-w-2xl mx-auto">
            A keychain we 3D-print for you, with your business name and a QR code that opens your link.
            If you ordered from us before 2027, <strong className="font-black text-white">your first one is on us.</strong>
          </p>
          <div className="mt-6 inline-flex flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-xl bg-white/10 px-5 py-3 text-sm text-white">
            <span className="inline-flex items-center gap-2"><Gift className="h-4 w-4 text-green-400" /> One free for past customers</span>
            <span>$15 each with tap tag</span>
            <span>$50 with AirTag</span>
          </div>
        </div>
      </section>

      {done ? (
        <section className="bg-white">
          <div className="mx-auto max-w-2xl px-4 py-16 text-center">
            <CheckCircle2 className="mx-auto h-16 w-16 text-green-600" />
            <h2 className="mt-6 font-black text-3xl sm:text-4xl" style={{ color: NAVY }}>Your keychain is ordered!</h2>
            <p className="mt-4 text-lg text-gray-600">
              We print each one to order, and we&rsquo;ll be in touch as soon as it is ready for pickup in Fairburn or on its way to you.
            </p>
            <Link to="/thank-you-gift" onClick={() => setDone(false)} className="mt-8 inline-block rounded-xl bg-orange-500 px-6 py-3 font-black text-white hover:bg-orange-600">
              Order another
            </Link>
          </div>
        </section>
      ) : (
        <section className="bg-[#f7f1e8]">
          <div className="mx-auto max-w-5xl px-4 py-6">
            {/* Whose free keychain is it? */}
            <div className={`mb-5 rounded-2xl border px-4 py-3 text-sm ${gift?.freeAvailable ? 'border-green-300 bg-green-50 text-green-900' : 'border-gray-200 bg-white text-gray-700'}`}>
              {!signedIn ? (
                <><Link to="/auth?redirect=/thank-you-gift" className="font-bold text-orange-600 underline">Sign in</Link> to your account and your first keychain is free.</>
              ) : !gift ? (
                <>Checking your account…</>
              ) : gift.freeAvailable ? (
                <><span className="font-bold">Thank you for being a customer.</span> Your first tap keychain is free, and it comes off automatically below.</>
              ) : gift.claimed ? (
                <>You have already claimed your free keychain. More are $15 with a tap tag or $50 with an AirTag.</>
              ) : (
                <>We could not find an order before 2027 under {gift.email}. If you ordered with a different email, sign in with that one. Keychains are $15 with a tap tag or $50 with an AirTag.</>
              )}
            </div>

            <div className="grid lg:grid-cols-5 gap-6">
              <div style={{ '--kc-top': `${headerH}px` } as CSSProperties}
                className="lg:col-span-3 sticky top-[var(--kc-top)] z-10 self-start -mx-4 px-4 py-2 bg-[#f7f1e8] lg:mx-0 lg:px-0 lg:py-0 lg:top-[calc(var(--kc-top)+1rem)] lg:bg-transparent">
                <KeychainStage d={d} />
              </div>

              <div className="lg:col-span-2 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5 space-y-5 shadow-sm">
                <div>
                  <div className={label}>Version</div>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Version">
                    <button type="button" role="radio" aria-checked={version === 'tap'} onClick={() => chooseVersion('tap')} className={choice(version === 'tap')}>
                      <div className="text-sm font-semibold text-gray-900">Tap tag &middot; $15</div>
                      <div className="text-xs text-gray-500">Tap a phone on it to open your link</div>
                    </button>
                    <button type="button" role="radio" aria-checked={version === 'airtag'} onClick={() => chooseVersion('airtag')} className={choice(version === 'airtag')}>
                      <div className="text-sm font-semibold text-gray-900">AirTag &middot; $50</div>
                      <div className="text-xs text-gray-500">Tap tag plus an AirTag to find your keys</div>
                    </button>
                  </div>
                </div>

                <KeychainFields d={d} styles={version === 'airtag' ? STYLES.filter((s) => s.key === '2027') : STYLES} />

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="kc-qty" className={label}>How many</label>
                    <select id="kc-qty" value={qty} onChange={(e) => setQty(Number(e.target.value))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm">
                      {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </div>
                  <div>
                    <div className={label}>Get it by</div>
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Delivery">
                      <button type="button" role="radio" aria-checked={delivery === 'pickup'} onClick={() => setDelivery('pickup')} className={`${choice(delivery === 'pickup')} text-sm font-semibold inline-flex items-center gap-1`}>
                        <MapPin className="h-4 w-4" /> Pickup
                      </button>
                      <button type="button" role="radio" aria-checked={delivery === 'ship'} onClick={() => setDelivery('ship')} className={`${choice(delivery === 'ship')} text-sm font-semibold inline-flex items-center gap-1`}>
                        <Truck className="h-4 w-4" /> Mail
                      </button>
                    </div>
                  </div>
                </div>
                <p className="-mt-3 text-xs text-gray-500">
                  {delivery === 'pickup' ? 'Free pickup at the shop in Fairburn, GA.' : 'Postage is added at checkout, from $5.95.'} All the keychains on one order are the same design.
                </p>

                {needsEmail && (
                  <div>
                    <label htmlFor="kc-email" className={label}>Your email</label>
                    <input id="kc-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 focus:outline-none" />
                  </div>
                )}

                <div>
                  <label htmlFor="kc-code" className={label}>Have a code?</label>
                  <div className="flex gap-2">
                    <input id="kc-code" value={code} onChange={(e) => { setCode(e.target.value); setCoupon(null); setCouponError(null); }}
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:border-orange-500 focus:ring-1 focus:ring-orange-500 focus:outline-none" />
                    <button type="button" onClick={() => void onApplyCode()} disabled={!code.trim() || !!coupon}
                      className="rounded-lg border-2 border-[#1f2a44] px-4 text-sm font-black text-[#1f2a44] disabled:opacity-40">
                      {coupon ? 'Applied' : 'Apply'}
                    </button>
                  </div>
                  {couponError && <div className="mt-1 text-xs text-red-600">{couponError}</div>}
                  {coupon && couponUnits === 0 && <div className="mt-1 text-xs text-amber-700">This code is for the tap keychain.</div>}
                </div>

                <div className="rounded-xl bg-orange-50 border border-orange-200 p-3 text-sm text-gray-800 space-y-1">
                  {freeUnits > 0 && <div className="flex justify-between"><span>Your thank-you gift</span><span className="font-semibold text-green-700">Free</span></div>}
                  {couponUnits > 0 && <div className="flex justify-between"><span>Code applied{couponUnits > 1 ? ` (${couponUnits})` : ''}</span><span className="font-semibold text-green-700">Free</span></div>}
                  {paidUnits > 0 && <div className="flex justify-between"><span>{paidUnits} &times; ${PRICE[version]}</span><span>${subtotal.toFixed(2)}</span></div>}
                  <div className="flex justify-between"><span>{delivery === 'pickup' ? 'Pickup in Fairburn' : 'Postage'}</span><span>{delivery === 'pickup' ? 'Free' : 'At checkout'}</span></div>
                  <div className="flex justify-between border-t border-orange-200 pt-1 font-black" style={{ color: NAVY }}>
                    <span>Total</span><span>${subtotal.toFixed(2)}{delivery === 'ship' ? ' + postage' : ''}</span>
                  </div>
                </div>

                <button onClick={() => void onOrder()} disabled={!d.designOk || !emailOk || busy}
                  className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-lg font-black transition disabled:opacity-40 disabled:hover:bg-orange-500">
                  {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Gift className="w-5 h-5" />}
                  {noCharge ? 'Claim my free keychain' : 'Continue to checkout'}
                </button>
                {!d.designOk && <div className="text-xs text-gray-500">Finish the name, link and colours above.</div>}
              </div>
            </div>
          </div>
        </section>
      )}
    </Layout>
  );
}
