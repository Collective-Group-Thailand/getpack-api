import { formatMoney, MoneyDecimal } from '@common/money/money';
import { addCalendarDays, bangkokDate } from '@common/time/bangkok';

/**
 * Reward catalogue rules (D-498, D-479, API-CHANGES-P3.md), pure. A customer buys a coupon with points; the coupon is
 * a single-use code of the item's hidden system promotion. Never cash-out, never a transfer between customers.
 */

export const REWARD_KINDS = [
  'cash_off',
  'free_shipping',
  'free_sample',
  'free_rush',
  'free_addon',
  'revision_round',
] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];
export const REWARD_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;
export const REDEMPTION_STATUSES = ['issued', 'used', 'cancelled', 'expired'] as const;
export const BLOCKED_REASONS = ['insufficient_points', 'tier', 'frequency', 'open_limit', 'held'] as const;
export type BlockedReason = (typeof BLOCKED_REASONS)[number];

export const TIER_ORDER = ['member', 'silver', 'gold', 'platinum'] as const;
export type Tier = (typeof TIER_ORDER)[number];

/** The benefit type a catalogue kind must use (`cash_off` is a fixed amount off). */
export const BENEFIT_OF_KIND: Record<RewardKind, string> = {
  cash_off: 'fixed',
  free_shipping: 'free_shipping',
  free_sample: 'free_sample',
  free_rush: 'free_rush',
  free_addon: 'free_addon',
  revision_round: 'revision_round',
};

export interface RewardConstraints {
  minOrderValue?: string | null;
  productTypeCodes?: string[] | null;
  /** D-498: e.g. the free sample once every 3 months. */
  perUserEveryMonths?: number | null;
  addonCode?: string | null;
}

export function tierRank(tier: string | null | undefined): number {
  const i = TIER_ORDER.indexOf((tier ?? 'member') as Tier);
  return i < 0 ? 0 : i;
}

