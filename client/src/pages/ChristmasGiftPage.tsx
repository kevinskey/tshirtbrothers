// Christmas gift signup — route: /christmas-gift.
//
// The destination for the 2026 customer-gift email. Doc is mailing a
// thank-you gift and the only thing he's missing is a shippable address, so
// this page is one job: collect name + mailing address (street OR PO box)
// and confirm it. Posts to /api/gift-signup, which upserts by email and
// copies the address onto the customer's account when they have one.
//
// Same visual language as /holiday-cards: navy ground, orange accents,
// holiday green/red trim.
import { useState } from 'react';
import Layout from '@/components/layout/Layout';
import Seo from '@/components/Seo';
import { Gift, Truck, Lock, CheckCircle2, Loader2, CalendarClock } from 'lucide-react';

const NAVY = '#1f2a44';

// Addresses have to be in by this date for Doc to pack, label and mail
// everything in time to land by Dec 10.
const DEADLINE = 'Friday, December 5';

const STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID',
  'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO',
  'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'PR', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
];

const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'];

const EMPTY = {
  name: '', email: '', phone: '',
  address_line1: '', address_line2: '', city: '', state: 'GA', zip: '',
  shirt_size: '', notes: '',
  company_website: '', // honeypot — hidden, must stay empty
};

const inputClass =
  'w-full rounded-lg border border-gray-300 px-3 py-2.5 text-gray-900 ' +
  'placeholder-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200';
const labelClass = 'block text-sm font-bold text-gray-700 mb-1.5';

