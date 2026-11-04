import {
  type AudienceFacts,
  audienceFailures,
  forYouOf,
  matchesAudience,
  productTypeCount,
} from './audience';
import { evaluatePromotions, failedCondition, type PromotionContext } from './promotion-engine';

const FACTS: AudienceFacts = {
  newCustomer: false,
  tier: 'silver',
  businessTypes: ['food'],
  inactiveDays: 120,
  orderedProductTypeCodes: ['corrugated_rsc'],
};

describe('audience segments (D-494)', () => {
  it('matches each key on its own', () => {
    expect(matchesAudience({ newCustomer: false }, FACTS)).toBe(true);
    expect(matchesAudience({ newCustomer: true }, FACTS)).toBe(false);
    expect(matchesAudience({ tiers: ['silver', 'gold'] }, FACTS)).toBe(true);
    expect(matchesAudience({ tiers: ['gold'] }, FACTS)).toBe(false);
    expect(matchesAudience({ businessTypes: ['cosmetics', 'food'] }, FACTS)).toBe(true);
    expect(matchesAudience({ businessTypes: ['cosmetics'] }, FACTS)).toBe(false);
    expect(matchesAudience({ inactiveDaysGte: 90 }, FACTS)).toBe(true);
    expect(matchesAudience({ inactiveDaysGte: 121 }, FACTS)).toBe(false);
    expect(matchesAudience({ orderedProductTypeCodes: ['corrugated_rsc'] }, FACTS)).toBe(true);
    expect(matchesAudience({ orderedProductTypeCodes: ['folding_carton'] }, FACTS)).toBe(false);
  });

  it('needs every key present (AND), any value inside a key (OR)', () => {
    expect(matchesAudience({ tiers: ['silver'], businessTypes: ['food'] }, FACTS)).toBe(true);
    expect(
      audienceFailures({ tiers: ['silver'], businessTypes: ['apparel'], inactiveDaysGte: 200 }, FACTS),
    ).toEqual(['businessTypes', 'inactiveDaysGte']);
  });

  it('never matches business types without a packaging profile, nor inactivity without an order', () => {
    const none: AudienceFacts = { ...FACTS, businessTypes: null, inactiveDays: null };
    expect(matchesAudience({ businessTypes: ['food'] }, none)).toBe(false);
    expect(matchesAudience({ inactiveDaysGte: 1 }, none)).toBe(false);
    // An anonymous caller matches no audience; an empty audience matches everyone.
    expect(matchesAudience({ tiers: ['member'] }, null)).toBe(false);
    expect(matchesAudience(undefined, null)).toBe(true);
  });

  it('fails the engine condition `audience` and lets a matching customer through', () => {
    const ctx: PromotionContext = {
      channel: 'web',
      segment: 'returning',
      b2b: false,
      firstOrder: false,
      paymentMethod: null,
      zoneCodes: [],
      marginFloorPct: '10',
      audience: FACTS,
    };
    const line = {
      order: 0,
      line: 0,
      lineType: 'product' as const,
      productTypeCode: 'corrugated_rsc',
      categoryCode: null,
      catalogProductId: null,
      quantity: 500,
      net: '1000.00',
      vatPct: '7',
    };
    expect(failedCondition({ audience: { tiers: ['gold'] } }, [line], ctx)).toBe('audience');
    expect(failedCondition({ audience: { tiers: ['silver'] } }, [line], ctx)).toBeNull();
    expect(failedCondition({ audience: { tiers: ['silver'] } }, [line], { ...ctx, audience: null })).toBe(
      'audience',
    );
    const result = evaluatePromotions(
      [
        {
          id: 'p',
          kind: 'automatic',
          priority: 1,
          stacking: 'stackable',
          stackGroup: null,
          conditions: { audience: { inactiveDaysGte: 90 } },
          benefit: { type: 'percent', pct: '10' },
          budgetLeft: null,
        },
      ],
      [line],
      [{ order: 0, buyCostNet: '500.00' }],
      ctx,
    );
    expect(result.applied).toEqual(['p']);
  });
});

describe('the "สำหรับคุณ" tab', () => {
  it('signed in: matched audiences with a reason; business type or inactivity never disclosed', () => {
    expect(forYouOf({ audience: { orderedProductTypeCodes: ['corrugated_rsc'] } }, FACTS)).toEqual({
      forYou: true,
      reason: 'ordered_product_type',
    });
    expect(forYouOf({ audience: { tiers: ['silver'] } }, FACTS)).toEqual({ forYou: true, reason: 'tier' });
    expect(forYouOf({ audience: { businessTypes: ['food'] } }, FACTS)).toEqual({
      forYou: true,
      reason: null,
    });
    expect(forYouOf({ audience: { inactiveDaysGte: 90 } }, FACTS)).toEqual({ forYou: true, reason: null });
    expect(forYouOf({ audience: { tiers: ['gold'] } }, FACTS)).toEqual({ forYou: false, reason: null });
    // No audience: only deals for product types I ordered.
    expect(forYouOf({ productTypeCodes: ['corrugated_rsc'] }, FACTS)).toEqual({
      forYou: true,
      reason: 'ordered_product_type',
    });
    expect(forYouOf({ productTypeCodes: ['folding_carton'] }, FACTS).forYou).toBe(false);
  });

  it('signed out: new-customer deals and deals with no audience', () => {
    expect(forYouOf({ audience: { newCustomer: true } }, null)).toEqual({
      forYou: true,
      reason: 'new_customer',
    });
    expect(forYouOf({}, null)).toEqual({ forYou: true, reason: null });
    expect(forYouOf({ audience: { tiers: ['silver'] } }, null).forYou).toBe(false);
    expect(forYouOf({ audience: { newCustomer: true, tiers: ['silver'] } }, null).forYou).toBe(false);
  });
});

describe('product type count', () => {
  it('counts distinct product types among product lines only', () => {
    expect(
      productTypeCount([
        { lineType: 'product', productTypeCode: 'a' },
        { lineType: 'product', productTypeCode: 'a' },
        { lineType: 'shipping', productTypeCode: 'b' },
        { lineType: 'product', productTypeCode: 'c' },
      ]),
    ).toBe(2);
  });
});
