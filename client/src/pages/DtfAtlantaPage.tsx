import { Link } from 'react-router-dom';
import Layout from '@/components/layout/Layout';
import Seo from '@/components/Seo';
import GoogleRatingChip from '@/components/GoogleRatingChip';
import { BUSINESS, LOCATION } from '@/data/businessFacts';
import { dtfWidths, quoteOnly, sheetCents, sheetLabel, startingSheet, useDtfConfig } from '@/lib/dtfStorePricing';
import { Clock, MapPin, Ruler, Truck, CheckCircle2, Phone } from 'lucide-react';

// Read totals from the same endpoint used by checkout. Multiplying a
// published base rate by feet misses minimums and quote-only combinations.
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const listJoin = (parts: string[]) => parts.join(', ').replace(/, ([^,]*)$/, ' and $1');

export default function DtfAtlantaPage() {
  const { data: config, isError } = useDtfConfig();
  const rolls = dtfWidths(config);
  const from = startingSheet(config);
  const priceLabel = from === null ? 'Gang sheets by the foot' : `from ${money(from)} per sheet`;
  const widthLabel = listJoin(rolls.map(w => `${w.in}″${quoteOnly(w) ? ' by request' : ''}`));
  const shipping = config ? `Flat ${money(config.shipping_flat_cents)} US shipping.` : 'See shipping at checkout.';
  const lengths = config
    ? [...new Set([config.min_ft, 2, 5, 10, 20, config.max_ft])]
      .filter(n => n >= config.min_ft && n <= config.max_ft).sort((a, b) => a - b)
    : [];
  const standardTotals = rolls.flatMap(w => lengths.map(ft => sheetCents(w, ft, 'standard')))
    .filter((value): value is number => value !== null);
  const range = config ? `Choose ${config.min_ft}–${config.max_ft} whole feet of film.` : 'Choose whole feet of film.';
  const timing = config && !config.closure?.closed && rolls.some(w => !quoteOnly(w))
    ? `${config.promises.standard}. ${config.promises.rush}. ${config.promises.hot_rush}. Rush tiers run Monday through Friday on eligible widths.`
    : 'Check available speeds for your sheet size on the order page.';
  const faq = [
    {
      q: 'How much do DTF transfers cost in Atlanta?',
      a: `${from === null ? 'Check the order page for prices.' : `Standard gang sheets start at ${money(from)}.`} Width, length and turnaround determine the total. ${shipping} Pickup is free in ${LOCATION.addressLocality}.`,
    },
    { q: 'Can I get DTF transfers the same day in Atlanta?', a: timing },
    {
      q: 'What is a DTF gang sheet?',
      a: 'A long sheet of transfer film holds multiple designs. Fit your artwork together on the sheet, then cut and press each design as needed.',
    },
    {
      q: 'Do I need a minimum order for DTF transfers?',
      a: `${range} The sheet total includes any minimum charge. You can mix as many designs as fit.`,
    },
    {
      q: 'Where do I pick up DTF transfers near Atlanta?',
      a: `${LOCATION.streetAddress}, ${LOCATION.addressLocality}, ${LOCATION.addressRegion} ${LOCATION.postalCode} — `
        + `just off I-85 south of the airport. Pickup is free. Call ${BUSINESS.phone} if you need it on a tight deadline.`,
    },
    {
      q: 'Will DTF transfers work on polyester and blends?',
      a: 'Yes. Cotton, polyester, blends, canvas and many performance fabrics accept DTF. Test unfamiliar fabrics before pressing the full order.',
    },
  ];

  return (
    <Layout>
      <Seo
        title={`DTF Transfers in Atlanta — ${priceLabel} | ${BUSINESS.name}`}
        description={`Order DTF transfers by the foot with free pickup in ${LOCATION.addressLocality}, GA. Compare sheet prices and rush options. ${shipping}`}
        path="/dtf-transfers-atlanta"
      />

      {/* FAQPage + Service, so the answers above are extractable. The
          business itself is already described by the LocalBusiness node in
          index.html — referenced by @id here rather than re-declared, so
          there is only ever one entity for this shop. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@graph': [
              {
                '@type': 'FAQPage',
                '@id': 'https://tshirtbrothers.com/dtf-transfers-atlanta#faq',
                mainEntity: faq.map((f) => ({
                  '@type': 'Question',
                  name: f.q,
                  acceptedAnswer: { '@type': 'Answer', text: f.a },
                })),
              },
              // Matches the pattern VerticalLandingPage already uses, so the
              // hierarchy is explicit rather than inferred from the URL.
              {
                '@type': 'BreadcrumbList',
                '@id': 'https://tshirtbrothers.com/dtf-transfers-atlanta#breadcrumbs',
                itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://tshirtbrothers.com/' },
                  { '@type': 'ListItem', position: 2, name: 'DTF Transfers', item: 'https://tshirtbrothers.com/dtf' },
                  { '@type': 'ListItem', position: 3, name: 'DTF Transfers in Atlanta', item: 'https://tshirtbrothers.com/dtf-transfers-atlanta' },
                ],
              },
              {
                '@type': 'Service',
                '@id': 'https://tshirtbrothers.com/dtf-transfers-atlanta#service',
                name: 'DTF Transfer Printing',
                serviceType: 'DTF transfer printing',
                provider: { '@id': 'https://tshirtbrothers.com/#business' },
                areaServed: { '@type': 'City', name: 'Atlanta' },
                offers: standardTotals.length && !config?.closure?.closed && config?.tiers.standard.available ? {
                  '@type': 'AggregateOffer',
                  priceCurrency: 'USD',
                  lowPrice: (Math.min(...standardTotals) / 100).toFixed(2),
                  highPrice: (Math.max(...standardTotals) / 100).toFixed(2),
                  unitText: 'sheet',
                  availability: 'https://schema.org/InStock',
                  seller: { '@id': 'https://tshirtbrothers.com/#business' },
                } : undefined,
              },
            ],
          }),
        }}
      />

      {/* ── Hero: price, deadline and city above the fold ──────────────── */}
      <section className="bg-gray-900 text-white">
        <div className="mx-auto max-w-5xl px-4 py-14 sm:py-20">
          <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider">
            <MapPin className="h-3.5 w-3.5" />
            {LOCATION.addressLocality}, {LOCATION.addressRegion} &middot; metro Atlanta
          </p>
          <h1 className="mt-4 font-display text-3xl font-black leading-tight sm:text-5xl">
            DTF transfers in Atlanta,{' '}
            <span className="text-orange-400">{priceLabel}</span>
          </h1>
          <p className="mt-4 max-w-2xl text-lg text-gray-200">
            Combine full-color logos, names and photos on one sheet. Choose a width, compare turnaround
            options and see your total before checkout. Pickup is free in {LOCATION.addressLocality}.
          </p>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row">
            <Link
              to="/dtf"
              className="inline-flex items-center justify-center rounded-full bg-orange-600 px-7 py-3.5 font-bold text-white hover:bg-orange-700"
            >
              Build your gang sheet
            </Link>
            <a
              href={`tel:${BUSINESS.phoneE164}`}
              className="inline-flex items-center justify-center gap-2 rounded-full border border-white/25 px-7 py-3.5 font-semibold hover:bg-white/10"
            >
              <Phone className="h-4 w-4" />
              {BUSINESS.phone}
            </a>
          </div>
          <div className="mt-7">
            <GoogleRatingChip />
          </div>
        </div>
      </section>

      {/* ── The three facts that decide the sale ───────────────────────── */}
      <section className="mx-auto max-w-5xl px-4 py-12">
        <div className="grid gap-4 sm:grid-cols-3">
          {[
            { icon: Clock, head: 'Turnaround', body: timing },
            { icon: Ruler, head: 'Roll widths', body: `${widthLabel || 'See available widths at checkout'}. ${range}` },
            { icon: Truck, head: 'Pickup or ship', body: `Free pickup at ${LOCATION.streetAddress}, ${LOCATION.addressLocality}. ${shipping}` },
          ].map((c) => (
            <div key={c.head} className="rounded-2xl border border-gray-200 bg-white p-5">
              <c.icon className="h-6 w-6 text-orange-600" />
              <h2 className="mt-3 font-display text-lg font-bold text-gray-900">{c.head}</h2>
              <p className="mt-1.5 text-sm text-gray-600">{c.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── Published price ladder ─────────────────────────────────────── */}
      <section className="border-y border-gray-200 bg-gray-50">
        <div className="mx-auto max-w-5xl px-4 py-12">
          <h2 className="font-display text-2xl font-black text-gray-900">What it costs</h2>
          <p className="mt-2 max-w-2xl text-gray-600">
            Standard sheet prices include any minimum charge. Confirm rush and same-day service for your size.
            {config?.closure?.closed && <> {config.closure.message ?? 'Checkout is paused while the shop is closed.'}</>}
          </p>
          {config && !isError ? <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[30rem] border-separate border-spacing-0 text-left text-sm">
              <caption className="sr-only">DTF gang sheet price by length and roll width</caption>
              <thead>
                <tr className="text-xs uppercase tracking-wider text-gray-600">
                  <th scope="col" className="pb-2 pr-4 font-semibold">Length</th>
                  {rolls.map((w) => (
                    <th key={w.in} scope="col" className="pb-2 pr-4 font-semibold">{w.in}&quot; wide</th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-gray-900">
                {lengths.map((ft) => (
                  <tr key={ft} className="border-t border-gray-200">
                    <th scope="row" className="py-3 pr-4 font-semibold">
                      {ft} {ft === 1 ? 'foot' : 'feet'}
                    </th>
                    {rolls.map((w) => (
                      <td key={w.in} className="py-3 pr-4">
                        {sheetCents(w, ft, 'standard') === null
                          ? <a className="font-semibold text-orange-700 underline" href={`tel:${BUSINESS.phoneE164}`}>Request quote</a>
                          : sheetLabel(w, ft, 'standard')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div> : <p className="mt-4 text-gray-700" role="status">
            {isError ? 'We could not load current prices. Please call for a quote.' : 'Loading current prices…'}
          </p>}
          <p className="mt-4 text-sm text-gray-600">
            {shipping} For special sizes or orders that require confirmation, call{' '}
            <a href={`tel:${BUSINESS.phoneE164}`} className="font-semibold text-orange-700 underline">{BUSINESS.phone}</a>.
          </p>
        </div>
      </section>

      {/* ── Who it suits ──────────────────────────────────────────────── */}
      <section className="mx-auto max-w-5xl px-4 py-12">
        <h2 className="font-display text-2xl font-black text-gray-900">When DTF is the right call</h2>
        <ul className="mt-5 grid gap-3 sm:grid-cols-2">
          {[
            'Lots of different designs in one order — every name, number or logo can differ at no extra cost.',
            'Small runs. No setup fee means 6 shirts costs what 6 shirts should cost.',
            'Full-colour artwork, gradients and photographs, which screen printing charges per colour for.',
            'Mixed garments — cotton tees, poly jerseys, canvas totes and caps all take the same transfer.',
            'You press them yourself, on your own schedule, as orders come in.',
            'Reorders: keep the leftover film and press more whenever you need them.',
          ].map((t) => (
            <li key={t} className="flex gap-2.5 text-gray-700">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-gray-600">
          Running one or two colours across a few hundred shirts instead? Screen printing is cheaper at that
          volume &mdash; <Link to="/quote" className="font-semibold text-orange-700 underline">get a printing quote</Link>{' '}
          and we will tell you honestly which way is less money.
        </p>
      </section>

      {/* ── FAQ: the extractable half ──────────────────────────────────── */}
      <section className="border-t border-gray-200 bg-white">
        <div className="mx-auto max-w-3xl px-4 py-12">
          <h2 className="font-display text-2xl font-black text-gray-900">DTF questions we actually get</h2>
          <dl className="mt-6 divide-y divide-gray-200">
            {faq.map((f) => (
              <div key={f.q} className="py-5">
                <dt className="font-display text-base font-bold text-gray-900">{f.q}</dt>
                <dd className="mt-1.5 text-gray-700">{f.a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ── Close ──────────────────────────────────────────────────────── */}
      <section className="bg-orange-600 text-white">
        <div className="mx-auto max-w-5xl px-4 py-12 text-center">
          <h2 className="font-display text-2xl font-black sm:text-3xl">Build your sheet now</h2>
          <p className="mx-auto mt-3 max-w-xl text-orange-50">
            Lay out your designs, check the price and choose pickup in {LOCATION.addressLocality} or shipping at checkout.
          </p>
          <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              to="/dtf"
              className="inline-flex items-center justify-center rounded-full bg-white px-7 py-3.5 font-bold text-orange-700 hover:bg-orange-50"
            >
              Start a gang sheet
            </Link>
            <a
              href={`tel:${BUSINESS.phoneE164}`}
              className="inline-flex items-center justify-center gap-2 rounded-full border border-white/40 px-7 py-3.5 font-semibold hover:bg-white/10"
            >
              <Phone className="h-4 w-4" />
              Talk to a person
            </a>
          </div>
        </div>
      </section>
    </Layout>
  );
}
