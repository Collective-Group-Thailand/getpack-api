/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { breakage, monthsBetween, pct, sourceOf } from './loyalty-analytics';
import { LoyaltyAnalyticsService } from './loyalty-analytics.service';
import { pointsLiabilityAt } from './points-liability';

describe('loyalty analytics (D-495, D-480)', () => {
  it('maps every earn type to its source', () => {
    expect(sourceOf('earn_order')).toBe('order');
    expect(sourceOf('earn_referral')).toBe('referral');
    expect(sourceOf('earn_bonus')).toBe('bonus');
    for (const t of [
      'earn_signup',
      'earn_line_link',
      'earn_identity_link',
      'earn_review',
      'earn_review_photo',
      'earn_packaging_profile',
      'earn_survey',
      'earn_data_refresh',
      'earn_showcase_consent',
      'earn_first_sample',
    ])
      expect([t, sourceOf(t)]).toEqual([t, 'activity']);
    expect(sourceOf('redeem')).toBeNull();
  });

  it('computes breakage actual vs assumed and is reliable from 12 months of data', () => {
    expect(
      breakage({
        windowMonths: 12,
        issuedPoints: 210000,
        expiredPoints: 80220,
        expectedRedemptionRatePct: '60',
        monthsOfData: 7,
        minMonths: 12,
      }),
    ).toEqual({
      windowMonths: 12,
      issuedPoints: 210000,
      expiredPoints: 80220,
      actualPct: '38.20',
      assumedPct: '40.00',
      monthsOfData: 7,
      reliable: false,
    });
    expect(
      breakage({
        windowMonths: 12,
        issuedPoints: 0,
        expiredPoints: 0,
        expectedRedemptionRatePct: '60',
        monthsOfData: 12,
        minMonths: 12,
      }),
    ).toMatchObject({ actualPct: null, reliable: true });
  });

  it('hides rates below 10 customers (k-anonymity)', () => {
    expect(pct(37, 140, 140)).toBe('26.43');
    expect(pct(3, 9, 9)).toBeNull();
    expect(pct(1, 0)).toBeNull();
  });

  it('validates the period (YYYY-MM, from ≤ to, at most 24 months)', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsBetween('2026-10', '2026-09')).toBeNull();
    expect(monthsBetween('2024-01', '2026-01')).toBeNull();
    expect(monthsBetween('2026-13', '2027-01')).toBeNull();
  });

  it('values the liability at the expected redemption rate in force (D-480)', async () => {
    const db = {
      $queryRaw: jest.fn().mockResolvedValue([{ points: 182400n, value: '456000.000000' }]),
      setting: { findFirst: jest.fn().mockResolvedValue({ confirmationStatus: 'pending_cpa' }) },
    };
    const settings = { at: jest.fn().mockResolvedValue({ value: '60', versionId: 418n }) };
    expect(await pointsLiabilityAt(db as never, settings as never, new Date('2026-11-04T03:00:00Z'))).toEqual(
      {
        outstandingPoints: 182400,
        faceValue: '456000.00',
        expectedRedemptionRatePct: '60',
        rateConfirmation: 'pending_cpa',
        rateSettingVersionId: '418',
        estimatedLiability: '273600.00',
      },
    );
    expect(settings.at).toHaveBeenCalledWith(
      'loyalty.expected_redemption_rate_pct',
      expect.objectContaining({ at: new Date('2026-11-04T03:00:00Z') }),
    );
  });
});

describe('funding split per capacity deal (D-506)', () => {
  it('gives getpack the discount less the factory share, totals in meta, capacity deals only', async () => {
    const queryRaw = jest.fn(async (strings: TemplateStringsArray) => {
      expect(strings.join('?')).toMatch(/origin = 'capacity_deal'/);
      return [
        {
          promotion_id: 'p1',
          name: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%',
          product_type_name: 'กล่องลูกฟูก',
          week_start: new Date('2026-11-09'),
          orders: 31n,
          discount_total: '38750.00',
          factory_share: '4320.00',
          reversed: '960.00',
          factory_count: 1n,
          offers_accepted: 1n,
        },
        {
          promotion_id: 'p2',
          name: 'ดีลคิวว่าง',
          product_type_name: 'ฉลาก',
          week_start: new Date('2026-11-02'),
          orders: 2n,
          discount_total: '500.00',
          factory_share: null,
          reversed: null,
          factory_count: 0n,
          offers_accepted: 0n,
        },
      ];
    });
    const deps = [
      { $queryRaw: queryRaw },
      {},
      {},
      { get: jest.fn(async () => null), set: jest.fn(async () => 'OK') },
    ] as unknown as ConstructorParameters<typeof LoyaltyAnalyticsService>;
    const s = new LoyaltyAnalyticsService(...deps);
    const r = await s.funding('2026-11', '2026-11', 1, 50);
    expect(r.data[0]).toMatchObject({
      factoryShare: '4320.00',
      getpackShare: '34430.00',
      reversed: '960.00',
      orders: 31,
    });
    expect(r.data[1]).toMatchObject({ factoryShare: '0.00', getpackShare: '500.00' });
    expect(r.meta).toMatchObject({
      total: 2,
      totals: { discountTotal: '39250.00', factoryShare: '4320.00', getpackShare: '34930.00' },
    });
    await expect(s.funding('2026-11', '2024-01', 1, 50)).rejects.toMatchObject({ code: 'validation.failed' });
  });
});
