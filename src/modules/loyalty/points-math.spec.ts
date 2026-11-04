import { MoneyDecimal } from '@common/money/money';
import fc from 'fast-check';

import {
  activityCapCheck,
  anniversaryMonthOf,
  anniversaryMultiplier,
  bestCampaign,
  bestPromotionMultiplier,
  type CampaignRule,
  combineMultipliers,
  earlyPayMultiplier,
  earnOrderPoints,
  earnPoints,
  paymentMultiplier,
  pointsAfterRefund,
  pointsForBaht,
  redeemablePoints,
  tierFor,
  type TierRule,
} from './points-math';

const TIERS: TierRule[] = [
  { tier: 'member', minSpend12m: '0.00', multiplier: '1' },
  { tier: 'silver', minSpend12m: '50000.00', multiplier: '1.25' },
  { tier: 'gold', minSpend12m: '200000.00', multiplier: '1.5' },
];

describe('points maths (D-130…D-134)', () => {
  it('earns 1 point per THB 500 before VAT × the tier multiplier, rounded down', () => {
    expect(earnPoints('12504.21', '500.00', '1')).toBe(25);
    expect(earnPoints('12504.21', '500.00', '1.25')).toBe(31);
    expect(earnPoints('12504.21', '500.00', '1.5')).toBe(37);
    expect(earnPoints('499.99', '500.00', '1.5')).toBe(0);
    expect(earnPoints('900.00', '500.00', '1.25')).toBe(1);
  });

  it('converts baht rewards at THB 2.50 per point, rounded down (D-131 table)', () => {
    expect(pointsForBaht('50.00', '2.50')).toBe(20);
    expect(pointsForBaht('20.00', '2.50')).toBe(8);
    expect(pointsForBaht('10.00', '2.50')).toBe(4);
    expect(pointsForBaht('500.00', '2.50')).toBe(200);
    expect(pointsForBaht('11.00', '2.50')).toBe(4);
  });

  it('picks the tier of the 12-month spend', () => {
    expect(tierFor('0.00', TIERS).tier).toBe('member');
    expect(tierFor('49999.99', TIERS).tier).toBe('member');
    expect(tierFor('50000.00', TIERS).tier).toBe('silver');
    expect(tierFor('250000.00', TIERS).tier).toBe('gold');
  });

  it('takes back at least the refunded share of an earning', () => {
    expect(pointsAfterRefund(25, '12504.21', '0.00')).toBe(25);
    expect(pointsAfterRefund(25, '12504.21', '6252.11')).toBe(12);
    expect(pointsAfterRefund(25, '12504.21', '99999.00')).toBe(0);
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 0, max: 100 }),
        (earned, cents, pct) => {
          const base = (cents / 100).toFixed(2);
          const refunded = ((cents * pct) / 10_000).toFixed(2);
          const left = pointsAfterRefund(earned, base, refunded);
          expect(left).toBeGreaterThanOrEqual(0);
          expect(left).toBeLessThanOrEqual(earned);
          // Never more than the proportional share of what is left: left × base ≤ earned × (base − refunded).
          expect(
            new MoneyDecimal(left)
              .mul(base)
              .lte(new MoneyDecimal(earned).mul(new MoneyDecimal(base).sub(refunded))),
          ).toBe(true);
        },
      ),
    );
  });

  it('caps a redemption at 20 % of the order, the margin room and the balance; refuses below THB 10', () => {
    const base = {
      balance: 1000,
      pointValue: '2.50',
      orderValue: '1000.00',
      maxPctOfOrder: '20',
      minimumBaht: '10.00',
      marginRoom: '10000.00',
    };
    expect(redeemablePoints({ ...base, requested: 40 })).toEqual({ points: 40, reason: 'ok' });
    expect(redeemablePoints({ ...base, requested: 500 })).toEqual({ points: 80, reason: 'capped_pct' });
    expect(redeemablePoints({ ...base, requested: 500, marginRoom: '50.00' })).toEqual({
      points: 20,
      reason: 'capped_margin',
    });
    expect(redeemablePoints({ ...base, requested: 500, balance: 30 })).toEqual({
      points: 30,
      reason: 'capped_balance',
    });
    expect(redeemablePoints({ ...base, requested: 3 })).toEqual({ points: 0, reason: 'below_minimum' });
    expect(redeemablePoints({ ...base, requested: 500, marginRoom: '5.00' })).toEqual({
      points: 0,
      reason: 'below_minimum',
    });
  });

  it('D-476: the activity cap admits the 600th point and refuses the 601st, never splitting a reward', () => {
    const cap = pointsForBaht('1500.00', '2.50');
    expect(cap).toBe(600);
    expect(activityCapCheck(592, 8, cap)).toEqual({ allowed: true, remainingPoints: 8 });
    expect(activityCapCheck(593, 8, cap)).toEqual({ allowed: false, remainingPoints: 7 });
    expect(activityCapCheck(600, 1, cap)).toEqual({ allowed: false, remainingPoints: 0 });
    expect(activityCapCheck(0, 0, cap).allowed).toBe(false);
    expect(activityCapCheck(700, 8, cap)).toEqual({ allowed: false, remainingPoints: 0 });
    fc.assert(
      fc.property(fc.nat(1000), fc.integer({ min: 1, max: 200 }), (used, points) => {
        const { allowed } = activityCapCheck(used, points, cap);
        expect(allowed).toBe(used + points <= cap);
      }),
    );
  });
});

