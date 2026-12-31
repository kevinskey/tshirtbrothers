import { ExternalLink, Plus, Trash2 } from 'lucide-react';

type Roll = {
  enabled: boolean;
  costs: (number | null)[];
  oneFootRush: number | null;
  available: boolean[];
};
export type KolorMatrix = {
  available: boolean;
  dtfAvailable: boolean;
  pickupFee: number;
  purchasePct: number;
  discounts: { threshold: number; percent: number }[];
  g22: Roll;
  g34: Roll;
  supplies: Record<string, { cost: number; available: boolean }>;
  allocations: Record<string, number>;
};

const rolls = { g22: '22″', g34: '34″' } as const;
const speeds = ['Standard', 'Rush', 'Hot Rush'];
const supplies = {
  screen: 'New 20″ × 24″ screen ($)',
  vinyl: '20″ vinyl ($/ft)',
  glitter: '20″ glitter vinyl ($/ft)',
  paper: 'Letter paper ($/100 sheets)',
};
const vinylCuts = {
  small: 'Small logo', large: 'Large graphic', name: 'Name', number: 'Number',
  pair: 'Name + number', glitter: 'Glitter finish',
};
const paperItems = { poly: 'Polyester tee', mug: '11 oz mug', tumbler: '20 oz tumbler' };
const maxTiers = 12;
const minCost = 0.0001;
const panel = 'min-w-0 space-y-3 rounded-xl border border-gray-200 bg-white p-4 sm:p-5';
const title = 'text-base font-bold text-gray-900';
const help = 'text-sm leading-5 text-gray-600';
const grid = 'grid grid-cols-2 gap-3 sm:grid-cols-3';

const valid = (v: number, min = 0, max = 100000) => Number.isFinite(v) && v >= min && v <= max;
const cents = (v: number) => Math.round(v * 100 + 1e-7);

// The parent checks all supplier fields before preview or save, even if the
// supplier tab is hidden. A cleared required input stays NaN until corrected.
export function supplierProblem(value: KolorMatrix): string {
  if (!valid(value.pickupFee)) return 'Enter a pickup fee between $0 and $100,000.';
  if (!valid(value.purchasePct, 0, 100)) return 'Enter a purchase allowance between 0% and 100%.';
  for (const key of ['g22', 'g34'] as const) {
    const row = value[key];
    if ([...row.costs, row.oneFootRush].some(v => v !== null && !valid(v, minCost))) {
      return rolls[key] + ' DTF costs must be positive and at most $100,000. Clear an unknown rate.';
    }
  }
  if (value.discounts.length > maxTiers) return 'Use up to 12 volume discounts.';
  for (const [i, tier] of value.discounts.entries()) {
    const previous = value.discounts[i - 1];
    const prefix = 'Discount ' + (i + 1) + ' · ';
    if (!valid(tier.threshold, 0.01, 1000000)) return prefix + 'Enter a minimum between $0.01 and $1,000,000.';
    if (!valid(tier.percent, 0, 100) || tier.percent <= 0 || tier.percent >= 100) {
      return prefix + 'The discount must be greater than 0% and less than 100%.';
    }
    if (previous && cents(tier.threshold) <= cents(previous.threshold)) return prefix + 'Raise the minimum above the previous tier by at least one cent.';
    if (previous && tier.percent <= previous.percent) return prefix + 'Raise the percentage above the previous tier.';
  }
  for (const [key, name] of Object.entries(supplies)) {
    if (!valid(value.supplies[key]!.cost, minCost)) return name + ' must be positive and at most $100,000.';
  }
  if (![0, 1].includes(value.allocations.screen!)) return 'Check the screen printing link.';
  for (const [key, name] of Object.entries({ ...vinylCuts, ...paperItems })) {
    if (!valid(value.allocations[key]!, 0, 1000)) return name + ' usage must be between 0 and 1,000.';
  }
  return '';
}

function Amount({ label, value, onChange, min = 0, max = 100000, optional, placeholder, invalid }: {
  label: string; value: number | null; onChange: (next: number) => void;
  min?: number; max?: number; optional?: boolean; placeholder?: string; invalid?: boolean;
}) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-gray-700">
      {label}
      <input type="number" inputMode="decimal" step="any" min={min} max={max}
        required={!optional} placeholder={placeholder} aria-invalid={invalid}
        value={value !== null && Number.isFinite(value) ? value : ''}
        onChange={event => onChange(event.currentTarget.valueAsNumber)}
        className="mt-1.5 block min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-base font-medium tabular-nums text-gray-900 invalid:border-red-500 invalid:bg-red-50 focus:ring-2 focus:ring-orange-400 aria-[invalid=true]:border-red-500 aria-[invalid=true]:bg-red-50" />
    </label>
  );
}

