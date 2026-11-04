import { DomainException } from '@common/errors/domain.exception';

import { assertBenefitVersion, assertPromotionShape, benefitVersionOf } from './promotion-schemas';

const errorsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};

describe('benefit schema v2 (D-497)', () => {
  const V2 = [
    { type: 'free_shipping', maxAmount: '300.00' },
    { type: 'free_sample', maxAmount: '500.00' },
    { type: 'free_rush', daysSaved: 2 },
    { type: 'free_addon', addonCode: 'spot_uv', maxAmount: '1500.00' },
    { type: 'revision_round', rounds: 1 },
  ];

  it('accepts every v2 kind as version 2 and infers the version', () => {
    for (const b of V2) {
      expect(benefitVersionOf(b)).toBe(2);
      expect(assertPromotionShape({}, b, { benefitVersion: 2 })).toBe(1);
      expect(() => assertPromotionShape({}, b)).not.toThrow();
    }
  });

  it('keeps v1 benefits v1, unchanged', () => {
    for (const b of [
      { type: 'percent', pct: '10' },
      { type: 'free_shipping' },
      { type: 'free_design' },
      { type: 'points_multiplier', multiplier: '2' },
    ]) {
      expect(benefitVersionOf(b)).toBe(1);
      expect(() => assertPromotionShape({}, b, { benefitVersion: 1 })).not.toThrow();
      expect(() => assertPromotionShape({}, b, { benefitVersion: 2 })).not.toThrow();
    }
  });

  it('refuses a v2 kind saved as v1 with version_required', () => {
    expect(() => assertBenefitVersion({ type: 'free_rush', daysSaved: 2 }, 1)).toThrow(DomainException);
    expect(
      JSON.stringify(errorsOf(() => assertBenefitVersion({ type: 'free_rush', daysSaved: 2 }, 1))),
    ).toContain('version_required');
    expect(
      JSON.stringify(
        errorsOf(() =>
          assertPromotionShape({}, { type: 'revision_round', rounds: 1 }, { benefitVersion: 1 }),
        ),
      ),
    ).toContain('version_required');
    expect(assertBenefitVersion({ type: 'free_rush', daysSaved: 2 })).toBe(2);
    expect(assertBenefitVersion({ type: 'percent', pct: '5' })).toBe(1);
  });

  it('refuses out-of-range v2 values', () => {
    for (const b of [
      { type: 'free_rush', daysSaved: 6 },
      { type: 'revision_round', rounds: 4 },
      { type: 'free_addon', addonCode: 'Spot UV' },
      { type: 'free_sample', maxAmount: 'x' },
      { type: 'free_addon' },
    ])
      expect(() => assertPromotionShape({}, b, { benefitVersion: 2 })).toThrow(DomainException);
  });
});
