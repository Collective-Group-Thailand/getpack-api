import { breakage, monthsBetween, pct, sourceOf } from './loyalty-analytics';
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