export function addMonthsUtc(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/**
 * Why the customer cannot redeem the item now (first reason wins, in the order the customer can act on: an account
 * review, the tier, the frequency, coupons already held, then points), or null.
 */
export function blockedReasonOf(input: {
  balance: number;
  tier: string;
  costPoints: number;
  tierRequired: string | null;
  constraints: RewardConstraints;
  /** The latest non-cancelled redemption of this item by the customer. */
  lastRedeemedAt: Date | null;
  /** Unused, unexpired coupons of this item the customer holds. */
  openCount: number;
  maxOpenPerItem: number;
  held: boolean;
  now: Date;
}): { reason: BlockedReason | null; missingPoints: number; nextAvailableAt: Date | null } {
  const none = { missingPoints: 0, nextAvailableAt: null };
  if (input.held) return { reason: 'held', ...none };
  if (input.tierRequired && tierRank(input.tier) < tierRank(input.tierRequired))
    return { reason: 'tier', ...none };
  const every = input.constraints.perUserEveryMonths;
  if (every && input.lastRedeemedAt) {
    const next = addMonthsUtc(input.lastRedeemedAt, every);
    if (next > input.now) return { reason: 'frequency', missingPoints: 0, nextAvailableAt: next };
  }
  if (input.openCount >= input.maxOpenPerItem) return { reason: 'open_limit', ...none };
  if (input.balance < input.costPoints)
    return {
      reason: 'insufficient_points',
      missingPoints: input.costPoints - input.balance,
      nextAvailableAt: null,
    };
  return { reason: null, ...none };
}

/**
 * What redeeming the item would leave (`store.rewards.preview`): the API, not the web, subtracts the cost from the
 * available balance. `balanceAfter` is null when the item cannot be redeemed now (`reason` says why).
 */
export function rewardPreviewOf(input: {
  balance: number;
  costPoints: number;
  reason: BlockedReason | null;
}): { costPoints: number; balanceAfter: number | null; eligible: boolean; reason: BlockedReason | null } {
  const eligible = input.reason === null && input.balance >= input.costPoints;
  return {
    costPoints: input.costPoints,
    balanceAfter: eligible ? input.balance - input.costPoints : null,
    eligible,
    reason: eligible ? null : (input.reason ?? 'insufficient_points'),
  };
}

/**
 * D-505: a reward coupon used on an order that is cancelled before production. Unexpired → `return` (the coupon is
 * usable again with its expiry); past its end → `reverse` (a catalogue coupon's points come back, as a cancel); a
 * tier perk past its end simply `expire`s (it cost no points).
 */
export function couponReturnOf(input: {
  source: string;
  expiresAt: Date;
  hasRedeemEntry: boolean;
  now: Date;
}): 'return' | 'reverse' | 'expire' {
  if (input.expiresAt > input.now) return 'return';
  return input.source === 'catalogue' && input.hasRedeemEntry ? 'reverse' : 'expire';
}

type FieldError = { path: string; code: string; message: string };

/**
 * Item rules beyond the JSON shape: `value` is a benefit of the item's kind (`kind_mismatch`); a cash-off item needs a
 * minimum order of at least 5 × its amount so a coupon alone never exceeds the D-133 20 % cap (`cap_floor`); a
 * free-addon item names its addon in `value`; cost 1–100,000; validity 7–365 days; the window ends after it starts.
 */
export function itemErrors(input: {
  kind: string;
  value: Record<string, unknown>;
  constraints: RewardConstraints;
  costPoints: number;
  validityDays: number;
  activeFrom: Date;
  activeTo: Date | null;
}): FieldError[] {
  const errors: FieldError[] = [];
  const expected = BENEFIT_OF_KIND[input.kind as RewardKind];
  if (!expected) errors.push({ path: 'kind', code: 'in', message: `one of ${REWARD_KINDS.join(', ')}` });
  else if (input.value['type'] !== expected)
    errors.push({
      path: 'value.type',
      code: 'kind_mismatch',
      message: `a ${input.kind} item uses ${expected}`,
    });
  if (input.kind === 'cash_off' && typeof input.value['amount'] === 'string') {
    const floor = new MoneyDecimal(input.value['amount']).mul(5);
    const min = input.constraints.minOrderValue;
    if (!min || new MoneyDecimal(min).lt(floor))
      errors.push({
        path: 'constraints.minOrderValue',
        code: 'cap_floor',
        message: `at least ${formatMoney(floor)} (5 × the amount, D-133)`,
      });
  }
  if (!Number.isInteger(input.costPoints) || input.costPoints < 1 || input.costPoints > 100_000)
    errors.push({ path: 'costPoints', code: 'range', message: '1–100000' });
  if (!Number.isInteger(input.validityDays) || input.validityDays < 7 || input.validityDays > 365)
    errors.push({ path: 'validityDays', code: 'range', message: '7–365' });
  if (input.activeTo && input.activeTo <= input.activeFrom)
    errors.push({ path: 'activeTo', code: 'after', message: 'must be after activeFrom' });
  return errors;
}

/** The backing promotion's conditions (v1 keys only). */
export function promotionConditionsOf(c: RewardConstraints): Record<string, unknown> {
  return {
    ...(c.minOrderValue && { minOrderValue: c.minOrderValue }),
    ...(c.productTypeCodes?.length && { productTypeCodes: c.productTypeCodes }),
  };
}

/** A coupon is valid to the end of the Bangkok day `days` after `now` (`…T23:59:59+07:00`). */
export function couponExpiry(now: Date, days: number): Date {
  return new Date(`${addCalendarDays(bangkokDate(now), days)}T23:59:59+07:00`);
}

/** `YYYY-Qn` of the Bangkok calendar quarter of `at`. */
export function bangkokQuarter(at: Date): string {
  const day = bangkokDate(at);
  const month = Number(day.slice(5, 7));
  return `${day.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/** Last instant of the Bangkok quarter of `at` (a tier-perk coupon's end, D-500). */
export function endOfBangkokQuarter(at: Date): Date {
  const q = bangkokQuarter(at);
  const year = Number(q.slice(0, 4));
  const lastMonth = Number(q.slice(6)) * 3;
  const lastDay = new Date(Date.UTC(year, lastMonth, 0)).getUTCDate();
  return new Date(
    `${year}-${String(lastMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T23:59:59+07:00`,
  );
}

/** The customer's condition lines of an item (no factory words, no date promises, D-481). */
export function conditionLines(
  item: { kind: string; constraints: RewardConstraints; tierRequired: string | null },
  lang: 'th' | 'en',
  productTypeNames: ReadonlyMap<string, { th: string; en: string }> = new Map(),
): string[] {
  const th = lang === 'th';
  const out: string[] = [];
  const c = item.constraints;
  if (c.minOrderValue) {
    const v = new MoneyDecimal(c.minOrderValue).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    out.push(th ? `ขั้นต่ำ ฿${v}` : `Minimum order ฿${v}`);
  }
  if (c.productTypeCodes?.length)
    out.push(
      c.productTypeCodes
        .map((code) => {
          const n = productTypeNames.get(code);
          return n ? (th ? n.th : n.en) : code;
        })
        .join(', '),
    );
  if (c.perUserEveryMonths)
    out.push(th ? `1 ครั้งต่อ ${c.perUserEveryMonths} เดือน` : `Once every ${c.perUserEveryMonths} months`);
  if (item.kind === 'free_rush') out.push(th ? 'ตามคิวการผลิต' : 'Subject to the production schedule');
  if (item.tierRequired) {
    const name = item.tierRequired.charAt(0).toUpperCase() + item.tierRequired.slice(1);
    out.push(th ? `สำหรับสมาชิก ${name} ขึ้นไป` : `For ${name} members and above`);
  }
  return out;
}
