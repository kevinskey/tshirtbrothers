import { useQuery } from '@tanstack/react-query';

export type TierKey = 'standard' | 'rush' | 'hot_rush';
type Rates = Record<TierKey, number>;
export type SheetWidthOption = {
  in: number;
  px: number;
  rates: Rates;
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
    staleTime: 60 * 1000,
  });
}

export function dtfWidths(config?: DtfConfig): SheetWidthOption[] {
  if (!config) return [];
  return config.widths ?? [{ in: 22, px: 6600, rates: config.rates }];
}

export function sheetCents(width: SheetWidthOption | undefined, ft: number, tier: TierKey): number | null {
  if (!width || !Number.isInteger(ft) || ft < 1) return null;
  // Only pre-matrix servers may use the flat rate. Never substitute a base
  // rate for a missing quote or invalid row on the new server.
  const price = width.totals === undefined ? ft * width.rates[tier] : width.totals?.[ft]?.[tier];
  return typeof price === 'number' && Number.isSafeInteger(price) && price > 0 ? price : null;
}

export function sheetLabel(width: SheetWidthOption | undefined, ft: number, tier: TierKey) {
  const cents = sheetCents(width, ft, tier);
  return cents === null ? 'Request quote' : `$${(cents / 100).toFixed(2)}`;
}

export function startingSheet(config?: DtfConfig) {
  if (!config) return null;
  const prices = dtfWidths(config).map(w => sheetCents(w, config.min_ft, 'standard'))
    .filter((value): value is number => value !== null);
  return prices.length ? Math.min(...prices) : null;
}
