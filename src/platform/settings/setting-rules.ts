/**
 * Value rules of settings that a JSON schema cannot express (P4: D-506, D-507, D-510). Pure; used by the seed and by
 * every setting change (`SettingsAdminService.proposeChange`). Returns `{ code, message }` when the value breaks a
 * rule, `null` otherwise. Shapes are checked by the setting's JSON schema first.
 */
export interface SettingRuleError {
  code: string;
  message: string;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const isPositiveMoney = (v: unknown) => typeof v === 'string' && /^\d+\.\d{2}$/.test(v) && Number(v) > 0;

/** D-507 `loyalty.programme_budget`: money > 0, alerts ascending and unique, 100 included, months `YYYY-MM`. */
function programmeBudgetError(value: unknown): SettingRuleError | null {
  const v = value as { monthlyBaht?: unknown; alertPcts?: unknown; monthOverrides?: unknown };
  if (!isPositiveMoney(v.monthlyBaht))
    return { code: 'money_positive', message: 'monthlyBaht must be a money string above 0' };
  const pcts = Array.isArray(v.alertPcts) ? (v.alertPcts as unknown[]) : [];
  if (
    pcts.length === 0 ||
    !pcts.every(
      (p, i) =>
        Number.isInteger(p) &&
        (p as number) >= 1 &&
        (p as number) <= 100 &&
        (i === 0 || (p as number) > (pcts[i - 1] as number)),
    )
  )
    return { code: 'alert_pcts', message: 'alertPcts must be 1–100, ascending and unique' };
  if (!pcts.includes(100)) return { code: 'alert_pcts', message: 'alertPcts must include 100' };
  for (const [month, amount] of Object.entries((v.monthOverrides ?? {}) as Record<string, unknown>)) {
    if (!MONTH.test(month))
      return { code: 'month_format', message: `monthOverrides key ${month} is not YYYY-MM` };
    if (!isPositiveMoney(amount))
      return { code: 'money_positive', message: `monthOverrides.${month} must be a money string above 0` };
  }
  return null;
}

/** D-510 `loyalty.rollout`: `percent` 1–99 with stage `percent`, otherwise 0; allowlists of at most 500 ids. */
function rolloutError(value: unknown): SettingRuleError | null {
  const v = value as {
    stage?: unknown;
    percent?: unknown;
    allowlistCompanyIds?: unknown;
    allowlistUserIds?: unknown;
  };
  if (v.stage === 'percent') {
    if (!Number.isInteger(v.percent) || (v.percent as number) < 1 || (v.percent as number) > 99)
      return { code: 'percent_range', message: 'percent must be 1–99 at stage percent' };
  } else if (v.percent !== 0)
    return { code: 'percent_range', message: 'percent must be 0 outside stage percent' };
  for (const key of ['allowlistCompanyIds', 'allowlistUserIds'] as const) {
    const list = v[key];
    if (Array.isArray(list) && new Set(list).size !== list.length)
      return { code: 'allowlist_duplicates', message: `${key} must not repeat an id` };
  }
  return null;
}

/** D-506 `promotions.cofunding`: only `contra_discount` is implemented until the CPA decides. */
function cofundingError(value: unknown): SettingRuleError | null {
  const v = value as { accountingTreatment?: unknown; maxFixedPerOrder?: unknown; maxCapAmount?: unknown };
  if (v.accountingTreatment !== 'contra_discount')
    return {
      code: 'cofunding_treatment_unimplemented',
      message: 'only contra_discount is implemented until the CPA decides (D-506)',
    };
  if (!isPositiveMoney(v.maxFixedPerOrder) || !isPositiveMoney(v.maxCapAmount))
    return { code: 'money_positive', message: 'maxFixedPerOrder and maxCapAmount must be above 0' };
  return null;
}

const RULES: Record<string, (value: unknown) => SettingRuleError | null> = {
  'loyalty.programme_budget': programmeBudgetError,
  'loyalty.rollout': rolloutError,
  'promotions.cofunding': cofundingError,
};

export function settingRuleError(key: string, value: unknown): SettingRuleError | null {
  return RULES[key]?.(value) ?? null;
}
