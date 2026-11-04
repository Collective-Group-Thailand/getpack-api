import {
  baht,
  conflicts,
  dealBenefit,
  dealConditions,
  endingSoon,
  inTab,
  matchesProductType,
  myStatusOf,
  notYetText,
  probeOutcome,
  tabCounts,
} from './deals';
import { DealsService } from './deals.service';

const names = new Map([['corrugated', { th: 'กล่องกระดาษลูกฟูก', en: 'Corrugated box' }]]);

/** P1.5 deal cards (API-CHANGES-P15.md, D-481). */
describe('deal cards', () => {
  it('formats baht without needless decimals', () => {
    expect(baht('1500.00')).toBe('฿1,500');
    expect(baht('1234.5')).toBe('฿1,234.50');
    expect(baht('300')).toBe('฿300');
  });

  it('says the benefit in the request language', () => {
    expect(dealBenefit({ type: 'percent', pct: '10', maxAmount: '1500.00' }, 'th')).toEqual({
      kind: 'percent',
      value: '10',
      maxDiscount: '1500.00',
      summary: 'ลด 10% สูงสุด ฿1,500',
    });
    expect(dealBenefit({ type: 'fixed', amount: '300' }, 'en')).toMatchObject({
      kind: 'amount',
      value: '300.00',
      summary: '฿300 off',
    });
    expect(dealBenefit({ type: 'free_shipping' }, 'th')).toMatchObject({
      kind: 'free_shipping',
      summary: 'ส่งฟรี',
    });
    expect(dealBenefit({ type: 'points_multiplier', multiplier: '2' }, 'th').summary).toBe('แต้ม x2');
    expect(
      dealBenefit(
        {
          type: 'tiered',
          basis: 'quantity',
          tiers: [
            { min: '5000', pct: '8' },
            { min: '2000', pct: '5' },
          ],
        },
        'th',
      ),
    ).toMatchObject({ kind: 'tiered', value: '8', summary: '2,000 ชิ้น+ ลด 5%, 5,000 ชิ้น+ ลด 8%' });
    expect(dealBenefit({ type: 'free_design' }, 'en')).toMatchObject({
      kind: 'perk',
      summary: 'Free design',
    });
  });

  it('lists the main conditions in words, never codes of zones or payment methods', () => {
    const c = dealConditions(
      {
        productTypeCodes: ['corrugated'],
        minQuantity: 1000,
        zoneCodes: ['BKK'],
        paymentMethods: ['promptpay'],
      },
      'exclusive',
      'th',
      names,
    );
    expect(c).toEqual([
      { label: 'สินค้า', value: 'กล่องกระดาษลูกฟูก' },
      { label: 'ขั้นต่ำ', value: '1,000 ชิ้น' },
      { label: 'ชำระเงิน', value: 'เฉพาะบางช่องทาง' },
      { label: 'พื้นที่จัดส่ง', value: 'เฉพาะบางพื้นที่' },
      { label: 'ใช้ร่วมกับ', value: 'ใช้ร่วมกับโปรอื่นไม่ได้' },
    ]);
    expect(JSON.stringify(c)).not.toMatch(/BKK|promptpay|โรงงาน|factory/i);
  });

  it('labels "ending soon" under 72 hours — a static flag, no countdown', () => {
    const now = new Date('2026-11-04T00:00:00Z');
    expect(endingSoon(null, now)).toBe(false);
    expect(endingSoon(new Date(now.getTime() + 72 * 3_600_000), now)).toBe(false);
    expect(endingSoon(new Date(now.getTime() + 72 * 3_600_000 - 1), now)).toBe(true);
  });

  it('matches a product type for the PDP badge', () => {
    expect(matchesProductType({}, 'corrugated', 'boxes')).toBe(true);
    expect(matchesProductType({ productTypeCodes: ['corrugated'] }, 'corrugated', null)).toBe(true);
    expect(matchesProductType({ productTypeCodes: ['label_sticker'] }, 'corrugated', null)).toBe(false);
    expect(matchesProductType({ categoryCodes: ['boxes'] }, 'corrugated', 'boxes')).toBe(true);
    expect(matchesProductType({ categoryCodes: ['boxes'] }, 'corrugated', null)).toBe(false);
    expect(matchesProductType({ catalogProductIds: ['x'] }, 'corrugated', 'boxes')).toBe(false);
  });

  it('filters tabs: for_you = the deals for the caller (P2, D-494), points empty until P3', () => {
    const items = [
      { endingSoon: true, forYou: true },
      { endingSoon: false, forYou: false },
    ];
    expect(inTab(items, 'all')).toHaveLength(2);
    expect(inTab(items, 'for_you')).toEqual([items[0]]);
    expect(inTab(items, 'ending_soon')).toHaveLength(1);
    expect(inTab(items, 'points')).toEqual([]);
    expect(tabCounts(items)).toEqual({ all: 2, for_you: 1, ending_soon: 1, points: 0 });
  });

  it("works out the signed-in customer's status", () => {
    const fresh = { orderGroups: 0, returning: false };
    const base = {
      hasCode: true,
      saved: false,
      usedCount: 0,
      usageLimitPerCustomer: 1,
      conditions: {},
      customer: fresh,
    };
    expect(myStatusOf(base).status).toBe('claimable');
    expect(myStatusOf({ ...base, saved: true }).status).toBe('saved');
    expect(myStatusOf({ ...base, usedCount: 1 }).status).toBe('used');
    expect(
      myStatusOf({
        ...base,
        conditions: { firstOrderOnly: true },
        customer: { orderGroups: 2, returning: true },
      }),
    ).toEqual({ status: 'not_eligible', reason: 'first_order_only' });
    expect(
      myStatusOf({
        ...base,
        conditions: { segments: ['new'] },
        customer: { orderGroups: 2, returning: true },
      }),
    ).toEqual({ status: 'not_eligible', reason: 'new_customer_only' });
    expect(myStatusOf({ ...base, hasCode: false, usageLimitPerCustomer: null }).status).toBeNull();
  });
});

