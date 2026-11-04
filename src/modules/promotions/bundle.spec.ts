import { DomainException } from '@common/errors/domain.exception';

import { estimatedSaving } from './bundle-pricing.service';
import { displayErrors, publishErrors, readDisplay } from './promotion-display';
import { failedCondition, type PromotionContext } from './promotion-engine';
import { assertPromotionShape, conditionsVersionOf, crossErrors } from './promotion-schemas';

const BUNDLE_ITEMS = [
  { productTypeCode: 'corrugated_rsc', configuration: { lengthMm: 300 }, quantity: 500 },
  { productTypeCode: 'sticker_label', configuration: { shape: 'circle' }, quantity: 1000 },
];
const errorsOf = (fn: () => unknown) => {
  try {
    fn();
    return [];
  } catch (e) {
    return ((e as DomainException).errors ?? []).map((x) => `${x.path}:${x.code}`);
  }
};

describe('conditions v2 schema (D-494)', () => {
  it('accepts every v1 key plus audience and cartProductTypeCountGte; v1 rows keep v1', () => {
    expect(conditionsVersionOf({ productTypeCodes: ['x'] })).toBe(1);
    expect(conditionsVersionOf({ audience: { tiers: ['gold'] } })).toBe(2);
    expect(
      assertPromotionShape(
        { productTypeCodes: ['corrugated_rsc'], audience: { newCustomer: false, tiers: ['silver', 'gold'] } },
        { type: 'percent', pct: '10' },
      ),
    ).toBe(2);
    expect(assertPromotionShape({ minQuantity: 500 }, { type: 'percent', pct: '10' })).toBe(1);
    // v1 refuses v2 keys when asked for v1 explicitly.
    expect(
      errorsOf(() =>
        assertPromotionShape(
          { audience: { tiers: ['gold'] } },
          { type: 'percent', pct: '5' },
          { version: 1 },
        ),
      ),
    ).toContain('conditions:additionalProperties');
  });

  it('refuses unknown audience values and an empty audience', () => {
    const errs = errorsOf(() =>
      assertPromotionShape(
        { audience: { tiers: ['platinum'], businessTypes: ['toys'] } },
        { type: 'percent', pct: '5' },
      ),
    );
    expect(errs.some((e) => e.startsWith('conditions.audience.tiers'))).toBe(true);
    expect(errs.some((e) => e.startsWith('conditions.audience.businessTypes'))).toBe(true);
    expect(errorsOf(() => assertPromotionShape({ audience: {} }, { type: 'percent', pct: '5' }))).toContain(
      'conditions.audience:minProperties',
    );
  });

  it('keeps segments and audience exclusive', () => {
    expect(
      crossErrors({ conditions: { segments: ['new'], audience: { newCustomer: true } }, stackGroup: null }),
    ).toEqual([expect.objectContaining({ path: 'conditions.segments', code: 'exclusive' })]);
  });

  it("locks a bundle to stack group 'bundle' and the stack group to bundles (bundle_pair)", () => {
    expect(crossErrors({ conditions: { cartProductTypeCountGte: 2 }, stackGroup: null })).toEqual([
      expect.objectContaining({ path: 'stackGroup', code: 'bundle_pair' }),
    ]);
    expect(crossErrors({ conditions: {}, stackGroup: 'bundle' })).toEqual([
      expect.objectContaining({ path: 'conditions.cartProductTypeCountGte', code: 'bundle_pair' }),
    ]);
    expect(crossErrors({ conditions: { cartProductTypeCountGte: 2 }, stackGroup: 'bundle' })).toEqual([]);
    expect(crossErrors({ conditions: {}, stackGroup: null, display: { bundle: { items: [] } } })).toEqual([
      expect.objectContaining({ path: 'display.bundle', code: 'bundle_pair' }),
    ]);
  });

  it('needs an audience for a matching-only listing, and never features it', () => {
    expect(crossErrors({ conditions: {}, stackGroup: null, display: { listing: 'matching_only' } })).toEqual([
      expect.objectContaining({ code: 'listing_requires_audience' }),
    ]);
    expect(readDisplay({ listing: 'matching_only', featured: true }).featured).toBe(false);
    expect(readDisplay({}).listing).toBe('everyone');
  });
});

