/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { SettingsAdminService } from '@platform/settings/settings-admin.service';

import { gateStatus, LoyaltyProgrammeAdminService } from './loyalty-programme-admin.service';
import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { cappedFactors } from './programme-budget';
import { baselineEarning, bucketOf, cohortOf, grows, ROLLOUT_ALL, targetProblem } from './rollout';

/** D-510 phased rollout: the stable cohort, the baseline outside it, advance ⇒ approval, rollback at once. */
const COMPANY = '0192f3a0-7c1e-7d2a-9b1f-0000000c0007';
const USER = '0192f3a0-7c1e-7d2a-9b1f-000000000u07';
const at = (
  stage: 'internal' | 'uat' | 'percent' | 'all',
  percent = 0,
  extra: Partial<typeof ROLLOUT_ALL> = {},
) => ({
  ...ROLLOUT_ALL,
  stage,
  percent,
  ...extra,
});

describe('rollout cohort (D-510)', () => {
  it('hashes a key into a stable bucket, monotone in percent', () => {
    const b = bucketOf(COMPANY);
    expect(bucketOf(COMPANY)).toBe(b);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThan(100);
    const keys = Array.from(
      { length: 200 },
      (_, i) => `0192f3a0-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    const inAt = (p: number) =>
      keys.filter((k) => cohortOf(at('percent', p), { companyPublicId: k, userPublicId: USER }).inCohort);
    const ten = inAt(10);
    const twentyFive = inAt(25);
    expect(ten.every((k) => twentyFive.includes(k))).toBe(true);
    expect(twentyFive.length).toBeGreaterThan(ten.length);
  });

  it('keys on the company before the user, and admits allowlisted companies and users at every stage', () => {
    const d = cohortOf(at('percent', 50), { companyPublicId: COMPANY, userPublicId: USER });
    expect(d).toMatchObject({ key: 'company', keyId: COMPANY, bucket: bucketOf(COMPANY) });
    expect(cohortOf(at('internal'), { companyPublicId: null, userPublicId: USER })).toMatchObject({
      key: 'user',
      inCohort: false,
      reason: 'not_allowlisted',
    });
    expect(
      cohortOf(at('uat', 0, { allowlistCompanyIds: [COMPANY] }), {
        companyPublicId: COMPANY,
        userPublicId: USER,
      }),
    ).toMatchObject({ inCohort: true, reason: 'allowlisted_company' });
    expect(
      cohortOf(at('internal', 0, { allowlistUserIds: [USER] }), {
        companyPublicId: null,
        userPublicId: USER,
      }),
    ).toMatchObject({ inCohort: true, reason: 'allowlisted_user' });
    expect(cohortOf(at('all'), { companyPublicId: null, userPublicId: USER })).toMatchObject({
      inCohort: true,
      reason: 'stage_all',
    });
  });

  it('keeps only the pre-P1 baseline outside the cohort, with order points at the tier multiplier only', () => {
    for (const t of ['earn_order', 'earn_signup', 'earn_line_link', 'earn_review', 'earn_referral'])
      expect(baselineEarning(t)).toBe(true);
    expect(baselineEarning('earn_identity_link', 'line')).toBe(true);
    expect(baselineEarning('earn_identity_link', 'google')).toBe(false);
    for (const t of [
      'earn_tax_profile',
      'earn_bonus',
      'earn_survey',
      'earn_review_photo',
      'earn_showcase_consent',
    ])
      expect(baselineEarning(t)).toBe(false);
    const factors = {
      tier: '1.50',
      paymentMethod: '1.20',
      reorderCampaign: '1.50',
      promotion: '1.10',
      campaign: '1.50',
      anniversary: '2.00',
      earlyPay: '1.20',
    };
    expect(cappedFactors(factors, { budgetExhausted: false, inCohort: false })).toEqual({
      tier: '1.50',
      paymentMethod: '1',
      reorderCampaign: '1',
      promotion: '1',
      campaign: '1',
      anniversary: '1',
      earlyPay: '1',
    });
  });

  it('audits a skipped reward outside the cohort and never skips a baseline one', async () => {
    const audit = { record: jest.fn(async () => undefined) };
    const db = {
      user: { findUniqueOrThrow: jest.fn(async () => ({ publicId: USER })) },
      company: { findUnique: jest.fn() },
      companyMember: { findFirst: jest.fn(async () => null) },
    };
    const settings = { at: jest.fn(async () => ({ value: at('internal') })) };
    const s = new LoyaltyRolloutService(settings as never, audit as never);
    const user = { id: 7n, publicId: USER };
    expect(await s.allowsReward(db as never, user, 'earn_review')).toBe(true);
    expect(await s.allowsReward(db as never, user, 'earn_tax_profile')).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ action: 'loyalty.reward_skipped_rollout', resourcePublicId: USER }),
    );
  });

  it('calls a later stage, a higher percent or an added id an advance (a mixed change too)', () => {
    const now = at('percent', 10, { allowlistCompanyIds: [COMPANY], allowlistUserIds: [] });
    expect(grows(now, at('percent', 25, { allowlistCompanyIds: [COMPANY] }))).toBe(true);
    expect(grows(now, at('all'))).toBe(true);
    expect(grows(now, at('percent', 10, { allowlistCompanyIds: [COMPANY], allowlistUserIds: [USER] }))).toBe(
      true,
    );
    expect(grows(now, at('percent', 5, { allowlistCompanyIds: [], allowlistUserIds: [USER] }))).toBe(true);
    expect(grows(now, at('uat', 0, { allowlistCompanyIds: [COMPANY] }))).toBe(false);
    expect(grows(now, at('percent', 5, { allowlistCompanyIds: [COMPANY] }))).toBe(false);
    expect(targetProblem(at('percent', 0))).toBe('percent_range');
    expect(targetProblem(at('all', 10))).toBe('percent_range');
    expect(targetProblem(at('percent', 99))).toBeNull();
  });

  it('sends an advance through loyalty_rollout_advance and applies a rollback at once', async () => {
    const current = at('uat', 0, { allowlistCompanyIds: [COMPANY] });
    const changeFromEditor = jest.fn(async () => ({
      publicId: 'setting',
      versions: [{ status: 'proposed', approvalRequestId: 5n }],
    }));
    const prisma = {
      withTx: (fn: (t: unknown) => unknown) => fn({}),
      company: { count: jest.fn(async () => 1) },
      user: { count: jest.fn(async () => 0) },
      approvalRequest: { findUniqueOrThrow: jest.fn(async () => ({ publicId: 'a5', status: 'pending' })) },
      settingVersion: { findFirst: jest.fn(async () => ({ approvalRequest: { publicId: 'a4' } })) },
    };
    const withdrawInTx = jest.fn(async () => undefined);
    const events: string[] = [];
    const s = new LoyaltyProgrammeAdminService(
      prisma as never,
      { at: jest.fn(async () => ({ value: current })) } as never,
      { changeFromEditor } as never,
      { withdrawInTx } as never,
      {} as never,
      {} as never,
      { record: jest.fn(async (_t: unknown, e: { type: string }) => events.push(e.type)) } as never,
    );
    const actor = { type: 'user', userId: 1n, publicId: 'm', audience: 'staff', scopes: [] } as never;
    const reason = 'ผ่านเกณฑ์ UAT สองสัปดาห์แล้ว';
    expect(
      await s.advance(actor, {
        stage: 'percent',
        percent: 10,
        allowlistCompanyIds: [COMPANY],
        allowlistUserIds: [],
        reason,
      }),
    ).toEqual({
      approvalId: 'a5',
      status: 'pending',
    });
    expect(changeFromEditor).toHaveBeenLastCalledWith(
      actor,
      'loyalty.rollout',
      expect.objectContaining({ reason }),
      { approvalPolicyKey: 'loyalty_rollout_advance' },
    );
    expect(events).toEqual(['loyalty.rollout_advance_requested']);
    await expect(
      s.advance(actor, {
        stage: 'internal',
        percent: 0,
        allowlistCompanyIds: [COMPANY],
        allowlistUserIds: [],
        reason,
      }),
    ).rejects.toMatchObject({ code: 'validation.failed' });
    await s.rollback(actor, {
      stage: 'internal',
      percent: 0,
      allowlistCompanyIds: [COMPANY],
      allowlistUserIds: [],
      reason,
    });
    expect(withdrawInTx).toHaveBeenCalledWith({}, actor, 'a4', 'rolled back', { onBehalf: true });
    expect(changeFromEditor).toHaveBeenLastCalledWith(
      actor,
      'loyalty.rollout',
      expect.objectContaining({ reason }),
    );
    expect(events).toContain('loyalty.rollout_changed');
    await expect(
      s.rollback(actor, { stage: 'all', percent: 0, allowlistCompanyIds: [], allowlistUserIds: [], reason }),
    ).rejects.toMatchObject({ code: 'validation.failed' });
  });

  it('refuses a generic setting edit of loyalty.rollout (settings.dedicated_editor)', async () => {
    const prisma = {
      setting: {
        findUnique: jest.fn(async () => ({ id: 1n, publicId: 's1', key: 'loyalty.rollout', versions: [] })),
      },
    };
    const s = new SettingsAdminService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const actor = { type: 'user', userId: 1n } as never;
    await expect(
      s.proposeChange(
        actor,
        's1',
        { value: at('all'), effectiveFrom: new Date(), reason: 'x' },
        { ownerChecked: true },
      ),
    ).rejects.toMatchObject({ code: 'settings.dedicated_editor' });
  });

  it('shows advisory gate states (unknown without data)', () => {
    expect(gateStatus(null, '15.00', 'min')).toBe('unknown');
    expect(gateStatus('18.40', '15.00', 'min')).toBe('pass');
    expect(gateStatus('17.10', '18.00', 'min')).toBe('attention');
    expect(gateStatus('412800.00', '500000.00', 'max')).toBe('pass');
  });
});
