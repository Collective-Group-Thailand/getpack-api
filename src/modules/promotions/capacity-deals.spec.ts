/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { MoneyDecimal } from '@common/money/money';

import { CapacityDealsService } from './capacity-deals.service';
import {
  CapacityBookingsOutlook,
  capacityDealDisplay,
  DisabledCapacityOutlook,
  freePctOf,
  qualifies,
} from './capacity-outlook';
import { publishErrors } from './promotion-display';

const SETTING = {
  enabled: true,
  minFreePct: 30,
  discountPct: 5,
  leadTimeDaysSaved: 3,
  horizonWeeks: 1,
  minWeeklyCapacityUnits: 1,
  validityDays: 7,
};
const NOW = new Date('2026-11-04T00:20:00Z'); // Wednesday 07:20 Bangkok

describe('capacity outlook (D-502)', () => {
  it('drafts only at or above minFreePct and minWeeklyCapacityUnits', () => {
    expect(freePctOf(new MoneyDecimal(200), new MoneyDecimal(117))).toBe('41.50');
    expect(qualifies({ capacity: '200', booked: '117', freePct: '41.50' }, SETTING)).toBe(true);
    expect(qualifies({ capacity: '200', booked: '141', freePct: '29.50' }, SETTING)).toBe(false);
    expect(qualifies({ capacity: '200', booked: '140', freePct: '30.00' }, SETTING)).toBe(true);
    expect(qualifies({ capacity: '0.5', booked: '0', freePct: '100.00' }, SETTING)).toBe(false);
    expect(qualifies(null, SETTING)).toBe(false);
  });

  it('sums every producer of the type and returns no producer id; null when nothing is configured', async () => {
    const capacity = {
      weeks: jest.fn(async (factoryId: bigint) =>
        factoryId === 1n
          ? [{ capacity: new MoneyDecimal(120), booked: new MoneyDecimal(100) }]
          : factoryId === 2n
            ? [{ capacity: new MoneyDecimal(80), booked: new MoneyDecimal(17) }]
            : [],
      ),
    };
    const db = {
      factoryCapacity: {
        findMany: jest.fn(async () => [{ factoryId: 1n }, { factoryId: 2n }, { factoryId: 3n }]),
      },
    };
    const o = await new CapacityBookingsOutlook(capacity as never).weekOutlook(db as never, 5n, '2026-11-09');
    expect(o).toEqual({ capacity: '200.000', booked: '117.000', freePct: '41.50' });
    expect(Object.keys(o!).filter((k) => /factor/i.test(k))).toEqual([]);
    db.factoryCapacity.findMany.mockResolvedValueOnce([{ factoryId: 3n }]);
    expect(
      await new CapacityBookingsOutlook(capacity as never).weekOutlook(db as never, 5n, '2026-11-09'),
    ).toBeNull();
    expect(await new DisabledCapacityOutlook().weekOutlook()).toBeNull();
  });

  it('words the deal without a factory or capacity word; the lead-time line only when allowed', () => {
    const d = capacityDealDisplay({ th: 'กล่องลูกฟูก', en: 'corrugated boxes' }, SETTING, true);
    expect(d.headline.th).toBe('สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%');
    expect(d.subline?.th).toBe('คิวผลิตว่าง รับงานเร็วขึ้นสูงสุด 3 วัน');
    expect(capacityDealDisplay({ th: 'กล่อง', en: 'boxes' }, SETTING, false).subline).toBeNull();
    expect(JSON.stringify(d)).not.toMatch(/factory|โรงงาน|capacity|partner|กำลังการผลิต/i);
  });
});