function Toggle({ label, checked, onChange, accessibleName }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; accessibleName?: string;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-gray-800">
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-orange-600" checked={checked} aria-label={accessibleName}
        onChange={event => onChange(event.currentTarget.checked)} />
      {label}
    </label>
  );
}

function Status({ ready, children }: { ready: boolean; children: string }) {
  return <span className={'rounded-full px-2.5 py-1 text-xs font-semibold ' +
    (ready ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')}>{children}</span>;
}

function Width({ size, roll, running, update }: {
  size: string; roll: Roll; running: boolean; update: (next: Roll) => void;
}) {
  const active = running && roll.enabled;
  const optional = (amount: number) => Number.isNaN(amount) ? null : amount;
  const count = roll.costs.filter((n, i) => roll.available[i] && n !== null && valid(n, minCost)).length;
  const rushOnly = !!roll.available[1] && roll.costs[1] === null && roll.oneFootRush !== null && valid(roll.oneFootRush, minCost);
  return (
    <fieldset className="min-w-0 space-y-2 border-t border-gray-200 pt-2">
      <legend className="sr-only">{size} roll</legend>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Toggle label={'Enable ' + size + ' rolls'} checked={roll.enabled} onChange={enabled => update({ ...roll, enabled })} />
        <Status ready={active && (count > 0 || rushOnly)}>
          {!active ? 'Paused' : count ? count + ' of 3 rates ready' : rushOnly ? '1 ft Rush only' : 'Quote only'}
        </Status>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-3">
        {speeds.map((speed, i) => (
          <div key={speed} className="grid grid-cols-2 items-end gap-x-2 sm:block">
            <Toggle label={speed} accessibleName={size + ' ' + speed + ' available'} checked={roll.available[i]!}
              onChange={checked => update({ ...roll, available: roll.available.map((v, j) => i === j ? checked : v) })} />
            <Amount label={size + ' ' + speed + ' ($/ft)'} value={roll.costs[i]!} min={minCost} optional placeholder="Quote"
              onChange={next => update({ ...roll, costs: roll.costs.map((v, j) => i === j ? optional(next) : v) })} />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
        <Amount label={size + ' Rush · 1 ft only ($)'} value={roll.oneFootRush} min={minCost} optional
          placeholder="Use per foot" onChange={next => update({ ...roll, oneFootRush: optional(next) })} />
        <p className={help + ' sm:col-span-2'}>This one-foot price takes priority even if the Rush rate is blank. Clear it to use the per-foot price.</p>
      </div>
    </fieldset>
  );
}

function Discounts({ tiers, onChange }: {
  tiers: KolorMatrix['discounts']; onChange: (next: KolorMatrix['discounts']) => void;
}) {
  return (
    <section className={panel}>
      <h3 className={title}>DTF volume discounts</h3>
      <p className={help}>Use the supplier subtotal before pickup and purchase allowance. Only the highest qualifying discount applies. Remove all tiers to turn discounts off.</p>
      {!tiers.length && <p className="text-sm font-semibold text-gray-700">Discounts off</p>}
      {tiers.map((tier, i) => {
        const previous = tiers[i - 1];
        return (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <Amount label={'Tier ' + (i + 1) + ' min ($)'} min={0.01} max={1000000} value={tier.threshold}
              invalid={!!previous && cents(tier.threshold) <= cents(previous.threshold)}
              onChange={threshold => onChange(tiers.map((v, j) => i === j ? { ...v, threshold } : v))} />
            <Amount label={'Discount ' + (i + 1) + ' (%)'} max={100} value={tier.percent}
              invalid={tier.percent <= 0 || tier.percent >= 100 || (!!previous && tier.percent <= previous.percent)}
              onChange={percent => onChange(tiers.map((v, j) => i === j ? { ...v, percent } : v))} />
            <button type="button" aria-label={'Remove tier ' + (i + 1)} title="Remove tier"
              onClick={() => onChange(tiers.filter((_, j) => i !== j))}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-gray-300 text-gray-600 hover:bg-red-50 hover:text-red-700">
              <Trash2 aria-hidden className="h-4 w-4" />
            </button>
          </div>
        );
      })}
      <button type="button" className="flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-800 disabled:opacity-50"
        disabled={tiers.length >= maxTiers} onClick={() => onChange([...tiers, { threshold: NaN, percent: NaN }])}>
        <Plus aria-hidden className="h-4 w-4" /> Add tier
      </button>
    </section>
  );
}

export default function KolorMatrixEditor({ value, onChange }: {
  value: KolorMatrix; onChange: (next: KolorMatrix) => void;
}) {
  const set = (changes: Partial<KolorMatrix>) => onChange({ ...value, ...changes });
  const running = value.available && value.dtfAvailable;
  const allocate = (key: string, qty: number) => set({ allocations: { ...value.allocations, [key]: qty } });
  return (
    <div className="min-w-0 space-y-4">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={title}>KolorMatrix</h3>
          <Status ready={value.available}>{value.available ? 'Supplier enabled' : 'Supplier paused'}</Status>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <Toggle label="Supplier available" checked={value.available} onChange={available => set({ available })} />
          <a className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-orange-800 underline"
            href="https://kolormatrix.com/" target="_blank" rel="noopener noreferrer">
            Check supplier site <ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        </div>
        <p className={help}>Update costs and availability manually. Pausing the supplier sends outsourced rolls and linked supplies to manual review. In-house DTF stays available.</p>
        <div className="grid grid-cols-2 items-end gap-3">
          <Amount label="Purchase allowance (%)" value={value.purchasePct} max={100} onChange={purchasePct => set({ purchasePct })} />
          <Amount label="Pickup per DTF order ($)" value={value.pickupFee} onChange={pickupFee => set({ pickupFee })} />
        </div>
        <p className={help}>Enter all prices before the purchase allowance. Pickup applies once to each outsourced DTF order. Keep it separate from handling.</p>
      </section>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={title}>Outsourced DTF</h3>
          <Status ready={running}>{running ? 'DTF enabled' : 'DTF paused'}</Status>
        </div>
        <Toggle label="DTF production available" checked={value.dtfAvailable} onChange={dtfAvailable => set({ dtfAvailable })} />
        <p className={help}>Choose each width and turnaround you can fulfill. Standard, Rush and Hot Rush correspond to TSB standard, next day and same day. Missing costs require a manual quote.</p>
        {(['g22', 'g34'] as const).map(key => (
          <Width key={key} size={rolls[key]} roll={value[key]} running={running} update={row => set({ [key]: row })} />
        ))}
      </section>
      <Discounts tiers={value.discounts} onChange={discounts => set({ discounts })} />
      <section className={panel}>
        <h3 className={title}>Supplies</h3>
        <p className={help}>Only linked services depend on these supplies. Clear a checkmark to pause that supply without losing its price.</p>
        {Object.entries(supplies).map(([key, name]) => {
          const supply = value.supplies[key]!;
          const change = (patch: Partial<typeof supply>) => set({ supplies: { ...value.supplies, [key]: { ...supply, ...patch } } });
          return (
            <div key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
              <Amount label={name} min={minCost} value={supply.cost} onChange={cost => change({ cost })} />
              <Toggle label="Available" accessibleName={name.split(' ($')[0] + ' available'} checked={supply.available} onChange={available => change({ available })} />
            </div>
          );
        })}
      </section>
      <section className={panel}>
        <h3 className={title}>Link supplies to services</h3>
        <p className={help}>Enter zero to keep a service’s existing cost. Linked costs include the purchase allowance.</p>
        <Toggle label="Use KolorMatrix instead of the setup cost per screen" checked={value.allocations.screen === 1}
          onChange={checked => allocate('screen', checked ? 1 : 0)} />
        <h4 className="border-t border-gray-200 pt-3 text-sm font-bold text-gray-900">Vinyl usage per item</h4>
        <p className={help}>Linked vinyl replaces the material cost. A 20″ roll gives 240 square inches per foot. Enter a glitter area to use glitter instead of the standard vinyl for that finish.</p>
        <div className={grid}>
          {Object.entries(vinylCuts).map(([key, name]) => (
            <Amount key={key} label={name + ' (in²)'} value={value.allocations[key]!} max={1000} onChange={n => allocate(key, n)} />
          ))}
        </div>
        <h4 className="border-t border-gray-200 pt-3 text-sm font-bold text-gray-900">Sublimation paper per item</h4>
        <p className={help}>Paper adds to the existing material cost. Exclude paper there to avoid counting it twice. Fractions of a sheet are fine.</p>
        <div className={grid}>
          {Object.entries(paperItems).map(([key, name]) => (
            <Amount key={key} label={name + ' (sheets)'} value={value.allocations[key]!} max={1000} onChange={n => allocate(key, n)} />
          ))}
        </div>
      </section>
    </div>
  );
}
