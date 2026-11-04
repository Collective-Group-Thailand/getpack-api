import { MoneyDecimal } from '@common/money/money';

/**
 * Loyalty analytics (PLAN §6, D-495, D-480, D-488), pure: the earned-source mapping, breakage and rates with the
 * k-anonymity floor. The service runs the queries.
 */

export const EARN_SOURCES = ['order', 'activity', 'referral', 'bonus'] as const;
export type EarnSource = (typeof EARN_SOURCES)[number];
/** Aggregates over fewer customers than this show no rate (as `admin.analytics.*`). */
export const K_MIN = 10;

/** The analytics source of an earn type: order, referral, bonus, or activity (every other reward). */
export function sourceOf(entryType: string): EarnSource | null {
  if (!entryType.startsWith('earn')) return null;
  if (entryType === 'earn_order') return 'order';
  if (entryType === 'earn_referral') return 'referral';
  if (entryType === 'earn_bonus') return 'bonus';
  return 'activity';
}

/** a ÷ b as a percentage with 2 decimals; null when b is 0 or the group is below the k-anonymity floor. */
export function pct(a: number, b: number, people = Number.POSITIVE_INFINITY): string | null {
  if (b <= 0 || people < K_MIN) return null;
  return new MoneyDecimal(a).div(b).mul(100).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Breakage over the trailing window: expired ÷ issued; the assumption is 100 − the expected redemption rate; reliable
 * once there are `minMonths` months of data.
 */
export function breakage(input: {
  windowMonths: number;
  issuedPoints: number;
  expiredPoints: number;
  expectedRedemptionRatePct: string;
  monthsOfData: number;
  minMonths: number;
}) {
  return {
    windowMonths: input.windowMonths,
    issuedPoints: input.issuedPoints,
    expiredPoints: input.expiredPoints,
    actualPct: pct(input.expiredPoints, input.issuedPoints),
    assumedPct: new MoneyDecimal(100).sub(input.expectedRedemptionRatePct).toFixed(2),
    monthsOfData: input.monthsOfData,
    reliable: input.monthsOfData >= input.minMonths,
  };
}

/** `YYYY-MM` months from → to inclusive; null when invalid or longer than `max`. */
export function monthsBetween(from: string, to: string, max = 24): string[] | null {
  const ok = (v: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
  if (!ok(from) || !ok(to) || from > to) return null;
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (out.length > max) return null;
    if (key === to) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}
