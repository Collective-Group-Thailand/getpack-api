import { type TierPerkSetting } from '@platform/settings/setting-keys';

/**
 * Tier perks (D-500), pure. Quarterly coupons are granted once per user × tier × quarter × perk (the unique key of
 * `tier_perk_grants`); standing perks (free shipping on every order, priority support, the Platinum production slot)
 * follow the tier in force. A downgrade never revokes a coupon already issued.
 */

export const PERK_CODES = [
  'quarterly_free_shipping',
  'free_shipping_every_order',
  'priority_support',
  'quarterly_free_rush',
  'priority_production_slot',
] as const;
export type PerkCode = (typeof PERK_CODES)[number];
export const PERK_STATUSES = ['active', 'granted', 'used', 'next_quarter'] as const;

export interface TierPerksSetting {
  member?: TierPerkSetting;
  silver?: TierPerkSetting;
  gold?: TierPerkSetting;
  platinum?: TierPerkSetting;
  grantOnUpgrade: boolean;
}

/** `quarterly_<item>` for a quarterly coupon perk. */
export const quarterlyPerkCode = (item: string) => `quarterly_${item}`;

/** The perks a tier has, in display order: standing perks, then quarterly coupons. */
export function perksOfTier(
  setting: TierPerksSetting,
  tier: string,
): { code: string; item: string | null; qty: number }[] {
  const p = (setting as unknown as Record<string, TierPerkSetting | undefined>)[tier];
  if (!p) return [];
  const out: { code: string; item: string | null; qty: number }[] = [];
  if (p.freeShippingEveryOrder) out.push({ code: 'free_shipping_every_order', item: null, qty: 0 });
  if (p.prioritySupport) out.push({ code: 'priority_support', item: null, qty: 0 });
  if (p.priorityProductionSlot) out.push({ code: 'priority_production_slot', item: null, qty: 0 });
  for (const q of p.quarterly ?? []) out.push({ code: quarterlyPerkCode(q.item), item: q.item, qty: q.qty });
  return out;
}

/**
 * Which quarterly coupons to grant now: every quarterly perk of the tier not granted yet for this tier and quarter.
 * A tier reached in this run (an upgrade) is granted only when `grantOnUpgrade`; otherwise it waits for the next
 * quarter's first run. Re-running is a no-op (the grants already exist).
 */
export function perksToGrant(input: {
  setting: TierPerksSetting;
  tier: string;
  changedThisRun: boolean;
  alreadyGranted: ReadonlySet<string>;
}): { code: string; item: string; qty: number }[] {
  if (input.changedThisRun && !input.setting.grantOnUpgrade) return [];
  return perksOfTier(input.setting, input.tier)
    .filter((p): p is { code: string; item: string; qty: number } => p.item !== null)
    .filter((p) => !input.alreadyGranted.has(p.code));
}

/** Gold and above (setting): conversations of the customer carry the priority-support tag. */
export function hasPrioritySupport(setting: TierPerksSetting, tier: string): boolean {
  return perksOfTier(setting, tier).some((p) => p.code === 'priority_support');
}

export function hasProductionSlot(setting: TierPerksSetting, tier: string): boolean {
  return perksOfTier(setting, tier).some((p) => p.code === 'priority_production_slot');
}