describe('CapacityDealsService (D-502)', () => {
  function harness(existing = false) {
    const promotions: Record<string, unknown>[] = [];
    const drafts: Record<string, unknown>[] = [];
    const events: string[] = [];
    const tx = {
      capacityDealDraft: {
        findUnique: jest.fn(async () => (existing ? { id: 1n } : null)),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          drafts.push(data);
          return { id: 7n, ...data };
        }),
      },
      productType: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 5n,
          code: 'corrugated_rsc',
          nameTh: 'กล่องลูกฟูก',
          nameEn: 'corrugated boxes',
        })),
      },
      promotion: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          promotions.push(data);
          return { id: 70n, publicId: 'p70', ...data };
        }),
      },
      factoryCapacity: { findMany: jest.fn(async () => [{ factoryId: 1n }]) },
    };
    const prisma = { withTx: (fn: (t: unknown) => unknown) => fn(tx) };
    const settings = { at: jest.fn(async () => ({ value: SETTING })) };
    const capacity = {
      nextAvailable: jest.fn(async () => ({ available: true, earliestDate: '2026-11-09' })),
    };
    const s = new CapacityDealsService(
      prisma as never,
      settings as never,
      capacity as never,
      null as never,
      { record: jest.fn(async (_tx: unknown, e: { type: string }) => void events.push(e.type)) } as never,
      { defaultEntityId: async () => 1n } as never,
    );
    const provider = {
      name: 'capacity_bookings',
      weekOutlook: jest.fn(async () => ({ capacity: '200', booked: '117', freePct: '41.50' })),
    };
    return { s, promotions, drafts, events, provider };
  }

  it('drafts one hidden automatic promotion per type × week, not live until approved, and tells Marketing', async () => {
    const h = harness();
    expect(await h.s.draftOne(5n, '2026-11-09', SETTING, h.provider, NOW)).toBe(true);
    expect(h.promotions[0]).toMatchObject({
      kind: 'automatic',
      origin: 'capacity_deal',
      visibility: 'hidden',
      status: 'draft',
      conditions: { productTypeCodes: ['corrugated_rsc'] },
      benefit: { type: 'percent', pct: '5' },
      endsAt: new Date('2026-11-15T23:59:59+07:00'),
    });
    expect(h.drafts[0]).toMatchObject({ freePct: '41.50', provider: 'capacity_bookings' });
    expect(h.events).toEqual(['promotion.capacity_deal_drafted', 'capacity_deal.drafted']);
  });

  it('is idempotent per product type × week', async () => {
    const h = harness(true);
    expect(await h.s.draftOne(5n, '2026-11-09', SETTING, h.provider, NOW)).toBe(false);
    expect(h.promotions).toEqual([]);
    expect(h.provider.weekOutlook).not.toHaveBeenCalled();
  });

  it('uses no outlook when the setting is disabled', () => {
    const h = harness();
    expect(h.s.provider({ ...SETTING, enabled: false }).name).toBe('disabled');
    expect(h.s.provider(SETTING).name).toBe('capacity_bookings');
  });

  it('refuses publication without the approval, and system promotions stay hidden', () => {
    const base = {
      visibility: 'public' as const,
      status: 'active',
      kind: 'automatic',
      systemKey: null,
      slug: 'corrugated-week',
      display: { headline: { th: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%' }, terms: { th: 'ราคารวม VAT แล้ว' } },
    } as Parameters<typeof publishErrors>[0];
    expect(
      publishErrors({ ...base, origin: 'capacity_deal', approvalMissing: true }).map((e) => e.code),
    ).toEqual(['approval_required']);
    expect(publishErrors({ ...base, origin: 'capacity_deal', approvalMissing: false })).toEqual([]);
    expect(publishErrors({ ...base, origin: 'system' }).map((e) => e.code)).toEqual(['system_managed']);
  });

  it('opens the approval with the person who asked as requester (who therefore cannot approve)', async () => {
    const create = jest.fn(async () => ({ id: 9n }));
    const s = new CapacityDealsService(
      null as never,
      null as never,
      null as never,
      { create } as never,
      null as never,
      null as never,
    );
    const tx = {
      capacityDealDraft: {
        findUnique: jest.fn(async () => ({
          id: 1n,
          weekStart: new Date('2026-11-09'),
          freePct: { toFixed: () => '41.50' },
          productType: { code: 'corrugated_rsc', nameTh: 'กล่องลูกฟูก' },
          approvalRequest: null,
          promotion: {
            cofundingOffers: [
              {
                publicId: 'o1',
                status: 'accepted',
                mode: 'pct_of_discount',
                sharePct: '40.00',
                fixedAmount: null,
                capAmount: { toFixed: () => '20000.00', toString: () => '20000.00' },
                accruedAmount: { toFixed: () => '480.00', toString: () => '480.00' },
                factory: { legalName: 'บริษัท ก จำกัด', tradeName: 'โรงงาน ก' },
              },
            ],
          },
        })),
        update: jest.fn(),
      },
      promotion: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 70n,
          publicId: 'p70',
          name: 'n',
          benefit: {},
          display: {},
        })),
      },
    };
    const marketer = { type: 'user', userId: 42n, publicId: 'm', audience: 'staff', scopes: [] };
    await s.requestPublish(tx as never, marketer as never, 70n);
    expect(create).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        policyKey: 'capacity_deal_publish',
        requester: marketer,
        subject: { type: 'promotion', id: 70n, publicId: 'p70' },
      }),
    );
    const payload = (create.mock.calls[0] as unknown as [unknown, { payload: Record<string, unknown> }])[1]
      .payload;
    // D-502: no factory or per-factory capacity figure in the request itself; D-506: the funding snapshot names the
    // co-funding factories (staff approvers only) and getpack as the default funder.
    const { funding, ...rest } = payload;
    expect(JSON.stringify(rest)).not.toMatch(/factory/i);
    expect(funding).toEqual({
      defaultFunder: 'getpack',
      offers: [
        {
          offerId: 'o1',
          factoryName: 'โรงงาน ก',
          status: 'accepted',
          termsText: '40 % ของส่วนลดดีล สูงสุด ฿20,000',
          capAmount: '20000.00',
          accruedAmount: '480.00',
        },
      ],
      acceptedCount: 1,
      factoryShareToDate: '480.00',
    });
    expect(JSON.stringify(funding)).not.toMatch(/free|capacity|utili/i);
  });
});
