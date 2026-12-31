import { useEffect, useState } from 'react';
import { Calculator, Loader2, RotateCcw, Save, Truck } from 'lucide-react';
import KolorMatrixEditor, { type KolorMatrix, supplierProblem } from './KolorMatrixEditor';

interface Service {
  name: string;
  rates: (number | null)[];
  blank: number;
  material: number | null;
  minutes: number;
  setupMinutes: number;
  setupCost: number;
  handling: number;
  target: number;
  waste: number;
  minimum: number;
}
interface Config {
  kolormatrix: KolorMatrix;
  services: Record<string, Service>;
  rules: Record<string, number>;
  backRates: number[];
}
interface Snapshot { version: number; config: Config }
interface Job {
  service: string;
  quantity: number;
  speed: string;
  colors?: number;
  stitches?: number;
  digitize?: boolean;
  standalone?: boolean;
  vinylColors?: number;
  glitter?: boolean;
  personalize?: boolean;
  extra: number;
  extraCost: number;
  extraMinutes: number;
  once: number;
  onceCost: number;
  rushCost: number;
}
type Estimate = { quoteRequired: true; reason: string } | {
  quoteRequired?: false;
  totalCents: number;
  listCents: number;
  costCents: number;
  floorCents: number;
  feeCents: number;
  contributionCents: number;
  marginPct: number;
  setupCents: number;
  rushCents: number;
  machineHours: number;
  purchase?: Purchase;
};

const endpoint = '/api/admin/shop-pricing';
const quantities = [1, 6, 12, 24, 50, 100];
const speeds = ['standard', 'rush', 'hot_rush'];
const speedLabels = ['Standard', 'Next day', 'Same day'];
const groups = {
  'Printed shirts': ['dtf', 'screen'],
  'Embroidery': ['polo', 'cap', 'stitch'],
  'Heat-transfer vinyl': ['small', 'large', 'name', 'number', 'pair'],
  'Sublimation': ['poly', 'mug', 'tumbler'],
  'Cut transfers': ['x4', 'x10', 'x11'],
  'Gang sheets': ['g12', 'g22', 'g34'],
};
const roll = (id: string) => groups['Gang sheets'].includes(id);
const vinyl = (id: string) => groups['Heat-transfer vinyl'].includes(id);
const embroidery = (id: string) => groups.Embroidery.includes(id);
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents: number) => currency.format(cents / 100);
const selectClass = 'mt-1.5 block min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-base font-medium text-gray-900 focus:ring-2 focus:ring-orange-400';
const grid = 'grid grid-cols-2 gap-3 sm:grid-cols-3';
const help = 'text-sm leading-5 text-gray-600';
const label = 'block min-w-0 text-xs font-semibold text-gray-700';

