/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { CapacityDealsService } from '@modules/promotions/capacity-deals.service';
import { publishErrors } from '@modules/promotions/promotion-display';

import { LoyaltyCampaignsService } from './loyalty-campaigns.service';
import { earnOrderPoints } from './points-math';
import {
  addMonthsTo,
  bangkokMonth,
  budgetOf,
  cappedFactors,
  monthRange,
  overrideProblem,
  stateOf,
  thresholdsReached,
  totalSpend,
  usedPctOf,
  withOverride,
} from './programme-budget';
import { ProgrammeBudgetService } from './programme-budget.service';

/** D-507 monthly programme budget: spend, state, alerts once per month × threshold × budget, the guards. */
const SETTING = {
  monthlyBaht: '200000.00',
  alertPcts: [80, 100],
  monthOverrides: { '2026-12': '250000.00' },
};

describe('programme budget rules (D-507)', () => {
  it('uses the Bangkok month and the override of a month', () => {
    expect(bangkokMonth(new Date('2026-11-30T17:30:00Z'))).toBe('2026-12');
    expect(addMonthsTo('2026-12', 1)).toBe('2027-01');
    expect(monthRange('2026-11')).toEqual({
      from: new Date('2026-10-31T17:00:00Z'),
      to: new Date('2026-11-30T17:00:00Z'),
    });
    expect(budgetOf(SETTING, '2026-11')).toEqual({ effective: '200000.00', override: null });
    expect(budgetOf(SETTING, '2026-12')).toEqual({ effective: '250000.00', override: '250000.00' });
  });

  it('spends points + discounts + perks − the factory share', () => {
    expect(
      totalSpend({
        points: '121400.00',
        discounts: '78250.00',
        tierPerks: '16900.00',
        factoryShare: '6550.00',
      }),
    ).toBe('210000.00');
    expect(totalSpend({ points: '0.00', discounts: '0.00', tierPerks: '0.00', factoryShare: '5.00' })).toBe(
      '0.00',
    );
  });

  it('is ok below the first alert, warning from it, exhausted at 100', () => {
    expect(usedPctOf('210000.00', '250000.00')).toBe('84.00');
    expect(stateOf('79.99', [80, 100])).toBe('ok');
    expect(stateOf('84.00', [80, 100])).toBe('warning');
    expect(stateOf('100.00', [80, 100])).toBe('exhausted');
    expect(thresholdsReached('84.00', [100, 80])).toEqual([80]);
    expect(thresholdsReached('101.00', [80, 100])).toEqual([80, 100]);
  });

  it('accepts an override only for this or next month, and only when it raises the budget', () => {
    const now = new Date('2026-11-22T02:00:00Z');
    expect(overrideProblem(SETTING, { month: '2026-11', amount: '300000.00' }, now)).toBeNull();
    expect(overrideProblem(SETTING, { month: '2026-11', amount: '200000.00' }, now)).toBe('must_raise');
    expect(overrideProblem(SETTING, { month: '2026-12', amount: '240000.00' }, now)).toBe('must_raise');
    expect(overrideProblem(SETTING, { month: '2027-01', amount: '300000.00' }, now)).toBe(
      'month_out_of_range',
    );
    expect(overrideProblem(SETTING, { month: '2026-10', amount: '300000.00' }, now)).toBe(
      'month_out_of_range',
    );
    expect(withOverride(SETTING, '2026-11', '300000')).toEqual({
      ...SETTING,
      monthOverrides: { '2026-12': '250000.00', '2026-11': '300000.00' },
    });
  });

  it('caps campaign, anniversary, reorder campaign and promotion at 1.00, keeps tier, payment and early pay', () => {
    const factors = {
      tier: '1.25',
      paymentMethod: '1.20',
      reorderCampaign: '1.50',
      promotion: '1.10',
      campaign: '1.50',
      anniversary: '2.00',
      earlyPay: '1.20',
    };
    expect(cappedFactors(factors, { budgetExhausted: true, inCohort: true })).toEqual({
      ...factors,
      reorderCampaign: '1',
      promotion: '1',
      campaign: '1',
      anniversary: '1',
    });
    expect(cappedFactors(factors, { budgetExhausted: false, inCohort: true })).toBe(factors);
    // 10 units (THB 5,000): tier × payment × early pay = ×1.80 → 18 points once capped, ×3.00 (the cap) otherwise.
    expect(
      earnOrderPoints(
        '5000.00',
        '500.00',
        cappedFactors(factors, { budgetExhausted: true, inCohort: true }),
        '3.00',
      ).points,
    ).toBe(18);
    expect(earnOrderPoints('5000.00', '500.00', factors, '3.00').points).toBe(30);
  });
});

