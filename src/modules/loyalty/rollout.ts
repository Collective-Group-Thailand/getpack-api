import { createHash } from 'node:crypto';

import { type LoyaltyRolloutSetting } from '@platform/settings/setting-keys';

/**
 * D-510 phased rollout — pure rules: stage order, the stable cohort bucket, who is in, what an advance / rollback is,
 * and the baseline earning an account outside the cohort keeps. No I/O.
 */
export const ROLLOUT_STAGES = ['internal', 'uat', 'percent', 'all'] as const;
export type RolloutStage = (typeof ROLLOUT_STAGES)[number];

export const COHORT_REASONS = [
  'stage_all',
  'allowlisted_company',
  'allowlisted_user',
  'bucket_below_percent',
  'bucket_above_percent',
  'not_allowlisted',
] as const;
export type CohortReason = (typeof COHORT_REASONS)[number];

/** Before the setting exists (an environment not seeded yet): everyone is in, as before P4. */
export const ROLLOUT_ALL: LoyaltyRolloutSetting = {
  stage: 'all',
  percent: 0,
  allowlistCompanyIds: [],
  allowlistUserIds: [],
  gates: {
    minRedemptionPct: '15.00',
    maxLiabilityBaht: '500000.00',
    minMarginAfterPromotionsPct: '18.00',
    maxBudgetUsePct: '100.00',
  },
};

/** `parseInt(sha256("getpack.loyalty.rollout:" + key).hex.slice(0, 8), 16) % 100` — stable per key. */
export function bucketOf(publicId: string): number {
  const hex = createHash('sha256').update(`getpack.loyalty.rollout:${publicId}`).digest('hex');
  return parseInt(hex.slice(0, 8), 16) % 100;
}

export interface CohortKey {
  /** The company the cohort key is (the order's, or the user's earliest active membership); null without one. */
  companyPublicId: string | null;
  userPublicId: string;
}

export interface CohortDecision {
  inCohort: boolean;
  reason: CohortReason;
  key: 'company' | 'user';
  keyId: string;
  bucket: number;
}

/** Who is in the cohort: stage `all`, an allowlisted company or user, or (stage `percent`) a bucket below it. */
export function cohortOf(setting: LoyaltyRolloutSetting, k: CohortKey): CohortDecision {
  const key = k.companyPublicId ? 'company' : 'user';
  const keyId = k.companyPublicId ?? k.userPublicId;
  const bucket = bucketOf(keyId);
  const base = { key, keyId, bucket } as const;
  if (setting.stage === 'all') return { ...base, inCohort: true, reason: 'stage_all' };
  if (k.companyPublicId && setting.allowlistCompanyIds.includes(k.companyPublicId))
    return { ...base, inCohort: true, reason: 'allowlisted_company' };
  if (setting.allowlistUserIds.includes(k.userPublicId))
    return { ...base, inCohort: true, reason: 'allowlisted_user' };
  if (setting.stage === 'percent')
    return bucket < setting.percent
      ? { ...base, inCohort: true, reason: 'bucket_below_percent' }
      : { ...base, inCohort: false, reason: 'bucket_above_percent' };
  return { ...base, inCohort: false, reason: 'not_allowlisted' };
}

export type RolloutTarget = Pick<
  LoyaltyRolloutSetting,
  'stage' | 'percent' | 'allowlistCompanyIds' | 'allowlistUserIds'
>;

/**
 * Whether `to` grows the cohort of `from`: a later stage, the same stage with a higher percent, or an added allowlist
 * id. A mixed change (it also removes something) counts as growing — it needs the approval.
 */
export function grows(from: RolloutTarget, to: RolloutTarget): boolean {
  const a = ROLLOUT_STAGES.indexOf(from.stage);
  const b = ROLLOUT_STAGES.indexOf(to.stage);
  if (b > a) return true;
  if (b === a && to.percent > from.percent) return true;
  return (
    to.allowlistCompanyIds.some((id) => !from.allowlistCompanyIds.includes(id)) ||
    to.allowlistUserIds.some((id) => !from.allowlistUserIds.includes(id))
  );
}

/** Rule problems of a target as a `validation.failed` code (the setting's own rules come on top). */
export function targetProblem(t: RolloutTarget): string | null {
  if (!ROLLOUT_STAGES.includes(t.stage)) return 'stage';
  if (
    t.stage === 'percent'
      ? !(Number.isInteger(t.percent) && t.percent >= 1 && t.percent <= 99)
      : t.percent !== 0
  )
    return 'percent_range';
  if (t.allowlistCompanyIds.length > 500 || t.allowlistUserIds.length > 500) return 'allowlist_too_long';
  return null;
}

/**
 * The pre-P1 baseline an account outside the cohort keeps (D-510): order points (at the tier multiplier only), the
 * sign-up reward, the LINE link, reviews and referrals. Every other P1–P3 reward and every `earn_bonus` is skipped.
 */
export function baselineEarning(entryType: string, provider?: string | null): boolean {
  switch (entryType) {
    case 'earn_order':
    case 'earn_signup':
    case 'earn_line_link':
    case 'earn_review':
    case 'earn_referral':
      return true;
    case 'earn_identity_link':
      return provider === 'line';
    default:
      return false;
  }
}