describe('order multipliers (D-490, D-492, D-495)', () => {
  const ONE = { tier: '1', paymentMethod: '1', reorderCampaign: '1', promotion: '1' };

  it('multiplies tier × payment × reorder × promotion and rounds the points down', () => {
    // ฿6,000 → 12 units; Silver 1.25 × QR 1.20 × reorder 1.50 = 2.25 → 27 points.
    const r = earnOrderPoints(
      '6000.00',
      '500.00',
      { tier: '1.25', paymentMethod: '1.20', reorderCampaign: '1.50', promotion: '1' },
      '3.00',
    );
    expect(r.points).toBe(27);
    expect(r.multipliers).toEqual({
      tier: '1.25',
      paymentMethod: '1.20',
      reorderCampaign: '1.50',
      promotion: '1.00',
      campaign: '1.00',
      anniversary: '1.00',
      earlyPay: '1.00',
      combined: '2.25',
      capped: false,
    });
    // 12 × 1.875 = 22.5 → 22 (the exact product, never the rounded display value).
    const s = earnOrderPoints('6000.00', '500.00', { ...ONE, tier: '1.25', reorderCampaign: '1.50' }, '3.00');
    expect(s).toMatchObject({ points: 22, multipliers: { combined: '1.88', capped: false } });
  });

  it('caps the combined multiplier at ×3.00', () => {
    // Gold 1.5 × QR 1.2 × reorder 1.5 × promotion 2 = 5.4 → 3.00.
    const r = earnOrderPoints(
      '10000.00',
      '500.00',
      { tier: '1.5', paymentMethod: '1.20', reorderCampaign: '1.50', promotion: '2' },
      '3.00',
    );
    expect(r.multipliers).toMatchObject({ combined: '3.00', capped: true });
    expect(r.points).toBe(60);
    // Exactly at the cap is not "capped".
    expect(combineMultipliers({ ...ONE, tier: '1.5', promotion: '2' }, '3.00').multipliers.capped).toBe(
      false,
    );
  });

  it('gives ×1 without any factor and keeps the floor of the base units first', () => {
    expect(earnOrderPoints('999.99', '500.00', ONE, '3.00').points).toBe(1);
    expect(earnOrderPoints('0', '500.00', { ...ONE, tier: '2' }, '3.00').points).toBe(0);
  });

  it('never exceeds base units × 3 and never decreases when a factor grows (property)', () => {
    const factor = fc.integer({ min: 100, max: 300 }).map((n) => (n / 100).toFixed(2));
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        factor,
        factor,
        factor,
        factor,
        (baht, tier, pay, reorder, promo) => {
          const f = { tier, paymentMethod: pay, reorderCampaign: reorder, promotion: promo };
          const units = Math.floor(baht / 500);
          const r = earnOrderPoints(String(baht), '500.00', f, '3.00');
          expect(r.points).toBeLessThanOrEqual(units * 3);
          expect(r.points).toBeGreaterThanOrEqual(units);
          const more = earnOrderPoints(String(baht), '500.00', { ...f, promotion: '3.00' }, '3.00');
          expect(more.points).toBeGreaterThanOrEqual(r.points);
        },
      ),
    );
  });

  it('gives the payment bonus only when every non-store-credit payment used a listed method', () => {
    const setting = { multiplier: '1.20', methods: ['scb_qr', 'scb_qr_cross_bank', 'bank_transfer_slip'] };
    expect(paymentMultiplier(['scb_qr'], setting)).toBe('1.20');
    expect(paymentMultiplier(['scb_qr', 'store_credit', 'bank_transfer_slip'], setting)).toBe('1.20');
    expect(paymentMultiplier(['scb_qr', 'card_2c2p'], setting)).toBe('1');
    expect(paymentMultiplier(['store_credit'], setting)).toBe('1');
    expect(paymentMultiplier([], setting)).toBe('1');
  });

  it('takes the best promotion points multiplier and ignores other perks', () => {
    expect(
      bestPromotionMultiplier([
        { type: 'points_multiplier', value: '1.5' },
        { type: 'points_multiplier', value: '2' },
        { type: 'bonus_points', value: 50 },
        { type: 'free_design', value: null },
      ]),
    ).toBe('2');
    expect(bestPromotionMultiplier([])).toBe('1');
  });
});

