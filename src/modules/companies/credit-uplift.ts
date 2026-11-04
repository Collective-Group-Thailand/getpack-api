import { formatMoney, MoneyDecimal, type MoneyValue } from '@common/money/money';

/**
 * D-485 / D-501 credit-limit tier uplift, pure. The company's own 12-month spend gives its tier; the approved permanent
 * `request` limit (the base) × the tier's factor is the target; up to `capAmount` it applies automatically, above it
 * the capped amount applies and Finance may request the full target through `credit_limit`. Never below the base;
 * a base at or above the cap gets nothing automatic.
 */

const D = (v: MoneyValue | string | number) => new MoneyDecimal(v.toString());

export interface UpliftSetting {
  enabled: boolean;
  factors: Partial<Record<'silver' | 'gold' | 'platinum', string>>;
  capAmount: string;
}

export interface UpliftPlan {
  factor: string;
  target: string;
  /** The limit the job writes (≥ base); null when nothing is automatic (base ≥ cap). */
  auto: string | null;
  capped: boolean;
  /** The target when it is above the cap (Finance may request it), else null. */
  aboveCapTarget: string | null;
}

export function upliftPlan(base: MoneyValue | string, tier: string, setting: UpliftSetting): UpliftPlan {
  const factor = D(setting.factors[tier as 'gold'] ?? '1');
  const f = factor.lt(1) ? D(1) : factor;
  const target = D(base).mul(f).toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN);
  const cap = D(setting.capAmount);
  if (D(base).gte(cap))
    return {
      factor: f.toFixed(2),
      target: formatMoney(target),
      auto: null,
      capped: false,
      aboveCapTarget: null,
    };
  const capped = target.gt(cap);
  const auto = MoneyDecimal.max(D(base), capped ? cap : target);
  return {
    factor: f.toFixed(2),
    target: formatMoney(target),
    auto: formatMoney(auto),
    capped,
    aboveCapTarget: capped ? formatMoney(target) : null,
  };
}

/** Whether the job writes a version: the auto amount differs from the limit in force (never for frozen / off). */
export function upliftDecision(input: {
  mode: 'auto' | 'frozen' | 'off';
  enabled: boolean;
  plan: UpliftPlan;
  inForce: MoneyValue | string | null;
}): string | null {
  if (!input.enabled || input.mode !== 'auto' || input.plan.auto === null) return null;
  if (input.inForce !== null && D(input.inForce).eq(input.plan.auto)) return null;
  return input.plan.auto;
}