describe('programme budget guards (D-507)', () => {
  const visible = {
    visibility: 'public' as const,
    status: 'active',
    kind: 'automatic',
    systemKey: null,
    slug: 'deal',
    display: { headline: { th: 'ลด' }, terms: { th: 'เงื่อนไข' } },
  };

  it('adds budget_exhausted to the publish guard of discretionary promotions only', () => {
    expect(
      publishErrors({ ...visible, origin: 'manual', budgetExhausted: true } as never).map((e) => e.code),
    ).toContain('budget_exhausted');
    expect(
      publishErrors({ ...visible, origin: 'capacity_deal', budgetExhausted: true } as never).map(
        (e) => e.code,
      ),
    ).toContain('budget_exhausted');
    expect(
      publishErrors({
        ...visible,
        origin: 'system',
        systemKey: 'tier.free_shipping',
        budgetExhausted: true,
      } as never).map((e) => e.code),
    ).not.toContain('budget_exhausted');
    expect(publishErrors({ ...visible, origin: 'manual', budgetExhausted: false } as never)).toEqual([]);
  });

  it('refuses an admin-rule campaign while the budget is used up (409 loyalty.budget_exhausted)', async () => {
    const tx = { loyaltyCampaign: { create: jest.fn() } };
    const s = new LoyaltyCampaignsService(
      { withTx: (fn: (t: unknown) => unknown) => fn(tx) } as never,
      null as never,
      null as never,
      null as never,
      null as never,
      { exhausted: jest.fn(async () => true) } as never,
    );
    await expect(
      s.create({ type: 'user', userId: 1n } as never, {
        name: 'สะสมแต้มกล่องลูกฟูก ×1.5',
        multiplier: '1.50',
        startsAt: '2026-12-01T00:00:00+07:00',
        endsAt: '2026-12-31T23:59:59+07:00',
        reason: 'year_end_2026',
      }),
    ).rejects.toMatchObject({ code: 'loyalty.budget_exhausted' });
    expect(tx.loyaltyCampaign.create).not.toHaveBeenCalled();
  });

  it('keeps an approved capacity deal as a draft while the budget is used up (promotion.activation_deferred)', async () => {
    const events: string[] = [];
    const tx = {
      approvalRequest: { findUnique: jest.fn(async () => ({ id: 8n, publicId: 'a8' })) },
      capacityDealDraft: { findFirst: jest.fn(async () => ({ id: 1n, promotionId: 70n })) },
      promotion: {
        findUniqueOrThrow: jest.fn(async () => ({ id: 70n, publicId: 'p70', status: 'draft' })),
        updateMany: jest.fn(),
      },
    };
    const s = new CapacityDealsService(
      null as never,
      null as never,
      null as never,
      null as never,
      { record: jest.fn(async (_t: unknown, e: { type: string }) => events.push(e.type)) } as never,
      null as never,
      undefined,
      { exhausted: jest.fn(async () => true) } as never,
    );
    await s.onApprovalOutcome(
      {
        type: 'approval.approved',
        aggregateId: 'a8',
        payload: { policyKey: 'capacity_deal_publish' },
      } as never,
      tx as never,
    );
    expect(tx.promotion.updateMany).not.toHaveBeenCalled();
    expect(events).toEqual(['promotion.activation_deferred']);
  });

  it('fires each threshold once per month × threshold × budget, and again once the budget is raised', async () => {
    const alerts = new Set<string>();
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    const tx = {
      programmeBudgetAlert: {
        findUnique: jest.fn(
          async ({ where }: { where: { month_thresholdPct_budgetAmount: Record<string, unknown> } }) =>
            alerts.has(JSON.stringify(where.month_thresholdPct_budgetAmount)) ? { id: 1n } : null,
        ),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          alerts.add(
            JSON.stringify({
              month: data['month'],
              thresholdPct: data['thresholdPct'],
              budgetAmount: data['budgetAmount'],
            }),
          );
          return { id: 2n };
        }),
      },
    };
    let budget = '200000.00';
    const prisma = {
      withTx: (fn: (t: unknown) => unknown) => fn(tx),
      $queryRaw: jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('points_ledger')) return [{ credited: '200000.00', reversed: null }];
        if (sql.includes('promotion_redemptions'))
          return [{ kind: 'discount', applied: '50000.00', reversed: null }];
        return [{ share: '0.00' }];
      }),
    };
    const settings = {
      at: jest.fn(async (key: string) =>
        key === 'loyalty.programme_budget'
          ? { value: { monthlyBaht: budget, alertPcts: [80, 100], monthOverrides: {} }, versionId: 9n }
          : { value: '60' },
      ),
    };
    const s = new ProgrammeBudgetService(
      prisma as never,
      settings as never,
      {
        record: jest.fn(async (_t: unknown, e: { type: string; payload: Record<string, unknown> }) =>
          events.push(e),
        ),
      } as never,
    );
    const now = new Date('2026-11-21T03:00:00Z');
    // 200,000 × 60 % + 50,000 = 170,000 of 200,000 → 85 %: the 80 % alert, once.
    expect(await s.runAlerts(now)).toBe(1);
    expect(await s.runAlerts(now)).toBe(0);
    expect(events[0]).toMatchObject({
      type: 'programme_budget.threshold_reached',
      payload: { pct: 80, usedPct: '85.00' },
    });
    expect(await s.exhausted(now)).toBe(false);
    budget = '160000.00';
    expect(await s.runAlerts(now)).toBe(2);
    expect(events.slice(1).map((e) => e.payload['pct'])).toEqual([80, 100]);
  });
});
