import { TIER_COUPON_IDS } from '@/lib/checkout';
import { stripe } from '@/lib/stripe';
import type { BundleTierId } from '@/lib/stripe-plans';

// Small in-process TTL cache so we don't hit Stripe for coupon/price metadata
// on every settings-page load. Coupons and prices change rarely; a few minutes
// of staleness is fine. Keyed by a caller-supplied string.
const STRIPE_META_TTL_MS = 5 * 60 * 1000;
const stripeMetaCache = new Map<string, { value: unknown; expires: number }>();

export async function cachedStripeMeta<T>(
  key: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const hit = stripeMetaCache.get(key);
  if (hit && hit.expires > Date.now()) {
    return hit.value as T;
  }
  const value = await fetcher();
  stripeMetaCache.set(key, { value, expires: Date.now() + STRIPE_META_TTL_MS });
  return value;
}

// Reads a coupon's live percent_off from Stripe (0 if unconfigured/missing).
export async function getTierPercentOff(tierId: BundleTierId): Promise<number> {
  const couponId = TIER_COUPON_IDS[tierId];
  if (!couponId) return 0;
  return cachedStripeMeta(`coupon:${couponId}`, async () => {
    try {
      const coupon = await stripe.coupons.retrieve(couponId);
      return coupon.percent_off ?? 0;
    } catch {
      return 0;
    }
  });
}

// Reads a Stripe price's live amount (major units) and currency.
export async function getPriceAmount(
  priceId: string,
): Promise<{ amount: number; currency: string } | null> {
  return cachedStripeMeta(`price:${priceId}`, async () => {
    try {
      const price = await stripe.prices.retrieve(priceId);
      if (price.unit_amount == null) return null;
      return {
        amount: price.unit_amount / 100,
        currency: (price.currency ?? 'usd').toUpperCase(),
      };
    } catch {
      return null;
    }
  });
}
