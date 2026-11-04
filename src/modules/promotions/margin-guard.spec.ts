import { DomainException } from '@common/errors/domain.exception';
import { type CheckoutDraft } from '@modules/checkout/checkout.extensions';

import { actualBuyCost, marginBreach } from './margin-guard';
import { CostBasisCheckout, MarginGuardCheckout } from './margin-guard.extension';
import { evaluatePromotions } from './promotion-engine';

const FLOOR = '10';
// net 10,000, buy 8,000: floor room = 10,000 − 8,000 / 0.9 = 1,111.11; zero-margin room = 2,000.
const order = (
  discounts: { source: string; amount: string; label?: string | null }[],
  buy: string | null = '8000.00',
) => ({
  net: '10000.00',
  buyCostNet: buy,
  discounts: discounts.map((d) => ({ label: null, ...d })),
});

describe('margin guard over the whole stack (D-504)', () => {
  it('leaves a plain order without promotions unaffected', () => {
    expect(marginBreach(order([]), FLOOR)).toBeNull();
    expect(marginBreach(order([], '9900.00'), FLOOR)).toBeNull();
  });

  it('accepts a stack that stays at the floor, exactly', () => {
    expect(
      marginBreach(
        order([
          { source: 'coupon', amount: '600.00' },
          { source: 'points_reward', amount: '311.11' },
          { source: 'points_redemption', amount: '200.00' },
        ]),
        FLOOR,
      ),
    ).toBeNull();
  });

  it('refuses the item that makes the combination breach the floor (codes + catalogue + points)', () => {
    expect(
      marginBreach(
        order([
          { source: 'coupon', amount: '600.00', label: 'BOX10' },
          { source: 'points_reward', amount: '400.00', label: 'GP-RW-7Q4K' },
          { source: 'points_redemption', amount: '200.00', label: 'points' },
        ]),
        FLOOR,
      ),
    ).toEqual({ index: 2, source: 'points_redemption', label: 'points', bound: 'margin_floor' });
  });

  it('holds approved discounts to a non-negative margin only, and never lets the order go negative', () => {
    expect(marginBreach(order([{ source: 'discount_memo', amount: '1900.00' }]), FLOOR)).toBeNull();
    expect(
      marginBreach(
        order([
          { source: 'coupon', amount: '1000.00' },
          { source: 'discount_memo', amount: '1100.00' },
        ]),
        FLOOR,
      ),
    ).toEqual({ index: 1, source: 'discount_memo', label: null, bound: 'zero_margin' });
  });

  it('uses the actual purchase cost when it is known and differs from the price table', () => {
    const stack = [{ source: 'coupon', amount: '1000.00' }];
    // Table: buy 8,000 → room 1,111.11 → a 1,000 coupon is fine.
    expect(marginBreach(order(stack, '8000.00'), FLOOR)).toBeNull();
    // Actual job cost 1.05/pc × 8,000 pcs + 300 delivery = 8,700 → room 333.33 → refused.
    const actual = actualBuyCost({ buyCostNet: '5250.00', quantity: 5000 }, 8000, '300.00')!;
    expect(actual.toFixed(2)).toBe('8700.00');
    expect(marginBreach(order(stack, actual.toFixed(2)), FLOOR)).toMatchObject({
      index: 0,
      bound: 'margin_floor',
    });
    expect(actualBuyCost(null, 8000, '0')).toBeNull();
  });

  it('agrees with the promotion engine: a single promotion the engine capped never breaches', () => {
    const r = evaluatePromotions(
      [
        {
          id: 'p',
          kind: 'automatic',
          priority: 100,
          stacking: 'stackable',
          stackGroup: null,
          conditions: {},
          benefit: { type: 'percent', pct: '50' },
          budgetLeft: null,
        },
      ],
      [
        {
          order: 0,
          line: 0,
          lineType: 'product',
          productTypeCode: 'folding_carton',
          categoryCode: null,
          catalogProductId: null,
          quantity: 1000,
          net: '10000.00',
          vatPct: '7',
        },
      ],
      [{ order: 0, buyCostNet: '8000.00' }],
      {
        channel: 'web',
        segment: 'new',
        b2b: false,
        firstOrder: true,
        paymentMethod: null,
        zoneCodes: [],
        marginFloorPct: FLOOR,
      },
    );
    expect(
      marginBreach(
        order(r.discounts.map((d) => ({ source: 'automatic_promotion', amount: d.amount }))),
        FLOOR,
      ),
    ).toBeNull();
  });
});

describe('checkout extensions (D-504)', () => {
  const line = { lineType: 'product', netAmount: '10000.00', discountAmount: '0.00' };
  const draftOf = (discounts: { source: string; amount: string; meta?: Record<string, unknown> }[]) =>
    ({
      at: new Date('2026-11-04T07:00:00Z'),
      state: {},
      orders: [
        {
          lines: [line],
          discounts,
          buyCostNet: '8000.00',
          reorderOfOrderId: 7n,
          selectedFactoryId: 3n,
          quantity: 8000,
          legs: [{ cost: '300.00' }],
        },
      ],
    }) as unknown as CheckoutDraft;
  const settings = { at: jest.fn().mockResolvedValue({ value: '10', versionId: 1n }) };
  const guard = new MarginGuardCheckout({ register: jest.fn() } as never, settings as never);

  it('refuses the breaching item with promotions.margin_floor', async () => {
    const draft = draftOf([
      { source: 'coupon', amount: '1000.00', meta: { code: 'BOX10' } },
      { source: 'points_redemption', amount: '200.00' },
    ]);
    await expect(guard.adjust(draft)).rejects.toThrow(DomainException);
    await expect(guard.adjust(draft)).rejects.toMatchObject({
      code: 'promotions.margin_floor',
      params: { source: 'points_redemption', code: 'points', bound: 'margin_floor' },
    });
  });

  it('passes an order without discounts without reading the floor', async () => {
    settings.at.mockClear();
    await expect(guard.adjust(draftOf([]))).resolves.toBeUndefined();
    expect(settings.at).not.toHaveBeenCalled();
  });

  it('switches a reorder to the actual job cost, and keeps the table price without one', async () => {
    const draft = draftOf([]);
    const db = {
      productionJob: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            buyPriceSnapshot: { priced: true, buyCostNet: '5250.00' },
            quantityOrdered: 5000,
          })
          .mockResolvedValueOnce(null),
      },
    };
    const basis = new CostBasisCheckout({ register: jest.fn() } as never);
    await basis.adjust(draft, db as never);
    expect(String(draft.orders[0]!.buyCostNet)).toBe('8700');
    expect(draft.state['cost_basis']).toEqual({ 0: 'actual' });
    const table = draftOf([]);
    await basis.adjust(table, db as never);
    expect(table.orders[0]!.buyCostNet).toBe('8000.00');
    expect(table.state['cost_basis']).toEqual({ 0: 'table' });
  });
});