describe('bundle display and publish guard', () => {
  const base = {
    visibility: 'public' as const,
    status: 'active',
    kind: 'automatic',
    systemKey: null,
    slug: 'box-label-set',
    conditions: { cartProductTypeCountGte: 2 },
  };
  const display = (bundle: unknown) =>
    readDisplay({ headline: { th: 'ชุดกล่อง + สติกเกอร์' }, terms: { th: 'ราคารวม VAT' }, bundle });

  it('validates 2–4 items with a product type, a configuration and a quantity', () => {
    expect(displayErrors({ bundle: { items: BUNDLE_ITEMS } })).toEqual([]);
    expect(displayErrors({ bundle: { items: [BUNDLE_ITEMS[0]] } })).toEqual([
      expect.objectContaining({ code: 'bundle_items' }),
    ]);
    expect(
      displayErrors({
        bundle: { items: [...BUNDLE_ITEMS, { productTypeCode: 'X', configuration: 1, quantity: 0 }] },
      })
        .map((e) => e.code)
        .sort(),
    ).toEqual(['pattern', 'range', 'type']);
    expect(displayErrors({ listing: 'vip' })).toEqual([expect.objectContaining({ code: 'enum' })]);
  });

  it('refuses to publish a bundle without enough items or types, or with an item that does not price', () => {
    expect(publishErrors({ ...base, display: display({ items: BUNDLE_ITEMS }) })).toEqual([]);
    expect(publishErrors({ ...base, display: display(null) })).toEqual([
      expect.objectContaining({ code: 'bundle_items' }),
    ]);
    const sameType = [BUNDLE_ITEMS[0], { ...BUNDLE_ITEMS[0]!, quantity: 1000 }];
    expect(publishErrors({ ...base, display: display({ items: sameType }) })).toEqual([
      expect.objectContaining({ code: 'bundle_items' }),
    ]);
    expect(
      publishErrors({ ...base, display: display({ items: BUNDLE_ITEMS }), unpriceableBundleItems: [1] }),
    ).toEqual([expect.objectContaining({ path: 'display.bundle.items[1]', code: 'bundle_unpriceable' })]);
  });

  it('refuses display copy that names an audience attribute (audience_words)', () => {
    const d = readDisplay({
      headline: { th: 'ลูกค้าที่ไม่ได้สั่งนาน รับส่วนลด' },
      terms: { th: 'สำหรับ inactive customers', en: 'For lapsed customers' },
    });
    const codes = publishErrors({ ...base, conditions: {}, display: d }).map((e) => `${e.path}:${e.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'display.headline.th:audience_words',
        'display.terms.th:audience_words',
        'display.terms.en:audience_words',
      ]),
    );
  });

  it('fails `product_type_count` until the cart has enough product types', () => {
    const ctx: PromotionContext = {
      channel: 'web',
      segment: 'returning',
      b2b: false,
      firstOrder: false,
      paymentMethod: null,
      zoneCodes: [],
      marginFloorPct: '10',
    };
    const line = (order: number, code: string) => ({
      order,
      line: 0,
      lineType: 'product' as const,
      productTypeCode: code,
      categoryCode: null,
      catalogProductId: null,
      quantity: 500,
      net: '1000.00',
      vatPct: '7',
    });
    expect(failedCondition({ cartProductTypeCountGte: 2 }, [line(0, 'a')], ctx)).toBe('product_type_count');
    expect(failedCondition({ cartProductTypeCountGte: 2 }, [line(0, 'a'), line(1, 'b')], ctx)).toBeNull();
  });

  it('estimates the saving VAT-exclusive on the priced presets (before the margin guard)', () => {
    const items = [
      { productTypeCode: 'corrugated_rsc', quantity: 500, net: '6912.15', vatPct: '7' },
      { productTypeCode: 'sticker_label', quantity: 1000, net: '1121.50', vatPct: '7' },
    ];
    const promotion = { publicId: 'p', stacking: 'stackable', priority: 1 };
    expect(estimatedSaving({ ...promotion, benefit: { type: 'percent', pct: '8' } }, items)).toBe('642.69');
    expect(estimatedSaving({ ...promotion, benefit: { type: 'fixed', amount: '300.00' } }, items)).toBe(
      '300.00',
    );
  });
});
