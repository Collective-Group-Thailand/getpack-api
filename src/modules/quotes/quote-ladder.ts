import { MoneyDecimal } from '@common/money/money';

/**
 * The volume ladder of a saved quotation (P1.5, PLAN §3.5.3 "PDP / configurator", D-452 (4)): the quotation's own
 * instant options — quantity and VAT-inclusive price per piece (D-220) — with the one in view marked and how much
 * cheaper per piece each larger option is. No new price: every value is an option the pricing service already gave.
 * Pure.
 */

export interface LadderOptionInput {
  quantity: number;
  /** Per piece incl. VAT (the quotation option's unit price). */
  unitPrice: string;
}

export interface LadderRow {
  quantity: number;
  unitPrice: string;
  current: boolean;
  /** Whole percent cheaper per piece than the current option (rounded down, never overstated); null otherwise. */
  savingPct: string | null;
}

export const UNIT_WORDS: Record<string, { th: string; en: string }> = {
  piece: { th: 'ชิ้น', en: 'pcs' },
  box: { th: 'ใบ', en: 'boxes' },
  pouch: { th: 'ซอง', en: 'pouches' },
  tube: { th: 'หลอด', en: 'tubes' },
  set: { th: 'ชุด', en: 'sets' },
};

/** The option quantity in view: the one asked for, else the cart's, else the smallest. Null when not an option. */
export function currentQuantity(
  options: readonly LadderOptionInput[],
  asked: number | undefined,
  inCart: number | undefined,
): number | null {
  const quantities = options.map((o) => o.quantity);
  if (asked !== undefined) return quantities.includes(asked) ? asked : null;
  if (inCart !== undefined && quantities.includes(inCart)) return inCart;
  return quantities.length ? Math.min(...quantities) : null;
}

export function ladderRows(options: readonly LadderOptionInput[], current: number): LadderRow[] {
  const sorted = [...options].sort((a, b) => a.quantity - b.quantity);
  const base = sorted.find((o) => o.quantity === current);
  const baseUnit = base ? new MoneyDecimal(base.unitPrice) : null;
  return sorted.map((o) => {
    const unit = new MoneyDecimal(o.unitPrice);
    const cheaper = baseUnit !== null && o.quantity > current && unit.lt(baseUnit) && baseUnit.gt(0);
    const pct = cheaper
      ? baseUnit.sub(unit).div(baseUnit).mul(100).toDecimalPlaces(0, MoneyDecimal.ROUND_DOWN)
      : null;
    return {
      quantity: o.quantity,
      unitPrice: unit.toFixed(2),
      current: o.quantity === current,
      savingPct: pct !== null && pct.gt(0) ? pct.toFixed(0) : null,
    };
  });
}

interface PercentBenefit {
  pct: string;
  maxAmount: string | null;
}

/** A percent benefit (v1 schema), or null for any other benefit. */
function percentOf(benefit: unknown): PercentBenefit | null {
  if (!benefit || typeof benefit !== 'object') return null;
  const b = benefit as Record<string, unknown>;
  if (b['type'] !== 'percent' || typeof b['pct'] !== 'string') return null;
  return { pct: b['pct'], maxAmount: typeof b['maxAmount'] === 'string' ? b['maxAmount'] : null };
}

export interface LadderPromotion {
  publicId: string;
  minQuantity: number | null;
  benefit: unknown;
}

/**
 * The deal to hint next to the ladder: a shown percent deal for this product type whose minimum quantity is above
 * the current one — the lowest such minimum, then the largest percent. Its estimate is the product gross of the
 * smallest option reaching the minimum less the percent (capped by its maximum), before the margin guard: the cart
 * works out the real discount.
 */
export function promoHint(
  promotions: readonly LadderPromotion[],
  options: readonly (LadderOptionInput & { productGross: string })[],
  current: number,
): { promotionId: string; pct: string; minQuantity: number; estimatedTotal: string | null } | null {
  const candidates = promotions
    .map((p) => ({ p, b: percentOf(p.benefit) }))
    .filter(
      (x): x is { p: LadderPromotion & { minQuantity: number }; b: PercentBenefit } =>
        x.b !== null && x.p.minQuantity !== null && x.p.minQuantity > current,
    )
    .sort(
      (x, y) => x.p.minQuantity - y.p.minQuantity || new MoneyDecimal(y.b.pct).cmp(new MoneyDecimal(x.b.pct)),
    );
  const top = candidates[0];
  if (!top) return null;
  const option = [...options]
    .sort((a, b) => a.quantity - b.quantity)
    .find((o) => o.quantity >= top.p.minQuantity);
  let estimatedTotal: string | null = null;
  if (option) {
    const gross = new MoneyDecimal(option.productGross);
    let off = gross.mul(top.b.pct).div(100).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP);
    if (top.b.maxAmount) off = MoneyDecimal.min(off, new MoneyDecimal(top.b.maxAmount));
    estimatedTotal = gross.sub(off).toFixed(2);
  }
  return { promotionId: top.p.publicId, pct: top.b.pct, minQuantity: top.p.minQuantity, estimatedTotal };
}
