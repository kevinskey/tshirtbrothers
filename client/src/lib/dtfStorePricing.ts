import { useQuery } from '@tanstack/react-query';

export type TierKey = 'standard' | 'rush' | 'hot_rush';
type Rates = Record<TierKey, number>;
export type SheetWidthOption = {
  in: number;
  px: number;
  rates: Rates;
  quote_only?: boolean;
  // Public sheet totals in cents. A null price requires a quote.
  totals?: Record<number, Record<TierKey, number | null>>;
};
export type DtfConfig = {
  rates: Rates;
  widths?: SheetWidthOption[];
  tiers: Record<TierKey, { available: boolean; reason?: string }>;
  min_ft: number;
  max_ft: number;
  shipping_flat_cents: number;
  press_only_cents?: number;
  promises: Record<TierKey, string>;
  closure?: { closed: boolean; reopens_label?: string | null; message?: string };
};

export function useDtfConfig() {
  return useQuery<DtfConfig>({
    queryKey: ['dtf-config'],
    queryFn: async () => {
      const r = await fetch('/api/gangsheet-store/config', { cache: 'no-store' });
      if (!r.ok) throw new Error('Failed to load pricing');
      return r.json();
    },
    // A return to an open order must pick up availability changes.
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
}

export function dtfWidths(config?: DtfConfig): SheetWidthOption[] {
  if (!config) return [];
  return config.widths ?? [{ in: 22, px: 6600, rates: config.rates }];
}

export function sheetCents(width: SheetWidthOption | undefined, ft: number, tier: TierKey): number | null {
  if (!width || width.quote_only || !Number.isInteger(ft) || ft < 1) return null;
  // Only pre-matrix servers may use the flat rate. Never substitute a base
  // rate for a missing quote or invalid row on the new server.
  const price = width.totals === undefined ? ft * width.rates[tier] : width.totals?.[ft]?.[tier];
  return typeof price === 'number' && Number.isSafeInteger(price) && price > 0 ? price : null;
}

const tiers: TierKey[] = ['standard', 'rush', 'hot_rush'];

export function quoteOnly(roll: SheetWidthOption) {
  return !!roll.quote_only || (!!roll.totals && !Object.values(roll.totals).some(
    row => tiers.some(t => (row[t] ?? 0) > 0),
  ));
}

// Only for an empty order. Never change the width of a saved design,
// uploaded file or a roll the customer chose after the page loaded.
export function preferredRoll(config: DtfConfig, ft: number, tier: TierKey = 'standard') {
  const rolls = dtfWidths(config);
  const first = (candidates: SheetWidthOption[]) => candidates.find(w => w.in === 22) ?? candidates[0];
  const sellable = (w: SheetWidthOption, t: TierKey) => config.tiers[t].available && sheetCents(w, ft, t) !== null;
  return (first(rolls.filter(w => sellable(w, tier)))
    ?? first(rolls.filter(w => tiers.some(t => sellable(w, t))))
    ?? first(rolls.filter(w => !quoteOnly(w))) ?? first(rolls))?.in ?? 22;
}

export function sheetLabel(width: SheetWidthOption | undefined, ft: number, tier: TierKey) {
  const cents = sheetCents(width, ft, tier);
  return cents === null ? 'Request quote' : `$${(cents / 100).toFixed(2)}`;
}

export function startingSheet(config?: DtfConfig) {
  if (!config || config.closure?.closed || !config.tiers.standard.available) return null;
  const prices = dtfWidths(config).map(w => sheetCents(w, config.min_ft, 'standard'))
    .filter((value): value is number => value !== null);
  return prices.length ? Math.min(...prices) : null;
}
