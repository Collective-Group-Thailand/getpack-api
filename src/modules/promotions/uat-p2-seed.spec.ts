import { UAT_P2_DEALS, UAT_SURVEYS } from '../../../prisma/seed/uat/uat-p2';
import { templateErrors } from '../surveys/surveys';
import { displayErrors, publishErrors, readDisplay } from './promotion-display';
import { assertPromotionShape } from './promotion-schemas';

describe('UAT P2 rehearsal data (seed)', () => {
  it('has v2 deals that pass the shape rules and the publish guard once made public', () => {
    expect(new Set(UAT_P2_DEALS.map((d) => d.slug)).size).toBe(UAT_P2_DEALS.length);
    for (const deal of UAT_P2_DEALS) {
      expect(deal.name.startsWith('UAT · ')).toBe(true);
      expect(
        assertPromotionShape(deal.conditions, deal.benefit, {
          stackGroup: deal.stackGroup ?? null,
          display: deal.display,
        }),
      ).toBe(2);
      expect(displayErrors({ ...deal.display, slug: deal.slug })).toEqual([]);
      expect(
        publishErrors({
          visibility: 'public',
          status: 'active',
          kind: 'automatic',
          systemKey: null,
          slug: deal.slug,
          display: readDisplay(deal.display),
          conditions: deal.conditions,
        }),
      ).toEqual([]);
    }
  });

  it('has survey templates that validate, one per trigger', () => {
    expect(new Set(UAT_SURVEYS.map((s) => s.trigger)).size).toBe(UAT_SURVEYS.length);
    for (const s of UAT_SURVEYS)
      expect(templateErrors({ title: s.title, questions: s.questions })).toEqual([]);
  });
});
