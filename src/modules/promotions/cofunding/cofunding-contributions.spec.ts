/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { MoneyDecimal } from '@common/money/money';

import { CofundingContributionsService } from './cofunding-contributions.service';

/** D-506 contributions: accrue on the funding factory's acceptance, reverse, net at GR, refund after netting. */
const M = (v: string) => new MoneyDecimal(v);
const placed = new Date('2026-11-10T03:00:00Z');
const OFFER = {
  id: 1n,
  publicId: 'o1',
  entityId: 1n,
  factoryId: 9n,
  mode: 'pct_of_discount',
  sharePct: M('40.00'),
  fixedAmount: null,
  capAmount: M('2000.00'),
  accruedAmount: M('0.00'),
  capReachedAt: null,
  answeredAt: new Date('2026-11-09T01:00:00Z'),
  validFrom: new Date('2026-11-09T00:00:00Z'),
  validTo: new Date('2026-11-15T16:59:59Z'),
  withdrawnAt: null,
  termsSnapshot: { dealName: 'ดีล' },
  factory: { publicId: 'f9' },
  promotion: { publicId: 'p70' },
};

function harness(
  o: {
    jobFactory?: bigint;
    offer?: Record<string, unknown> | null;
    orderCreatedAt?: Date;
    cancelled?: boolean;
    contributions?: Record<string, unknown>[];
    live?: number;
  } = {},
) {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const created: Record<string, unknown>[] = [];
  const moves: Record<string, unknown>[] = [];
  const payables: Record<string, unknown>[] = [];
  const tx = {
    productionJob: {
      findUnique: jest.fn(async () => ({
        id: 5n,
        publicId: 'j5',
        orderId: 11n,
        orderLineId: null,
        factoryId: o.jobFactory ?? 9n,
        order: {
          status: o.cancelled ? 'cancelled' : 'in_production',
          cancelledAt: o.cancelled ? new Date() : null,
          createdAt: o.orderCreatedAt ?? placed,
          orderCode: 'GP-2611-00123',
        },
      })),
    },
    orderDiscount: {
      findMany: jest.fn(async () => [
        { promotionId: 70n, orderLineId: null, amount: M('1300.00'), cappedAmount: M('100.00') },
      ]),
    },
    $queryRaw: jest.fn(async () =>
      o.offer === null || (o.jobFactory && o.jobFactory !== 9n) ? [] : [{ id: 1n }],
    ),
    $executeRaw: jest.fn(async () => 1),
    cofundingOffer: {
      findUniqueOrThrow: jest.fn(async () => o.offer ?? OFFER),
      update: jest.fn(async () => ({})),
    },
    cofundingContribution: {
      count: jest.fn(async () => o.live ?? 0),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { ...data, id: 3n, publicId: 'c3' };
      }),
      findMany: jest.fn(async () => o.contributions ?? []),
      updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        moves.push(data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        moves.push(data);
        return { ...(o.contributions?.[0] ?? {}), ...data, id: 3n, publicId: 'c3', entityId: 1n };
      }),
    },
    payableItem: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        payables.push(data);
        return { ...data, id: 77n, publicId: 'pi77' };
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        payables.push(data);
        return data;
      }),
    },
    order: {
      findUnique: jest.fn(async () => ({ id: 11n })),
      findUniqueOrThrow: jest.fn(async () => ({
        publicId: 'ord11',
        orderCode: 'GP-2611-00123',
        productType: { publicId: 'pt3' },
      })),
    },
    factory: {
      findUniqueOrThrow: jest.fn(async () => ({ publicId: 'f9', vendorId: 4n, vendor: { publicId: 'v4' } })),
    },
    promotion: { findUniqueOrThrow: jest.fn(async () => ({ publicId: 'p70' })) },
    billingStatementLine: { findMany: jest.fn(async () => [{ id: 50n, cofundingContributionId: 3n }]) },
  };
  const s = new CofundingContributionsService(
    {} as never,
    {
      record: jest.fn(async (_t: unknown, e: { type: string; payload: Record<string, unknown> }) =>
        events.push(e),
      ),
    } as never,
  );
  return { s, tx, events, created, moves, payables };
}