describe('P3 multipliers: campaigns, anniversary, early pay, the ×3.00 cap (D-499)', () => {
  const at = new Date('2026-11-15T05:00:00Z');
  const camp = (id: string, multiplier: string, extra: Partial<CampaignRule> = {}): CampaignRule => ({
    id,
    multiplier,
    startsAt: new Date('2026-11-01T00:00:00+07:00'),
    endsAt: new Date('2026-12-01T00:00:00+07:00'),
    productTypeCodes: null,
    audienceMatches: true,
    ...extra,
  });

  it('takes the best single admin campaign the order matches (window, product type, audience)', () => {
    const order = { createdAt: at, productTypeCode: 'corrugated_rsc' };
    expect(
      bestCampaign(
        [
          camp('a', '1.30'),
          camp('b', '1.50', { productTypeCodes: ['corrugated_rsc'] }),
          camp('c', '2.00', { productTypeCodes: ['folding_carton'] }),
          camp('d', '2.50', { audienceMatches: false }),
          camp('e', '3.00', { startsAt: new Date('2026-11-20T00:00:00+07:00') }),
        ],
        order,
      )?.id,
    ).toBe('b');
    expect(bestCampaign([camp('c', '2.00', { productTypeCodes: ['folding_carton'] })], order)).toBeNull();
  });

  it('gives ×2 in the anniversary month from the first anniversary on', () => {
    const setting = { multiplier: '2.00' };
    const created = new Date('2025-11-03T03:00:00Z');
    expect(anniversaryMultiplier(created, at, setting)).toBe('2.00');
    expect(anniversaryMultiplier(created, new Date('2026-10-31T16:59:00Z'), setting)).toBe('1');
    expect(anniversaryMultiplier(new Date('2026-11-01T03:00:00Z'), at, setting)).toBe('1'); // first year
    expect(anniversaryMultiplier(created, at, undefined)).toBe('1'); // versions before P3
    // Bangkok month: 2025-10-31 18:00 UTC is 1 November in Bangkok.
    expect(anniversaryMonthOf(new Date('2025-10-31T18:00:00Z'))).toBe(11);
  });

  it('gives ×1.2 early pay only to a credit-term group paid in full by one receipt early enough', () => {
    const setting = { multiplier: '1.20', minDaysBeforeDue: 1 };
    const due = new Date('2026-12-10T10:00:00Z');
    const one = (paidAt: Date, extra = {}) => [
      { dueTrigger: 'days_after_delivery', dueAt: due, status: 'paid', payments: [{ paidAt }], ...extra },
    ];
    expect(earlyPayMultiplier(one(new Date('2026-12-08T10:00:00Z')), setting)).toBe('1.20');
    expect(earlyPayMultiplier(one(new Date('2026-12-09T10:00:00Z')), setting)).toBe('1.20');
    expect(earlyPayMultiplier(one(new Date('2026-12-09T10:00:01Z')), setting)).toBe('1');
    expect(
      earlyPayMultiplier(one(new Date('2026-12-01T00:00:00Z'), { dueTrigger: 'at_checkout' }), setting),
    ).toBe('1');
    expect(
      earlyPayMultiplier(
        [
          {
            dueTrigger: 'days_after_delivery',
            dueAt: due,
            status: 'paid',
            payments: [{ paidAt: due }, { paidAt: due }],
          },
        ],
        setting,
      ),
    ).toBe('1');
    expect(earlyPayMultiplier(one(new Date('2026-12-01T00:00:00Z')), undefined)).toBe('1');
  });

  it('holds the ×3.00 combined cap over every factor', () => {
    const all = {
      tier: '2',
      paymentMethod: '1.20',
      reorderCampaign: '1.50',
      promotion: '1',
      campaign: '1.50',
      anniversary: '2.00',
      earlyPay: '1.20',
    };
    const r = earnOrderPoints('10000.00', '500', all, '3.00');
    expect(r.multipliers).toMatchObject({
      combined: '3.00',
      capped: true,
      campaign: '1.50',
      anniversary: '2.00',
      earlyPay: '1.20',
    });
    expect(r.points).toBe(60); // ⌊10000 ÷ 500⌋ = 20 × 3
    const small = earnOrderPoints(
      '10000.00',
      '500',
      {
        tier: '1',
        paymentMethod: '1',
        reorderCampaign: '1',
        promotion: '1',
        campaign: '1.50',
        anniversary: '1',
        earlyPay: '1.20',
      },
      '3.00',
    );
    expect(small).toMatchObject({ points: 36, multipliers: { combined: '1.80', capped: false } });
    // Absent P3 factors are 1 (entries written before P3).
    expect(
      combineMultipliers({ tier: '1.25', paymentMethod: '1', reorderCampaign: '1', promotion: '1' }, '3.00')
        .multipliers,
    ).toMatchObject({
      campaign: '1.00',
      anniversary: '1.00',
      earlyPay: '1.00',
      combined: '1.25',
    });
  });
});
