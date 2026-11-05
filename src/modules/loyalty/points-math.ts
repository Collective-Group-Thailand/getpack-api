import { MoneyDecimal, type MoneyValue } from '@common/money/money';

/**
 * Loyalty arithmetic (D-130…D-134), pure. Points are whole numbers and always rounded **down** — a
 * customer never receives a fraction the rules do not give.
 */

const D = (v: MoneyValue | string | number) => new MoneyDecimal(v.toString());

export interface TierRule {
  tier: 'member' | 'silver' | 'gold' | 'platinum';
  minSpend12m: string;
  multiplier: string;
}

/** Points for an order (D-130, D-134): ⌊ ⌊base ÷ baht per point⌋ × tier multiplier ⌋. */
export function earnPoints(base: MoneyValue | string, bahtPerPoint: string, multiplier: string): number {
  if (D(base).lte(0)) return 0;
  const units = D(base).div(bahtPerPoint).floor();
  return units.mul(multiplier).floor().toNumber();
}

/** Baht-defined rewards convert at the point value, rounded down (D-131: THB 50 → 20 points). */
export function pointsForBaht(baht: string, pointValue: string): number {
  return D(baht).div(pointValue).floor().toNumber();
}

/** The tier a 12-month spend reaches (highest threshold met). */
export function tierFor(spend12m: MoneyValue | string, rules: readonly TierRule[]): TierRule {
  const sorted = [...rules].sort((a, b) => D(b.minSpend12m).cmp(D(a.minSpend12m)));
  return sorted.find((r) => D(spend12m).gte(r.minSpend12m)) ?? sorted[sorted.length - 1]!;
}

/**
 * Points still due on an earning after refunds (D-132): the earning scaled by what is left of its base,
 * rounded down, so a refund always takes back at least its proportional share.
 */
export function pointsAfterRefund(
  earned: number,
  base: MoneyValue | string,
  refundedBase: MoneyValue | string,
): number {
  if (earned <= 0 || D(base).lte(0)) return 0;
  const left = MoneyDecimal.max(D(base).sub(refundedBase), D(0));
  return Math.min(earned, D(earned).mul(left).div(base).floor().toNumber());
}

/**
 * The most points an order group may redeem (D-133): at most `maxPctOfOrder` % of the order value, at
 * most the discount room the margin floor leaves, never more than the balance. Returns 0 when the
 * result is below the minimum redemption.
 */
export function redeemablePoints(opts: {
  requested: number;
  balance: number;
  pointValue: string;
  orderValue: MoneyValue | string;
  maxPctOfOrder: string;
  minimumBaht: string;
  marginRoom: MoneyValue | string;
  /** D-498: reward-catalogue coupon discounts already on the order count toward the same % cap. */
  rewardDiscounts?: MoneyValue | string;
}): { points: number; reason: 'ok' | 'below_minimum' | 'capped_pct' | 'capped_margin' | 'capped_balance' } {
  const byPct = MoneyDecimal.max(
    D(opts.orderValue)
      .mul(opts.maxPctOfOrder)
      .div(100)
      .sub(D(opts.rewardDiscounts ?? '0')),
    D(0),
  );
  const caps: [number, 'capped_pct' | 'capped_margin' | 'capped_balance'][] = [
    [D(byPct).div(opts.pointValue).floor().toNumber(), 'capped_pct'],
    [MoneyDecimal.max(D(opts.marginRoom), D(0)).div(opts.pointValue).floor().toNumber(), 'capped_margin'],
    [opts.balance, 'capped_balance'],
  ];
  let points = opts.requested;
  let reason: 'ok' | 'below_minimum' | 'capped_pct' | 'capped_margin' | 'capped_balance' = 'ok';
  for (const [cap, why] of caps) {
    if (cap < points) {
      points = cap;
      reason = why;
    }
  }
  if (points <= 0 || D(points).mul(opts.pointValue).lt(opts.minimumBaht))
    return { points: 0, reason: 'below_minimum' };
  return { points, reason };
}

/**
 * D-476 cap on non-transactional points (activity + bonus, rolling 365 days): a reward is written only when it fits
 * whole — the cap is never exceeded and never split. `capPoints` is the cap in baht at the point value, rounded down.
 */
export function activityCapCheck(
  usedPoints: number,
  points: number,
  capPoints: number,
): { allowed: boolean; remainingPoints: number } {
  const remainingPoints = Math.max(capPoints - Math.max(usedPoints, 0), 0);
  return { allowed: points > 0 && points <= remainingPoints, remainingPoints };
}

/** D-495 the factors of an order's points; each a decimal string, 1 when it does not apply. */
export interface OrderMultiplierFactors {
  tier: string;
  paymentMethod: string;
  reorderCampaign: string;
  promotion: string;
  /** D-499 (P3): the best admin-rule campaign, the anniversary month and early pay; 1 when absent. */
  campaign?: string;
  anniversary?: string;
  earlyPay?: string;
}

export interface OrderMultipliers extends Required<OrderMultiplierFactors> {
  /** The multiplier applied: the product, at most `maxCombined` (2 decimals, half up, for display). */
  combined: string;
  /** True when the product was above `maxCombined` and was cut to it. */
  capped: boolean;
  /** D-507: the campaign-type factors were set to 1 because the order's month used its programme budget up. */
  budgetCapped?: boolean;
}

/**
 * tier × payment × reorder campaign × promotion × campaign × anniversary × early pay, never above `maxCombined` (D-495,
 * D-499: the ×3.00 cap holds over every factor; exact value + display form).
 */