const event = (type: string, extra: Record<string, unknown> = {}) => ({
  type,
  aggregateId: 'j5',
  occurredAt: '2026-11-11T03:00:00Z',
  payload: extra,
});
const accrued = {
  id: 3n,
  publicId: 'c3',
  entityId: 1n,
  offerId: 1n,
  orderId: 11n,
  factoryId: 9n,
  promotionId: 70n,
  goodsReceiptId: null,
  status: 'accrued',
  capped: false,
  shareAmount: M('480.00'),
  promotion: { name: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%' },
};

describe('CofundingContributionsService (D-506)', () => {
  it('accrues 40 % of the deal discount (after the margin cap) when the funding factory accepts the job', async () => {
    const h = harness();
    expect(await h.s.onJobAccepted(event('production_job.accepted') as never, h.tx as never)).toBe(1);
    expect(h.created[0]).toMatchObject({
      discountAmount: '1200.00',
      shareAmount: '480.00',
      capped: false,
      factoryId: 9n,
    });
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.contribution_accrued']);
  });

  it('accrues nothing for another factory, an order placed before acceptance, a cancelled order or a live share', async () => {
    for (const o of [
      { jobFactory: 8n },
      { orderCreatedAt: new Date('2026-11-09T00:30:00Z') },
      { cancelled: true },
      { live: 1 },
      { offer: { ...OFFER, withdrawnAt: new Date('2026-11-10T00:00:00Z') } },
    ]) {
      const h = harness(o);
      expect(await h.s.onJobAccepted(event('production_job.accepted') as never, h.tx as never)).toBe(0);
      expect(h.created).toEqual([]);
    }
  });

  it('cuts the share at the cap and announces the cap once', async () => {
    const h = harness({ offer: { ...OFFER, accruedAmount: M('1800.00') } });
    await h.s.onJobAccepted(event('production_job.accepted') as never, h.tx as never);
    expect(h.created[0]).toMatchObject({ shareAmount: '200.00', capped: true });
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.contribution_accrued', 'cofunding.cap_reached']);
    expect(h.events[1]!.payload).toMatchObject({ factoryId: 'f9', recipientRoles: ['factory_owner'] });
  });

  it('reverses an accrued share when the job is reassigned away, freeing the cap, posting nothing', async () => {
    const h = harness({ contributions: [accrued] });
    h.tx.productionJob.findUnique.mockResolvedValue({ id: 5n } as never);
    await h.s.onJobWithdrawn(event('production_job.reassigned', { fromJobId: 'j5' }) as never, h.tx as never);
    expect(h.moves[0]).toMatchObject({ status: 'reversed', reverseReason: 'job_reassigned' });
    expect(h.tx.$executeRaw).toHaveBeenCalled();
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.contribution_reversed']);
  });

  it('reverses on cancel before the goods receipt, refunds through a payable after netting (P20FR)', async () => {
    const before = harness({ contributions: [accrued] });
    await before.s.onOrderCancelled(
      { ...event('order.cancelled'), aggregateId: 'ord11' } as never,
      before.tx as never,
    );
    expect(before.moves[0]).toMatchObject({ status: 'reversed', reverseReason: 'order_cancelled' });
    expect(before.payables).toEqual([]);
    const after = harness({ contributions: [{ ...accrued, status: 'netted', goodsReceiptId: 21n }] });
    await after.s.onOrderCancelled(
      { ...event('order.cancelled'), aggregateId: 'ord11' } as never,
      after.tx as never,
    );
    expect(after.payables[0]).toMatchObject({
      source: 'cofunding_refund',
      netAmount: '480.00',
      vatAmount: '0.00',
      status: 'eligible',
      cofundingContributionId: 3n,
    });
    expect(after.moves[0]).toMatchObject({ status: 'refunded', refundPayableItemId: 77n });
    expect(after.events.map((e) => e.type)).toEqual(['cofunding.contribution_refunded']);
    expect(after.events[0]!.payload).toMatchObject({
      shareAmount: '480.00',
      vendorId: 'v4',
      orderCode: 'GP-2611-00123',
    });
  });

  it('nets at the goods receipt, bounded by the payable, reducing its open net and hire-of-work base (P20F)', async () => {
    const h = harness({ contributions: [accrued] });
    const input = {
      orderId: 11n,
      factoryId: 9n,
      goodsReceiptId: 21n,
      grNumber: 'GR-26-00001',
      payable: { id: 30n, openNetAmount: M('300.00'), whtBaseHire: M('300.00') },
      at: new Date('2026-11-18T09:00:00Z'),
    };
    const lines = await h.s.netForGoodsReceipt(h.tx as never, input);
    expect(lines.map((l) => [l.description, l.share.toFixed(2)])).toEqual([
      ['ส่วนร่วมส่วนลด (co-funding) — สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%', '300.00'],
    ]);
    expect(h.moves[0]).toMatchObject({ shareAmount: '300.00', capped: true });
    expect(h.payables[0]).toMatchObject({ openNetAmount: '0.00', whtBaseHire: '0.00' });
    await h.s.linkLines(h.tx as never, input, 99n);
    expect(h.moves.at(-1)).toMatchObject({
      status: 'netted',
      billingStatementLineId: 50n,
      goodsReceiptId: 21n,
    });
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.contribution_netted']);
    expect(h.events[0]!.payload).toMatchObject({
      nettedOn: '2026-11-18',
      vendorId: 'v4',
      promotionId: 'p70',
    });
  });

  it('reverses a share with no payable left to net it from (getpack funds it)', async () => {
    const h = harness({ contributions: [accrued] });
    const lines = await h.s.netForGoodsReceipt(h.tx as never, {
      orderId: 11n,
      factoryId: 9n,
      goodsReceiptId: 21n,
      grNumber: 'GR-1',
      payable: null,
      at: new Date(),
    });
    expect(lines).toEqual([]);
    expect(h.moves[0]).toMatchObject({ status: 'reversed', reverseReason: 'no_payable' });
  });

  it('is idempotent on a replayed acceptance (a live share exists) and on a replayed reversal', async () => {
    const h = harness({ live: 1 });
    expect(await h.s.onJobAccepted(event('production_job.accepted') as never, h.tx as never)).toBe(0);
    const r = harness({ contributions: [] });
    await r.s.onOrderCancelled({ ...event('order.cancelled'), aggregateId: 'ord11' } as never, r.tx as never);
    expect(r.events).toEqual([]);
  });
});