async function request<T>(method: string, body?: string, signal?: AbortSignal, previewPath = '/preview'): Promise<T> {
  const token = localStorage.getItem('tsb_token');
  const response = await fetch(endpoint + (method === 'POST' ? previewPath : ''), {
    method, body, signal, cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') },
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    if (response.status === 409) throw new Error('Another admin saved changes. Reload the latest pricing before editing again.');
    throw new Error(detail?.error || 'Could not access shop pricing. Check your sign-in and retry.');
  }
  return response.json();
}

function newJob(service: string): Job {
  return {
    service, quantity: roll(service) ? 5 : 24, speed: 'standard',
    ...(service === 'screen' && { colors: 1 }),
    ...(embroidery(service) && { stitches: 8000, digitize: true }),
    ...(vinyl(service) && { standalone: true, vinylColors: 1, glitter: false }),
    ...(['mug', 'tumbler'].includes(service) && { personalize: false }),
    extra: 0, extraCost: 0, extraMinutes: 0, once: 0, onceCost: 0, rushCost: 0,
  };
}

function Field({ title, value, onChange, min = 0, max = 100000, whole, optional }: {
  title: string;
  value: number | null;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  whole?: boolean;
  optional?: boolean;
}) {
  // NaN represents an incomplete entry. Only explicitly optional supplier
  // inputs may convert an empty value to null (quote required).
  return (
    <label className={label}>
      {title}
      <input type="number" inputMode={whole ? 'numeric' : 'decimal'} min={min} max={max} step={whole ? 1 : 'any'}
        required={!optional} value={value != null && Number.isFinite(value) ? value : ''}
        placeholder={optional ? 'Quote' : undefined}
        onChange={e => onChange(e.currentTarget.valueAsNumber)}
        className="mt-1.5 block min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-base font-medium tabular-nums text-gray-900 invalid:border-red-500 invalid:bg-red-50 focus:ring-2 focus:ring-orange-400"
      />
    </label>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
      <h3 className="text-base font-bold text-gray-900">{title}</h3>
      {children}
    </section>
  );
}

function RateFields({ rates, bySpeed, onChange }: {
  rates: (number | null)[];
  bySpeed?: boolean;
  onChange: (rates: (number | null)[]) => void;
}) {
  return (
    <div className={grid}>
      {rates.map((rate, i) => rate === null ? null : (
        <Field key={i} title={bySpeed ? String(speedLabels[i]) : quantities[i] + (i === 0 ? ' piece' : ' pieces')}
          value={rate} min={0.01} onChange={v => onChange(rates.map((r, index) => i === index ? v : r))} />
      ))}
    </div>
  );
}

function CostFields({ service, item, onChange, km, showSupplier }: {
  km: KolorMatrix; showSupplier: () => void;
  service: string; item: Service; onChange: (value: Partial<Service>) => void;
}) {
  const per = roll(service) ? 'ft' : 'item';
  const wide = service==='g22' || service==='g34';
  const linked = (km.allocations[service] ?? 0) > 0;
  const vinylLinked = vinyl(service) && linked;
  const screenLinked = service==='screen' && linked;
  const glitterLinked = vinyl(service) && !!km.allocations.glitter;
  return (
    <Section title="Costs and margin">
      {(wide || linked || glitterLinked) && <div className="rounded-lg bg-orange-50 px-3 py-2 text-sm text-orange-950">
        {wide ? 'KolorMatrix supplies the film. Pickup is included once, separately from handling.'
          : screenLinked ? 'KolorMatrix supplies the screen price. Disable the link to use a separate cost per screen.'
          : vinyl(service) ? (vinylLinked ? 'Material cost comes from KolorMatrix vinyl usage. ' : '') +
            (glitterLinked ? 'Glitter uses its own linked vinyl cost.' : '')
          : 'KolorMatrix paper adds to the material cost. Enter other supplies below.'}
        {' '}<button type="button" className="font-semibold underline" onClick={showSupplier}>Edit supplier</button>
      </div>}
      <div className={grid}>
        <Field title={'Blank ($/' + per + ')'} value={item.blank} onChange={blank => onChange({ blank })} />
        {!wide && !vinylLinked && <Field title={'Material ($/' + per + ')'} value={item.material} onChange={material => onChange({ material })} />}
        <Field title={'Labor (min/' + per + ')'} max={10000} value={item.minutes} onChange={minutes => onChange({ minutes })} />
        <Field title="Setup (min/job)" max={10000} value={item.setupMinutes} onChange={setupMinutes => onChange({ setupMinutes })} />
        {!screenLinked && <Field title={service === 'screen' ? 'Cost per screen ($)' : 'Other cost ($/job)'} value={item.setupCost} onChange={setupCost => onChange({ setupCost })} />}
        <Field title="Handling ($/job)" value={item.handling} onChange={handling => onChange({ handling })} />
        <Field title="Waste (%)" value={item.waste} max={100} onChange={waste => onChange({ waste })} />
        <Field title="Target margin (%)" value={item.target} max={100} onChange={target => onChange({ target })} />
        <Field title="Order minimum ($)" value={item.minimum} onChange={minimum => onChange({ minimum })} />
      </div>
      <p className={help}>Use actual costs. Waste applies to blanks and materials. Margin is the share left after job costs and payment fees to cover overhead and profit.</p>
    </Section>
  );
}

type Purchase = {
  subtotalCents: number; discountPct: number; discountCents: number; allowanceCents: number;
  pickupCents: number; totalCents: number; paused: boolean; sheetCount: number;
};
type Sheet = { service: string; feet: number; speed: string; count: number };
const sampleSheet = (): Sheet => ({service:'g22', feet:5, speed:'standard', count:1});

function PurchaseRows({ purchase }: { purchase: Purchase }) {
  const rows = [
    ['Film subtotal',purchase.subtotalCents],
    ['Volume savings (' + purchase.discountPct + '%)',-purchase.discountCents || 0],
    ['Purchase allowance',purchase.allowanceCents],
    ['One pickup',purchase.pickupCents],
    ['Supplier cost with pickup',purchase.totalCents],
  ] as const;
  return <dl className="space-y-2 text-sm text-gray-700">
    {rows.map(([title,value]) => (
      <div key={title} className="flex flex-wrap justify-between gap-1 last:border-t last:border-gray-200 last:pt-2 last:font-bold">
        <dt>{title}</dt><dd className="font-semibold tabular-nums">{money(value)}</dd>
      </div>
    ))}
  </dl>;
}

function PurchasePreview({ config, invalid }: {config: Config; invalid: string}) {
  const [lines, setLines] = useState<Sheet[]>([sampleSheet()]);
  const [response, setResponse] = useState<{payload:string; data?:Purchase; error?:string}>();
  const bad = lines.some(l => !Number.isInteger(l.feet) || l.feet<1 || l.feet>20 ||
    !Number.isInteger(l.count) || l.count<1 || l.count>1000);
  const payload = bad || invalid ? '' : JSON.stringify({config,lines});
  useEffect(() => {
    if (!payload) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<Purchase>('POST',payload,controller.signal,'/supplier-preview');
        if (!controller.signal.aborted) setResponse({payload,data});
      } catch (e) {
        if (!controller.signal.aborted) setResponse({payload,error:e instanceof Error?e.message:'Preview unavailable.'});
      }
    },250);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [payload]);
  const current = response?.payload === payload ? response : undefined;
  const result = current?.data;
  return (
    <aside id="supplier-preview" className="min-w-0 scroll-mt-40 space-y-3 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
      <h3 className="flex items-center gap-2 font-bold text-gray-900"><Calculator size={19}/> Test a supplier order</h3>
      <p className={help}>Combine sheets for one pickup. This preview uses your draft rates and never places an order.</p>
      {lines.map((line,i) => {
        const change = (patch:Partial<Sheet>) => setLines(rows=>rows.map((r,j)=>j===i?{...r,...patch}:r));
        return <fieldset key={i} className="min-w-0 rounded-lg bg-gray-50 px-3 pb-3 pt-2">
          <div className="mb-2 flex items-center justify-between text-sm font-semibold">
            <span>Sheet type {i+1}</span>
            {lines.length>1 && <button type="button" className="px-1 py-1 text-xs font-semibold text-orange-800 underline"
              onClick={()=>setLines(rows=>rows.filter((_,j)=>j!==i))} aria-label={'Remove sheet type '+(i+1)}>Remove</button>}
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <label className={label}>Roll width
              <select className={selectClass} value={line.service} onChange={e=>change({service:e.target.value})}>
                <option value="g22">22″</option><option value="g34">34″</option>
              </select>
            </label>
            <label className={label}>Speed
              <select className={selectClass} value={line.speed} onChange={e=>change({speed:e.target.value})}>
                <option value="standard">Standard</option><option value="rush">Rush</option><option value="hot_rush">Hot Rush</option>
              </select>
            </label>
            <Field title="Feet per sheet" min={1} max={20} whole value={line.feet} onChange={feet=>change({feet})}/>
            <Field title="Sheets" min={1} max={1000} whole value={line.count} onChange={count=>change({count})}/>
          </div>
        </fieldset>;
      })}
      <button type="button" disabled={lines.length>=20} onClick={()=>setLines(rows=>[...rows,sampleSheet()])}
        className="flex min-h-10 items-center rounded-lg border border-gray-300 px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50">
        + Add sheet type
      </button>
      <div aria-live="polite" className="space-y-3">
        {result ? <>
          {result.paused && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Estimate only. At least one selected option is paused for customers.</p>}
          <div className="rounded-lg bg-gray-900 p-4 text-white">
            <div className="text-xs font-bold uppercase tracking-wider text-orange-300">Estimated cost for {result.sheetCount} {result.sheetCount===1?'sheet':'sheets'}</div>
            <strong className="mt-1 block break-words text-3xl font-bold tabular-nums">{money(result.totalCents)}</strong>
          </div>
          <PurchaseRows purchase={result} />
        </> : <p className={help}>{invalid ? 'Correct the highlighted pricing fields.' : bad ? 'Use 1–20 feet and 1–1,000 whole sheets per type.' : current?.error || 'Calculating…'}</p>}
      </div>
      <p className={help}>Excludes TSB handling, profit and customer delivery. Checkout calculates each individual order separately.</p>
    </aside>
  );
}


