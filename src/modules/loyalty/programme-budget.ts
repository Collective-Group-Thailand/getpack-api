import { MoneyDecimal } from '@common/money/money';
import { bangkokDate, startOfBangkokDay } from '@common/time/bangkok';
import { type SettingValues } from '@platform/settings/setting-keys';

/**
 * D-507 monthly programme budget — pure rules: the Bangkok month, the budget of a month, used %, state, the thresholds
 * reached and an override's validity. No I/O.
 */
export type ProgrammeBudgetSetting = SettingValues['loyalty.programme_budget'];
export const BUDGET_STATES = ['ok', 'warning', 'exhausted'] as const;
export type BudgetState = (typeof BUDGET_STATES)[number];

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` of an instant in Bangkok. */
export function bangkokMonth(at: Date): string {
  return bangkokDate(at).slice(0, 7);
}

export function isMonth(v: string): boolean {
  return MONTH.test(v);
}

/** `YYYY-MM` shifted by `n` months. */
export function addMonthsTo(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

/** The month's instants `[from, to)` (Bangkok midnights). */
export function monthRange(month: string): { from: Date; to: Date } {
  return { from: startOfBangkokDay(`${month}-01`), to: startOfBangkokDay(`${addMonthsTo(month, 1)}-01`) };
}

/** `monthOverrides[M]` when present, otherwise `monthlyBaht`. */
export function budgetOf(
  setting: ProgrammeBudgetSetting,
  month: string,
): { effective: string; override: string | null } {
  const override = setting.monthOverrides[month] ?? null;
  return {
    effective: D(override ?? setting.monthlyBaht).toFixed(2),
    override: override ? D(override).toFixed(2) : null,
  };
}

/** `round2(spent ÷ budget × 100)`; 0 for a budget of 0. */
export function usedPctOf(spent: string, budget: string): string {
  if (D(budget).lte(0)) return '0.00';
  return D(spent).div(budget).mul(100).toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP).toFixed(2);
}

/** `ok` below the first alert, `warning` from it below 100, `exhausted` from 100. */
export function stateOf(usedPct: string, alertPcts: readonly number[]): BudgetState {
  if (D(usedPct).gte(100)) return 'exhausted';
  const first = Math.min(...alertPcts);
  return D(usedPct).gte(first) ? 'warning' : 'ok';
}

/** The alert thresholds `usedPct` reached (ascending). */
export function thresholdsReached(usedPct: string, alertPcts: readonly number[]): number[] {
  return [...alertPcts].sort((a, b) => a - b).filter((p) => D(usedPct).gte(p));
}

export interface SpendParts {
  points: string;
  discounts: string;
  tierPerks: string;
  factoryShare: string;
}

/** `points + discounts + tierPerks − factoryShare`, never below 0. */
export function totalSpend(p: SpendParts): string {
  return MoneyDecimal.max(D(p.points).add(p.discounts).add(p.tierPerks).sub(p.factoryShare), 0).toFixed(2);
}

/** An override request: the current or the next Bangkok month, an amount above that month's effective budget. */
export function overrideProblem(
  setting: ProgrammeBudgetSetting,
  input: { month: string; amount: string },
  now: Date,
): 'month_out_of_range' | 'must_raise' | null {
  const current = bangkokMonth(now);
  if (!isMonth(input.month) || (input.month !== current && input.month !== addMonthsTo(current, 1)))
    return 'month_out_of_range';
  if (!D(input.amount).gt(budgetOf(setting, input.month).effective)) return 'must_raise';
  return null;
}

/** The value of the setting version an override proposes: the same value with `monthOverrides[month] = amount`. */
export function withOverride(
  setting: ProgrammeBudgetSetting,
  month: string,
  amount: string,
): ProgrammeBudgetSetting {
  return { ...setting, monthOverrides: { ...setting.monthOverrides, [month]: D(amount).toFixed(2) } };
}

/**
 * D-507 campaign-type multipliers stop while the order's month is exhausted: campaign, anniversary, reorder campaign
 * and promotion become 1; tier, payment method and early pay (standing rules) stay. D-510 out of cohort: tier only.
 */
export function cappedFactors<
  F extends {
    tier: string;
    paymentMethod: string;
    reorderCampaign: string;
    promotion: string;
    campaign?: string;
    anniversary?: string;
    earlyPay?: string;
  },
>(factors: F, o: { budgetExhausted: boolean; inCohort: boolean }): F {
  if (!o.inCohort)
    return {
      ...factors,
      paymentMethod: '1',
      reorderCampaign: '1',
      promotion: '1',
      campaign: '1',
      anniversary: '1',
      earlyPay: '1',
    };
  if (!o.budgetExhausted) return factors;
  return { ...factors, reorderCampaign: '1', promotion: '1', campaign: '1', anniversary: '1' };
}