describe('applicable codes', () => {
  it('reads the saving and the reason from the checkout preview of the probed code', () => {
    const draft = {
      notices: [
        { code: 'promotion.applied', params: { promotionId: 'p1', code: 'BOX10', amount: '1331.00' } },
        { code: 'promotion.rejected', params: { promotionId: 'p2', code: 'LABEL8', reason: 'quantity' } },
      ],
      orders: [
        {
          discounts: [
            { amount: '1000.00', meta: { promotionId: 'p1', code: 'BOX10' } },
            { amount: '331.00', meta: { promotionId: 'p1', code: 'BOX10' } },
            { amount: '50.00', meta: { promotionId: 'auto', code: null } },
          ],
        },
      ],
    } as unknown as Parameters<typeof probeOutcome>[0];
    const box = probeOutcome(draft, 'p1', 'box10');
    expect(box.applied && box.amount.toFixed(2)).toBe('1331.00');
    expect(probeOutcome(draft, 'p2', 'LABEL8')).toEqual({ applied: false, reason: 'quantity' });
    expect(probeOutcome(draft, 'p3', 'NONE')).toEqual({ applied: false, reason: 'not_applicable' });
  });

  it('knows which codes cannot be combined', () => {
    const s = (stacking: string, stackGroup: string | null = null) => ({ stacking, stackGroup });
    expect(conflicts(s('exclusive'), s('stackable'))).toBe(true);
    expect(conflicts(s('best_of'), s('best_of'))).toBe(true);
    expect(conflicts(s('best_of'), s('stackable'))).toBe(false);
    expect(conflicts(s('stackable', 'product'), s('stackable', 'product'))).toBe(true);
    expect(conflicts(s('stackable', 'product'), s('stackable', 'shipping'))).toBe(false);
  });

  it('explains what is missing', () => {
    expect(notYetText('min_quantity', 'th', { quantity: 1000 })).toBe('สั่งเพิ่มอีก 1,000 ชิ้น');
    expect(notYetText('min_order_value', 'en', { amount: '1200.00' })).toBe('Add ฿1,200 more');
  });
});

describe('the points tab is the reward catalogue (P3, D-498)', () => {
  it('counts rewards in counts.points and keeps them out of the other tabs', () => {
    const items = [
      { endingSoon: false, forYou: true },
      { endingSoon: true, forYou: false },
    ];
    expect(tabCounts(items, 8)).toEqual({ all: 2, for_you: 1, ending_soon: 1, points: 8 });
    expect(inTab(items, 'points')).toEqual([]);
    expect(inTab(items, 'all')).toHaveLength(2);
  });

  it('builds reward cards linking to the redeem page, costs for visitors, no factory word', async () => {
    const rewards = {
      list: jest.fn().mockResolvedValue({
        balance: null,
        items: [
          {
            id: 'r1',
            code: 'free_shipping',
            kind: 'free_shipping',
            name: 'ส่งฟรี 1 คำสั่งซื้อ',
            description: null,
            costPoints: 60,
            valueText: 'ส่งฟรี',
            conditions: ['ขั้นต่ำ ฿2,000'],
            tierRequired: null,
            validityDays: 90,
            canRedeem: null,
            blockedReason: null,
            missingPoints: 0,
            nextAvailableAt: null,
          },
        ],
      }),
    };
    const prisma = {
      rewardCatalogItem: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              publicId: 'r1',
              value: { type: 'free_shipping' },
              activeFrom: new Date('2026-11-01T00:00:00Z'),
              activeTo: null,
            },
          ]),
      },
    };
    const config = { get: () => 'https://getpack.test' };
    const service = new DealsService(
      prisma as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      config as never,
      null as never,
      null as never,
      null as never,
      rewards as never,
    );
    const cards = await (
      service as unknown as {
        rewardCards: (u: bigint | null, l: 'th', a: Date) => Promise<Record<string, unknown>[]>;
      }
    ).rewardCards(null, 'th', new Date('2026-11-04T00:00:00Z'));
    expect(cards[0]).toMatchObject({
      kind: 'reward',
      headline: 'ส่งฟรี 1 คำสั่งซื้อ',
      benefitText: 'ส่งฟรี',
      href: '/account/points/redeem#free_shipping',
      shareUrl: 'https://getpack.test/account/points/redeem#free_shipping',
      reward: { code: 'free_shipping', costPoints: 60, canRedeem: null, blockedReason: null },
      myStatus: null,
    });
    expect(JSON.stringify(cards)).not.toMatch(/factory|โรงงาน|capacity/i);
  });
});
