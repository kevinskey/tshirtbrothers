import { useQuery } from '@tanstack/react-query';

export interface PriceMenu {
  version: number;
  rules: Record<string, number>;
  services: { id: string; name: string; quantities: number[]; totals: (number | null)[] }[];
}

// Share the public /pricing cache. Omit the dollar figure when the server
// cannot confirm it, instead of publishing a stale fee after a rate change.
export function useShopPricingMenu(enabled = true) {
  const result = useQuery({
    queryKey: ['shop-menu'],
    queryFn: async ({ signal }): Promise<PriceMenu> => {
      const response = await fetch('/api/shop-pricing/menu', { cache: 'no-store', signal });
      if (!response.ok) throw new Error('Pricing unavailable');
      return response.json();
    },
    enabled,
    retry: 1,
    refetchOnMount: 'always',
  });
  return result.isError ? undefined : result.data;
}

export function digitizationCents(menu?: PriceMenu) {
  const fee = menu?.rules?.digitize;
  return fee != null && Number.isFinite(fee) && fee > 0 ? Math.round(fee * 100 + 1e-7) : null;
}
