import { MoneyDecimal, type MoneyValue } from '@common/money/money';

/**
 * D-504 margin guard over the whole discount stack (pure). Server-side only: buy costs never leave the API.
 *
 * The promotion engine (D-053) and the points extension (D-133) each keep their own share above the margin floor; this
 * guard checks what they leave **together** — coupon codes, automatic promotions, reward-catalogue coupons, checkout
 * points and the volume-ladder price already in the line net — against the order's purchase cost. Walking the
 * discounts in the order they were applied, the first one that takes the order below the floor is the breaching
 * item, and the checkout refuses it (`promotions.margin_floor`). Discounts a person approved on their own authority
 * (discount memo, CS discount, company discount, sample credit) are held only to a non-negative margin: their approval
 * already decided the floor. An order is never placed with a negative margin.
 */

const D = (v: MoneyValue | string | number) => new MoneyDecimal(v.toString());

/** Discount sources decided by an approval of their own (D-124, D-162, D-257): only the zero-margin bound applies. */
export const APPROVED_SOURCES = new Set([
  'discount_memo',
  'cs_discount',
  'company_discount',
  'sample_credit',
]);

export interface GuardDiscount {
  source: string;
  amount: string;
  /** What the customer sees for it (a code, `points`…); echoed in the refusal. */
  label: string | null;
}

export interface GuardOrder {
  /** Σ line net before any discount (VAT-exclusive; the ladder price is already in it). */
  net: string;
  /** Purchase cost (actual when known, else the partner price table, D-504); null = unknown. */
  buyCostNet: string | null;
  /** In the order they were applied. */
  discounts: readonly GuardDiscount[];
}

export interface GuardBreach {
  /** Index of the refused discount in `discounts`. */
  index: number;
  source: string;
  label: string | null;
  bound: 'margin_floor' | 'zero_margin';
}

/** The first discount that takes the order below its bound, or null when the stack is within it. */
export function marginBreach(order: GuardOrder, marginFloorPct: string): GuardBreach | null {
  if (order.buyCostNet === null) return null;
  const net = D(order.net);
  const buy = D(order.buyCostNet);
  const keep = D(1).sub(D(marginFloorPct).div(100));
  // Largest total discount keeping (net − d − buy) / (net − d) ≥ floor, rounded down like the engine.
  const floorRoom = keep.lte(0)
    ? D(0)
    : MoneyDecimal.max(net.sub(buy.div(keep)).toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN), D(0));
  const zeroRoom = MoneyDecimal.max(net.sub(buy), D(0));
  let used = D(0);
  for (const [index, d] of order.discounts.entries()) {
    const amount = D(d.amount);
    if (amount.lte(0)) continue;
    used = used.add(amount);
    const approved = APPROVED_SOURCES.has(d.source);
    if (!approved && used.gt(floorRoom))
      return { index, source: d.source, label: d.label, bound: 'margin_floor' };
    if (used.gt(zeroRoom)) return { index, source: d.source, label: d.label, bound: 'zero_margin' };
  }
  return null;
}

/**
 * D-504 actual purchase cost of an order from the job of the order it repeats: the job's priced buy cost at the same
 * producer, per piece × the new quantity (rounded up to the satang, so the guard errs on the safe side), plus the
 * delivery cost of the new order's legs. Null when there is no such record (the price table applies).
 */
export function actualBuyCost(
  record: { buyCostNet: string; quantity: number } | null,
  quantity: number,
  legCost: MoneyValue | string,
): MoneyValue | null {
  if (!record || record.quantity <= 0 || quantity <= 0) return null;
  const product = D(record.buyCostNet)
    .div(record.quantity)
    .mul(quantity)
    .toDecimalPlaces(2, MoneyDecimal.ROUND_UP);
  return product.add(legCost);
}