export default function ChristmasGiftPage() {
  const [form, setForm] = useState({ ...EMPTY });
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);

  const set = (key: keyof typeof EMPTY) => (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
  ) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setMissing((m) => m.filter((k) => k !== key));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    setMissing([]);
    try {
      const r = await fetch('/api/gift-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, source: 'christmas-gift-page' }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(data.error || 'Something went wrong. Please try again.');
        setMissing(Array.isArray(data.missing) ? data.missing : []);
        return;
      }
      setDone(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setError('Could not reach the server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const err = (key: string) =>
    missing.includes(key) ? `${inputClass} border-red-400 ring-2 ring-red-100` : inputClass;

  return (
    <Layout>
      <Seo
        title="Your Christmas Gift From T-Shirt Brothers — Claim It"
        description="A thank-you gift from T-Shirt Brothers, mailed to our customers for Christmas. Tell us where to send it — street address or PO box — and we'll ship it out."
        path="/christmas-gift"
      />

      {/* Hero */}
      <section style={{ backgroundColor: NAVY }}>
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8 py-14 sm:py-20 text-center">
          <p className="font-black uppercase tracking-[0.3em] text-orange-400 text-xs sm:text-sm">
            — A thank-you from Fairburn —
          </p>
          <h1 className="mt-3 font-black text-4xl sm:text-6xl leading-tight text-white">
            We've got a Christmas gift
            <span className="block text-green-400">with your name on it.</span>
          </h1>
          <p className="mt-5 text-lg text-gray-200 max-w-2xl mx-auto">
            You kept T-Shirt Brothers busy this year, and we'd like to say thank you the
            old-fashioned way — something real, in the mail, before Christmas. We just need
            to know where to send it.
          </p>
          <div className="mt-7 inline-flex flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-xl bg-white/10 px-5 py-3 text-sm text-white">
            <span className="inline-flex items-center gap-2"><Gift className="h-4 w-4 text-green-400" /> Free — no purchase needed</span>
            <span className="inline-flex items-center gap-2"><Truck className="h-4 w-4 text-orange-400" /> Arrives by Dec 10</span>
            <span className="inline-flex items-center gap-2"><Lock className="h-4 w-4 text-gray-300" /> Address used for this gift only</span>
          </div>
        </div>
      </section>

      {done ? (
        /* Confirmation */
        <section className="bg-white">
          <div className="mx-auto max-w-2xl px-4 sm:px-6 py-16 sm:py-24 text-center">
            <CheckCircle2 className="mx-auto h-16 w-16 text-green-600" />
            <h2 className="mt-6 font-black text-3xl sm:text-4xl" style={{ color: NAVY }}>
              You're on the list!
            </h2>
            <p className="mt-4 text-lg text-gray-600">
              Thanks, {form.name.split(' ')[0] || 'friend'} — your gift is headed to:
            </p>
            <div className="mt-6 inline-block rounded-xl border-2 border-dashed border-green-500 bg-green-50 px-8 py-5 text-left text-gray-900">
              <div className="font-bold">{form.name}</div>
              <div>{form.address_line1}</div>
              {form.address_line2 && <div>{form.address_line2}</div>}
              <div>{form.city}, {form.state} {form.zip}</div>
            </div>
            <p className="mt-6 text-gray-600">
              We'll mail it out in time to arrive by <strong>December 10</strong>. Something
              wrong with that address? Just fill the form out again with the same email
              address and it'll replace this one.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <a
                href="/holiday-cards"
                className="rounded-lg bg-orange-500 px-6 py-3 font-bold text-white hover:bg-orange-600"
              >
                See our holiday cards
              </a>
              <a
                href="/quote"
                className="rounded-lg border-2 border-gray-300 px-6 py-3 font-bold text-gray-700 hover:border-gray-400"
              >
                Get a free quote
              </a>
            </div>
          </div>
        </section>
      ) : (
        <section className="bg-white">
          <div className="mx-auto max-w-2xl px-4 sm:px-6 py-12 sm:py-16">
            <div className="flex items-start gap-3 rounded-xl border-l-4 border-red-500 bg-red-50 p-4">
              <CalendarClock className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <p className="text-sm text-gray-800">
                <strong>Addresses needed by {DEADLINE}.</strong> That's what it takes for us
                to pack, label and mail everything in time to reach you by December 10.
              </p>
            </div>

            <h2 className="mt-10 font-black text-2xl sm:text-3xl" style={{ color: NAVY }}>
              Where should we send it?
            </h2>
            <p className="mt-2 text-gray-600">
              A street address or a PO box both work fine.
            </p>

            <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
              <div>
                <label className={labelClass} htmlFor="gift-name">Your name *</label>
                <input
                  id="gift-name" className={err('name')} value={form.name}
                  onChange={set('name')} autoComplete="name" placeholder="Jordan Carter"
                />
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="gift-email">Email *</label>
                  <input
                    id="gift-email" type="email" className={err('email')} value={form.email}
                    onChange={set('email')} autoComplete="email" placeholder="you@example.com"
                  />
                  <p className="mt-1 text-xs text-gray-500">So we can match you to your orders.</p>
                </div>
                <div>
                  <label className={labelClass} htmlFor="gift-phone">Phone (optional)</label>
                  <input
                    id="gift-phone" type="tel" className={inputClass} value={form.phone}
                    onChange={set('phone')} autoComplete="tel" placeholder="(770) 555-0123"
                  />
                  <p className="mt-1 text-xs text-gray-500">Only if the carrier needs it.</p>
                </div>
              </div>

              <div>
                <label className={labelClass} htmlFor="gift-line1">
                  Street address or PO box *
                </label>
                <input
                  id="gift-line1" className={err('address_line1')} value={form.address_line1}
                  onChange={set('address_line1')} autoComplete="address-line1"
                  placeholder="123 Main St  ·  or  ·  PO Box 221"
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="gift-line2">
                  Apartment, suite, unit (optional)
                </label>
                <input
                  id="gift-line2" className={inputClass} value={form.address_line2}
                  onChange={set('address_line2')} autoComplete="address-line2"
                  placeholder="Apt 4B"
                />
              </div>

              <div className="grid gap-5 sm:grid-cols-6">
                <div className="sm:col-span-3">
                  <label className={labelClass} htmlFor="gift-city">City *</label>
                  <input
                    id="gift-city" className={err('city')} value={form.city}
                    onChange={set('city')} autoComplete="address-level2" placeholder="Fairburn"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className={labelClass} htmlFor="gift-state">State *</label>
                  <select
                    id="gift-state" className={err('state')} value={form.state}
                    onChange={set('state')} autoComplete="address-level1"
                  >
                    {STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="gift-zip">ZIP *</label>
                  <input
                    id="gift-zip" className={err('zip')} value={form.zip}
                    onChange={set('zip')} autoComplete="postal-code" inputMode="numeric"
                    placeholder="30213"
                  />
                </div>
              </div>

              <div>
                <label className={labelClass} htmlFor="gift-size">
                  Shirt size (optional)
                </label>
                <select
                  id="gift-size" className={inputClass} value={form.shirt_size}
                  onChange={set('shirt_size')}
                >
                  <option value="">Prefer not to say</option>
                  {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <p className="mt-1 text-xs text-gray-500">
                  Helps us pick the right gift if yours is something you wear.
                </p>
              </div>

              <div>
                <label className={labelClass} htmlFor="gift-notes">
                  Anything we should know? (optional)
                </label>
                <textarea
                  id="gift-notes" className={inputClass} rows={3} value={form.notes}
                  onChange={set('notes')}
                  placeholder="Deliver to the shop, not the house — closed weekends."
                />
              </div>

              {/* Honeypot: hidden from people, irresistible to bots. Kept out of
                  the tab order and off the screen rather than display:none,
                  which some bots detect. */}
              <div aria-hidden="true" className="absolute left-[-9999px] h-0 w-0 overflow-hidden">
                <label htmlFor="gift-company-website">Company website</label>
                <input
                  id="gift-company-website" tabIndex={-1} autoComplete="off"
                  value={form.company_website} onChange={set('company_website')}
                />
              </div>

              {error && (
                <p className="rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                  {error}
                </p>
              )}

              <button
                type="submit" disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-600 px-6 py-4 text-lg font-black text-white transition hover:bg-green-700 disabled:opacity-60"
              >
                {submitting
                  ? <><Loader2 className="h-5 w-5 animate-spin" /> Saving…</>
                  : <><Gift className="h-5 w-5" /> Send me my gift</>}
              </button>

              <p className="text-center text-xs text-gray-500">
                We use your address to mail this gift and keep it on your customer record for
                future orders. We don't sell or share it. One gift per customer, while
                supplies last.
              </p>
            </form>
          </div>
        </section>
      )}
    </Layout>
  );
}