export function combineMultipliers(
  f: OrderMultiplierFactors,
  maxCombined: string,
): { exact: MoneyValue; multipliers: OrderMultipliers } {
  const product = D(f.tier)
    .mul(f.paymentMethod)
    .mul(f.reorderCampaign)
    .mul(f.promotion)
    .mul(f.campaign ?? '1')
    .mul(f.anniversary ?? '1')
    .mul(f.earlyPay ?? '1');
  const capped = product.gt(maxCombined);
  const exact = capped ? D(maxCombined) : product;
  const two = (v: string) => D(v).toFixed(2);
  return {
    exact,
    multipliers: {
      tier: two(f.tier),
      paymentMethod: two(f.paymentMethod),
      reorderCampaign: two(f.reorderCampaign),
      promotion: two(f.promotion),
      campaign: two(f.campaign ?? '1'),
      anniversary: two(f.anniversary ?? '1'),
      earlyPay: two(f.earlyPay ?? '1'),
      combined: exact.toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP).toFixed(2),
      capped,
    },
  };
}

/**
 * D-495 points of an order: ⌊ ⌊base ÷ baht per point⌋ × min(tier × payment × reorder × promotion, maxCombined) ⌋ —
 * `earnPoints` with the combined multiplier (rounded down, never a fraction the rules do not give).
 */
export function earnOrderPoints(
  base: MoneyValue | string,
  bahtPerPoint: string,
  factors: OrderMultiplierFactors,
  maxCombined: string,
): { points: number; multipliers: OrderMultipliers } {
  const { exact, multipliers } = combineMultipliers(factors, maxCombined);
  return { points: earnPoints(base, bahtPerPoint, exact.toString()), multipliers };
}

/**
 * D-490 payment-method bonus: applies when the group has at least one payment other than store credit and every such
 * payment used one of `methods`; 1 otherwise (and when the setting's multiplier is 1).
 */
export function paymentMultiplier(
  methodsUsed: readonly string[],
  setting: { multiplier: string; methods: readonly string[] },
): string {
  const paid = methodsUsed.filter((m) => m !== 'store_credit');
  if (paid.length === 0) return '1';
  return paid.every((m) => setting.methods.includes(m)) ? setting.multiplier : '1';
}

/** The best (highest) promotion `points_multiplier` perk applied to the order, 1 without one. */
export function bestPromotionMultiplier(perks: readonly { type: string; value: unknown }[]): string {
  return perks
    .filter((p) => p.type === 'points_multiplier' && typeof p.value === 'string')
    .reduce((best, p) => (D(p.value as string).gt(best) ? (p.value as string) : best), '1');
}

/** D-499: an admin-rule campaign as `earnForOrder` sees it. */
export interface CampaignRule {
  id: string;
  multiplier: string;
  startsAt: Date;
  endsAt: Date;
  /** Null / empty = every product type. */
  productTypeCodes: readonly string[] | null;
  /** Whether the customer matches the campaign audience (conditions v2 semantics, evaluated by the caller). */
  audienceMatches: boolean;
}

/**
 * D-499: the best single campaign — the highest multiplier among those whose window contains the order's creation, whose
 * product types include the order's and whose audience the customer matches; null without one.
 */
export function bestCampaign(
  campaigns: readonly CampaignRule[],
  order: { createdAt: Date; productTypeCode: string },
): CampaignRule | null {
  return campaigns
    .filter(
      (c) =>
        c.startsAt <= order.createdAt &&
        order.createdAt < c.endsAt &&
        (!c.productTypeCodes?.length || c.productTypeCodes.includes(order.productTypeCode)) &&
        c.audienceMatches,
    )
    .reduce<CampaignRule | null>(
      (best, c) => (!best || D(c.multiplier).gt(best.multiplier) ? c : best),
      null,
    );
}

const bangkokYearMonth = (at: Date) => {
  const b = new Date(at.getTime() + 7 * 3_600_000);
  return { year: b.getUTCFullYear(), month: b.getUTCMonth() + 1 };
};

/**
 * D-499 anniversary: an order placed in the Bangkok calendar month the account was created, from the first anniversary
 * on, earns `setting.multiplier`; 1 otherwise or without the setting (versions before P3).
 */
export function anniversaryMultiplier(
  accountCreatedAt: Date,
  orderCreatedAt: Date,
  setting: { multiplier: string } | undefined,
): string {
  if (!setting) return '1';
  const a = bangkokYearMonth(accountCreatedAt);
  const o = bangkokYearMonth(orderCreatedAt);
  return a.month === o.month && o.year > a.year ? setting.multiplier : '1';
}

/** The Bangkok calendar month (1–12) of the account's anniversary. */
export function anniversaryMonthOf(accountCreatedAt: Date): number {
  return bangkokYearMonth(accountCreatedAt).month;
}

/**
 * D-499 early pay: a credit-term group (one instalment due a number of days after delivery) settled in full by one
 * receipt at least `minDaysBeforeDue` days before it was due earns `setting.multiplier`; 1 otherwise.
 */
export function earlyPayMultiplier(
  instalments: readonly {
    dueTrigger: string;
    dueAt: Date | null;
    status: string;
    payments: readonly { paidAt: Date | null }[];
  }[],
  setting: { multiplier: string; minDaysBeforeDue: number } | undefined,
): string {
  if (!setting || instalments.length !== 1) return '1';
  const i = instalments[0]!;
  if (i.dueTrigger !== 'days_after_delivery' || i.status !== 'paid' || !i.dueAt) return '1';
  if (i.payments.length !== 1 || !i.payments[0]!.paidAt) return '1';
  const latest = i.dueAt.getTime() - setting.minDaysBeforeDue * 86_400_000;
  return i.payments[0]!.paidAt.getTime() <= latest ? setting.multiplier : '1';
}