function Totals({ result, quantity, perFoot }: { result: Estimate; quantity: number; perFoot: boolean }) {
  if (result.quoteRequired) return <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{result.reason}</p>;
  const rows = [
    ['List with extras', result.listCents], ['Cost floor', result.floorCents],
    ['Production costs', result.costCents], ['Payment fees', result.feeCents], ['Contribution', result.contributionCents],
  ] as const;
  return (
    <>
      <div className="rounded-lg bg-gray-900 p-4 text-white">
        <div className="text-xs font-bold uppercase tracking-wider text-orange-300">Pickup total before tax</div>
        <strong className="mt-1 block break-words text-3xl font-bold tabular-nums">{money(result.totalCents)}</strong>
        <div className="mt-1 text-sm text-gray-200">
          {money(result.totalCents / quantity)} {perFoot ? 'per foot' : 'each'} on average
        </div>
      </div>
      {result.floorCents > result.listCents && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          The cost floor adds <strong>{money(result.floorCents - result.listCents)}</strong> to the list price to meet the margin target.
        </p>
      )}
      {result.totalCents > Math.max(result.floorCents,result.listCents) && <p className={help}>The total matches a shorter sheet or slower turnaround so extra length or faster service never costs less.</p>}
      {result.purchase && <details className="space-y-2 text-sm">
        <summary className="cursor-pointer font-semibold">KolorMatrix costs · {money(result.purchase.totalCents)}</summary>
        <PurchaseRows purchase={result.purchase}/>
      </details>}
      {(result.setupCents > 0 || result.rushCents > 0 || result.machineHours > 0) && (
        <p className={help}>
          {result.setupCents > 0 && 'Setup and one-time charges ' + money(result.setupCents) + '. '}
          {result.rushCents > 0 && 'Rush charge ' + money(result.rushCents) + '. '}
          {result.machineHours > 0 && 'Machine time ' + result.machineHours.toFixed(2) + ' hr.'}
        </p>
      )}
      <dl className="space-y-2 text-sm text-gray-700">
        {rows.map(([name, cents]) => (
          <div key={name} className="flex flex-wrap justify-between gap-1">
            <dt>{name}</dt><dd className="font-semibold tabular-nums">{money(cents)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-1 border-t border-gray-200 pt-2 text-base font-bold text-green-800">
          <dt>Margin</dt><dd>{result.marginPct.toFixed(1)}%</dd>
        </div>
      </dl>
    </>
  );
}

const ruleGroups = {
  'Labor, payments and rush': {
    labor: 'Labor ($/hr)', card: 'Payment fee (%)', fixed: 'Fixed fee ($)',
    nextDay: 'Next day (%)', sameDay: 'Same day (%)',
  },
  'Embroidery': {
    digitize: 'Digitizing price ($)', digitizeCost: 'Digitizing cost ($)', includedStitches: 'Stitches included',
    stitchIncrement: 'Extra 1,000 ($)', spm: 'Stitches/min', machine: 'Machine ($/hr)',
  },
  'Embroidery extras and monograms': {
    capBack: 'Cap back ($)', capBackCost: 'Cap back cost ($)',
    capFee: 'Own cap ($)', capFeeCost: 'Own cap cost ($)',
    lettering: 'Lettering per line ($)', letteringCost: 'Lettering per line cost ($)',
    mono0: '½ in line 1 ($)', mono0Cost: '½ in line 1 cost ($)',
    monoExtra0: '½ in line 2 ($)', monoExtra0Cost: '½ in line 2 cost ($)',
    mono1: '1 in line 1 ($)', mono1Cost: '1 in line 1 cost ($)',
    monoExtra1: '1 in line 2 ($)', monoExtra1Cost: '1 in line 2 cost ($)',
    mono2: '2 in line 1 ($)', mono2Cost: '2 in line 1 cost ($)',
    monoExtra2: '2 in line 2 ($)', monoExtra2Cost: '2 in line 2 cost ($)',
    mono3: '3 in line 1 ($)', mono3Cost: '3 in line 1 cost ($)',
    monoExtra3: '3 in line 2 ($)', monoExtra3Cost: '3 in line 2 cost ($)',
    mono4: '4 in line 1 ($)', mono4Cost: '4 in line 1 cost ($)',
    monoExtra4: '4 in line 2 ($)', monoExtra4Cost: '4 in line 2 cost ($)',
  },
  'Each additional screen': {
    screenSetup: 'Setup price ($)', screenPrint: 'Print price ($/item)', screenInk: 'Ink cost ($/item)', screenMinutes: 'Labor (min/item)',
  },
  'Add-on prices': {
    smallLogo: 'Small print ($)', pressOnly: 'Press only ($)', complexVinyl: 'Complex HTV ($)',
    extraColor: 'Extra HTV color ($)', glitter: 'Glitter HTV ($)', giftName: 'Gift name ($)',
    artMin: 'Artwork low ($)', artMax: 'Artwork high ($)', allOver: 'All-over print ($)',
  },
};

function limits(key: string) {
  const whole = key === 'spm' || key === 'includedStitches';
  return {
    min: whole || key === 'digitize' ? 1 : key === 'pressOnly' ? 0.01 : 0,
    max: ['nextDay', 'sameDay', 'card', 'waste', 'target'].includes(key) ? 100 :
      ['setupMinutes', 'minutes'].includes(key) ? 10000 :
      key === 'quantity' ? 1000000 : key === 'colors' ? 60 : key === 'stitches' ? 500000 : 100000,
    whole,
  };
}
function valid(key: string, value: number) {
  const { min, max, whole } = limits(key);
  return Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value));
}
function rateProblem(rates: (number | null)[], perFoot: boolean) {
  let previous = 0;
  for (const [i, rate] of rates.entries()) {
    if (rate === null) continue;
    if (!valid('rate', rate) || rate < 0.01) return 'Enter a price from $0.01 to $100,000.';
    const subtotal = Math.round(rate * (perFoot ? 1 : quantities[i]!) * 100 + 1e-7);
    if (subtotal < previous) return perFoot
      ? 'Faster service cannot cost less per foot.'
      : 'Check the price at ' + quantities[i] + ' pieces. Its total is below the previous quantity.';
    previous = subtotal;
  }
  return '';
}

// Validate every service before saving. A problem in a hidden service must
// remain visible even after switching the selector to a different product.
function problem(config: Config) {
  const supplierError = supplierProblem(config.kolormatrix);
  if (supplierError) return 'KolorMatrix · ' + supplierError;
  const { rules } = config;
  for (const fields of Object.values(ruleGroups)) {
    for (const [key, title] of Object.entries(fields)) {
      if (!valid(key, rules[key]!)) return 'Check ' + title + ' under shared settings.';
    }
  }
  if (rules.artMax! < rules.artMin!) return 'Artwork high must be at least artwork low.';
  if (rules.sameDay! < rules.nextDay!) return 'Same-day rush must be at least the next-day rate.';
  const back = rateProblem(config.backRates, false);
  if (back) return 'Full-back print · ' + back;
  for (const [id, s] of Object.entries(config.services)) {
    const prefix = s.name + ' · ';
    const message = rateProblem(s.rates, roll(id));
    if (message) return prefix + message;
    for (const key of ['blank', 'minutes', 'setupMinutes', 'setupCost', 'handling', 'target', 'waste', 'minimum', 'material'] as const) {
      if (key === 'material' && (id==='g22' || id==='g34')) continue;
      if (!valid(key, s[key]!)) return prefix + 'Check the highlighted costs and margin fields.';
    }
    if (s.target + rules.card! >= 100) return prefix + 'Target margin plus payment fee must be below 100%.';
  }
  return '';
}

function SharedSettings({ config, update }: { config: Config; update: (next: Config) => void }) {
  return (
    <details className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
      <summary className="cursor-pointer font-bold text-gray-900">Shared settings and add-ons</summary>
      <p className={help + ' mt-2'}>Changes apply across services. Rush percentages apply to production. Gang sheets have their own rates by deadline.</p>
      {Object.entries(ruleGroups).map(([group, fields]) => (
        <div key={group} className="mt-4 space-y-2 border-t border-gray-200 pt-4">
          <h4 className="text-sm font-bold text-gray-900">{group}</h4>
          {group === 'Add-on prices' && <p className={help}>Enter optional work in the preview using the extra price and cost fields.</p>}
          <div className={grid}>
            {Object.entries(fields).map(([key, title]) => (
              <Field key={key} title={title} value={config.rules[key]!} {...limits(key)}
                onChange={v => update({ ...config, rules: { ...config.rules, [key]: v } })} />
            ))}
          </div>
        </div>
      ))}
      <h4 className="mb-2 mt-4 border-t border-gray-200 pt-4 text-sm font-bold text-gray-900">Full-back DTF print ($/item)</h4>
      <RateFields rates={config.backRates} onChange={rates => update({ ...config, backRates: rates.map(r => r!) })} />
    </details>
  );
}

function Preview({ config, input, change, invalid }: {
  config: Config; input: Job; change: (patch: Partial<Job>) => void; invalid: string;
}) {
  const [response, setResponse] = useState<{ payload: string; result?: Estimate; error?: string }>();
  const [retry, setRetry] = useState(0);
  const { service, quantity, speed } = input;
  const perFoot = roll(service);
  const invalidInput = Object.entries(input).some(([key, value]) =>
    typeof value === 'number' && (!valid(key, value) || (['quantity', 'colors', 'stitches'].includes(key) && (!Number.isInteger(value) || value < 1))));
  const payload = invalid || invalidInput ? '' : JSON.stringify({ config, input });

  // Preview goes through the same server calculator as saved pricing. Key by
  // the complete request so an old quote cannot flash against a new service.
  useEffect(() => {
    if (!payload) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await request<Estimate>('POST', payload, controller.signal);
        if (!controller.signal.aborted) setResponse({ payload, result });
      } catch (err) {
        if (!controller.signal.aborted) setResponse({ payload, error: err instanceof Error ? err.message : 'Preview unavailable.' });
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [payload, retry]);

  return (
    <aside id="shop-quote-preview" className="min-w-0 scroll-mt-36 space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
      <div>
        <h3 className="flex items-center gap-2 font-bold text-gray-900"><Calculator className="h-5 w-5 text-orange-600" /> Test a quote</h3>
        <p className={help + ' mt-1'}>Uses your draft. The sample order stays out of saved pricing.</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field title={perFoot ? 'Length (ft)' : 'Quantity'} min={1} max={1000000} whole value={quantity} onChange={q => change({ quantity: q })} />
        <label className={label}>Turnaround
          <select value={speed} onChange={e => change({ speed: e.target.value, rushCost: 0 })} className={selectClass}>
            {speeds.map((key, i) => <option key={key} value={key}>{speedLabels[i]}</option>)}
          </select>
        </label>
      </div>
      {service === 'screen' && <Field title="Screens per shirt, including any underbase" value={input.colors!} min={1} max={60} whole onChange={colors => change({ colors })} />}
      {embroidery(service) && (
        <>
          <Field title="Stitches per item" value={input.stitches!} min={1} max={500000} whole onChange={stitches => change({ stitches })} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5 accent-orange-600" checked={input.digitize} onChange={e => change({ digitize: e.target.checked })} />
            Include one-time digitizing
          </label>
        </>
      )}
      {['mug', 'tumbler'].includes(service) && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={input.personalize} onChange={e => change({ personalize: e.target.checked })} /> Personalized name
      </label>}
      {vinyl(service) && <>
        <Field title="Vinyl colors" min={1} max={6} whole value={input.vinylColors!} onChange={vinylColors=>change({vinylColors})} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={input.glitter} onChange={e => change({ glitter: e.target.checked })} /> Glitter finish
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-orange-600" checked={input.standalone} onChange={e => change({ standalone: e.target.checked })} />
          Apply standalone order minimum
        </label>
      </>}
      <details>
        <summary className="cursor-pointer text-sm font-semibold text-gray-800">Extra charges and costs</summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field title={perFoot ? 'Extra price ($/ft)' : 'Extra price each ($)'} value={input.extra} onChange={extra => change({ extra })} />
          <Field title={perFoot ? 'Extra cost ($/ft)' : 'Extra cost each ($)'} value={input.extraCost} onChange={extraCost => change({ extraCost })} />
          <Field title="One-time price ($)" value={input.once} onChange={once => change({ once })} />
          <Field title="One-time cost ($)" value={input.onceCost} onChange={onceCost => change({ onceCost })} />
          <Field title={perFoot ? 'Extra min/ft' : 'Extra min/item'} value={input.extraMinutes} onChange={extraMinutes => change({ extraMinutes })} />
          {speed !== 'standard' && <Field title="Rush cost ($)" value={input.rushCost} onChange={rushCost => change({ rushCost })} />}
        </div>
      </details>
      <div role="status" className="space-y-3">
        {invalid || invalidInput ? <p className="text-sm text-red-700">{invalid || 'Check the sample order fields.'}</p>
          : response?.payload !== payload ? <p className={help}>Calculating…</p>
          : response.result ? <Totals result={response.result} quantity={quantity} perFoot={perFoot} />
          : <div className="text-sm text-red-700">{response.error} <button type="button" className="underline" onClick={() => { setResponse(undefined); setRetry(r => r + 1); }}>Retry</button></div>}
      </div>
    </aside>
  );
}

export default function ShopPricingAdmin() {
  const [supplierTab, setSupplierTab] = useState(() =>
    new URLSearchParams(window.location.search).get('supplier') === 'kolormatrix');
  const showPanel = (show: boolean) => {
    setSupplierTab(show);
    const url = new URL(window.location.href);
    if (show) url.searchParams.set('supplier','kolormatrix');
    else url.searchParams.delete('supplier');
    window.history.replaceState(window.history.state, '', url);
    document.getElementById('shop-pricing-title')?.scrollIntoView({block:'start'});
  };
  const [saved, setSaved] = useState<Snapshot>();
  const [draft, setDraft] = useState<Config>();
  const [job, setJob] = useState(() => newJob('dtf'));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const dirty = JSON.stringify(saved?.config) !== JSON.stringify(draft);

  function accept(snapshot: Snapshot) {
    setSaved(snapshot);
    setDraft(snapshot.config);
  }
  async function load(signal?: AbortSignal) {
    setBusy(true); setError(''); setNotice('');
    try {
      const snapshot = await request<Snapshot>('GET', undefined, signal);
      if (!signal?.aborted) accept(snapshot);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'Unable to load shop pricing.');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = ''; }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!draft || !saved) return busy
    ? <div className="flex items-center justify-center gap-2 py-12"><Loader2 className="h-5 w-5 animate-spin text-orange-600" /> Loading shop pricing…</div>
    : <div role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-800">{error} <button type="button" className="font-bold underline" onClick={() => load()}>Retry</button></div>;

  const id = job.service;
  const item = draft.services[id]!;
  const invalid = problem(draft);
  const update = (config: Config) => { setDraft(config); setNotice(''); };
  const editItem = (patch: Partial<Service>) => update({
    ...draft, services: { ...draft.services, [id]: { ...item, ...patch } },
  });
  const modified = Object.keys(draft.services).filter(key => JSON.stringify(draft.services[key]) !== JSON.stringify(saved.config.services[key]));
  const shared = JSON.stringify(draft.rules) !== JSON.stringify(saved.config.rules) || JSON.stringify(draft.backRates) !== JSON.stringify(saved.config.backRates);
  const supplierChanged = JSON.stringify(draft.kolormatrix) !== JSON.stringify(saved.config.kolormatrix);
  const summary = [...(supplierChanged?['KolorMatrix']:[]), ...modified.map(key => draft.services[key]!.name), ...(shared ? ['Shared settings'] : [])].join(', ');

  async function save() {
    if (!saved || !draft || !dirty || busy || invalid) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await request<Snapshot>('PUT', JSON.stringify({ config: draft, version: saved.version }));
      accept(next);
      setNotice('Shop pricing saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save shop pricing.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 space-y-4">
      <div>
        <h2 id="shop-pricing-title" className="scroll-mt-24 font-display text-2xl font-bold tracking-tight text-gray-900">Shop pricing</h2>
        <p className={help + ' mt-1'}>Edit prices, production costs and margins for {Object.keys(draft.services).length} services. Preview changes before saving.</p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Pricing panels">
        <button type="button" aria-pressed={!supplierTab} onClick={()=>showPanel(false)}
          className={'min-h-11 rounded-lg px-4 text-sm font-semibold '+(!supplierTab?'bg-gray-900 text-white':'border border-gray-300 bg-white text-gray-800')}>Services</button>
        <button type="button" aria-pressed={supplierTab} onClick={()=>showPanel(true)}
          className={'flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold '+(supplierTab?'bg-gray-900 text-white':'border border-gray-300 bg-white text-gray-800')}>
          <Truck size={17} aria-hidden/> KolorMatrix supplier{supplierChanged?' *':''}
        </button>
      </div>
      <div className="sticky top-14 z-10 space-y-2 rounded-xl border border-gray-200 bg-white p-3 shadow-sm md:top-16">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={'text-xs font-semibold ' + (dirty ? 'text-amber-800' : 'text-green-800')} role="status">
            {dirty ? 'Unsaved changes' : notice || 'Version ' + saved.version}
          </span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="flex min-h-10 items-center gap-1.5 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-700 disabled:opacity-50"
              disabled={busy} onClick={() => { if (!dirty || window.confirm('Discard all unsaved pricing changes and reload?')) void load(); }}>
              <RotateCcw className="h-4 w-4" /> {dirty ? 'Discard' : 'Reload'}
            </button>
            <button type="button" className="flex min-h-10 items-center gap-1.5 rounded-lg bg-orange-600 px-3 text-sm font-bold text-white hover:bg-orange-700 disabled:opacity-50"
              disabled={busy || !dirty || !!invalid} onClick={save}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save pricing
            </button>
          </div>
        </div>
        {dirty && <p className="max-h-14 overflow-auto text-xs text-gray-600">Saving all edits · {summary}</p>}
        {(error || invalid) && <p role="alert" className="text-sm font-medium text-red-700">{error || invalid}</p>}
      </div>
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        {supplierTab ? <>
          <button type="button" onClick={()=>document.getElementById('supplier-preview')?.scrollIntoView()} className="text-sm font-semibold text-orange-800 underline lg:hidden">
            Test a supplier order ↓
          </button>
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <KolorMatrixEditor value={draft.kolormatrix} onChange={kolormatrix=>update({...draft,kolormatrix})}/>
            <div className="min-w-0 lg:sticky lg:top-44">
              <PurchasePreview config={draft} invalid={invalid} />
            </div>
          </div>
        </> : <>
        <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className={label}>Service
            <select value={id} className={selectClass} onChange={e => setJob(newJob(e.target.value))}>
              {Object.entries(groups).map(([group, keys]) => (
                <optgroup key={group} label={group}>
                  {keys.map(key => <option key={key} value={key}>{draft.services[key]!.name}{modified.includes(key) ? ' *' : ''}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <button type="button" className="text-left text-sm font-semibold text-orange-800 underline lg:hidden"
            onClick={() => document.getElementById('shop-quote-preview')?.scrollIntoView()}>Jump to preview ↓</button>
        </div>
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <Section title={roll(id) ? 'Selling price per foot ($)' : 'Selling price per item ($)'}>
              <p className={help}>{roll(id)
                ? 'Turnaround is built into the rate. Quote lengths over 20 feet manually.'
                : (id === 'screen' ? 'One color, one location. Quote fewer than 24 separately. ' : '')
                  + 'Order totals rise evenly between quantities. The 100-piece price continues through 249.'}</p>
              <RateFields rates={item.rates} bySpeed={roll(id)} onChange={rates => editItem({ rates })} />
              {embroidery(id) && <p className={help}>One logo up to {draft.rules.includedStitches?.toLocaleString()} stitches. Digitizing and additional stitches are priced separately.</p>}
              {vinyl(id) && <p className={help}>Decoration only. The standalone minimum applies once per order.</p>}
            </Section>
            <CostFields km={draft.kolormatrix} showSupplier={()=>showPanel(true)} service={id} item={item} onChange={editItem} />
            <SharedSettings config={draft} update={update} />
          </div>
          <div className="min-w-0 lg:sticky lg:top-44">
            <Preview config={draft} input={job} change={patch => setJob({ ...job, ...patch })} invalid={invalid} />
          </div>
        </div>
        </>}
      </fieldset>
    </section>
  );
}
