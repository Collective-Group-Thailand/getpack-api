/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { DomainException } from '@common/errors/domain.exception';

import { CofundingOffersService, offerEtag } from './cofunding-offers.service';

/** D-506 co-funding offers: capacity deals only, one live offer per deal × factory, the factory's own answer. */
const now = new Date('2026-11-05T03:00:00Z');
const SETTING = {
  enabled: true,
  offerResponseDays: 3,
  maxFixedPerOrder: '5000.00',
  maxCapAmount: '200000.00',
  accountingTreatment: 'contra_discount',
};
const deal = (over: Record<string, unknown> = {}) => ({
  id: 70n,
  publicId: 'p70',
  name: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%',
  origin: 'capacity_deal',
  status: 'draft',
  startsAt: new Date('2026-11-09T00:00:00Z'),
  endsAt: new Date('2026-11-15T16:59:59Z'),
  benefit: { type: 'percent', pct: '5' },
  capacityDeal: {
    productTypeId: 3n,
    weekStart: new Date('2026-11-09'),
    productType: { code: 'corrugated', nameTh: 'กล่องลูกฟูก' },
  },
  ...over,
});
const offerRow = (over: Record<string, unknown> = {}) => ({
  id: 1n,
  publicId: 'o1',
  entityId: 1n,
  factoryId: 9n,
  status: 'proposed',
  respondBy: new Date('2026-11-07T16:59:59Z'),
  rowVersion: 1,
  termsSnapshot: { dealName: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%' },
  factory: { publicId: 'f9', legalName: 'บริษัท ก จำกัด', tradeName: null },
  promotion: { publicId: 'p70', status: 'active' },
  ...over,
});

function harness(
  o: { deal?: ReturnType<typeof deal>; live?: number; perms?: string[]; inScope?: boolean } = {},
) {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const created: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const tx = {
    promotion: { findUnique: jest.fn(async () => o.deal ?? deal()) },
    factory: { findUnique: jest.fn(async () => ({ id: 9n, publicId: 'f9', status: 'active' })) },
    factoryCapability: { count: jest.fn(async () => 1) },
    cofundingOffer: {
      count: jest.fn(async () => o.live ?? 0),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { ...data, id: 1n, publicId: 'o1', entityId: 1n };
      }),
      findUnique: jest.fn(async () => offerRow()),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { ...offerRow(), ...data };
      }),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const prisma = {
    ...tx,
    withTx: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    cofundingOffer: {
      ...tx.cofundingOffer,
      findMany: jest.fn(async () => [
        {
          ...offerRow({ status: 'proposed', respondBy: new Date('2026-11-01T00:00:00Z') }),
          termsSnapshot: { dealName: 'd' },
        },
      ]),
    },
  };
  const surfaces = { assert: jest.fn(async () => undefined) };
  const s = new CofundingOffersService(
    prisma as never,
    { at: jest.fn(async () => ({ value: SETTING })) } as never,
    {
      record: jest.fn(async (_tx: unknown, e: { type: string; payload: Record<string, unknown> }) =>
        events.push(e),
      ),
    } as never,
    { defaultEntityId: jest.fn(async () => 1n) } as never,
    {
      assertInScope: jest.fn(async () => {
        if (o.inScope === false) throw new DomainException('http.not_found');
      }),
      where: jest.fn(async () => ({ factoryId: { in: [9n] } })),
    } as never,
    {
      forUser: jest.fn(async () => ({ permissions: new Set(o.perms ?? ['factory_cofunding.decide']) })),
    } as never,
    surfaces as never,
  );
  return { s, tx, events, created, updates, surfaces };
}

const MARKETER = { type: 'user', userId: 42n, publicId: 'm', audience: 'staff', scopes: [] } as const;
const OWNER = { type: 'user', userId: 7n, publicId: 'f-owner', audience: 'partner', scopes: [] } as const;
const input = {
  factoryId: 'f9',
  mode: 'pct_of_discount' as const,
  sharePct: '40.00',
  fixedAmount: null,
  capAmount: '20000.00',
  validFrom: '2026-11-09T00:00:00Z',
  validTo: '2026-11-15T16:59:59Z',
  respondBy: '2026-11-07T16:59:59Z',
  note: null,
};

describe('CofundingOffersService (D-506)', () => {
  it('proposes to a candidate factory of a capacity deal, snapshots the terms and tells the factory owners', async () => {
    const h = harness();
    await h.s.create(MARKETER, 'p70', input, now);
    expect(h.created[0]).toMatchObject({
      mode: 'pct_of_discount',
      sharePct: '40.00',
      fixedAmount: null,
      proposedById: 42n,
    });
    expect(h.created[0]!['termsSnapshot']).toMatchObject({
      productTypeName: 'กล่องลูกฟูก',
      weekStart: '2026-11-09',
      discountPct: '5',
    });
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.offer_proposed']);
    expect(h.events[0]!.payload).toMatchObject({
      factoryId: 'f9',
      recipientRoles: ['factory_owner'],
      termsText: '40 % ของส่วนลดดีล สูงสุด ฿20,000',
    });
  });

  it('refuses a promotion that is not a capacity deal (422 deal_not_eligible) and an ended deal', async () => {
    await expect(
      harness({ deal: deal({ origin: 'manual', capacityDeal: null }) }).s.create(
        MARKETER as never,
        'p70',
        input,
        now,
      ),
    ).rejects.toMatchObject({ code: 'cofunding.deal_not_eligible' });
    await expect(
      harness({ deal: deal({ status: 'ended' }) }).s.create(MARKETER as never, 'p70', input, now),
    ).rejects.toMatchObject({ code: 'cofunding.deal_not_eligible' });
  });

  it('keeps one live offer per deal × factory (409 offer_exists)', async () => {
    await expect(harness({ live: 1 }).s.create(MARKETER as never, 'p70', input, now)).rejects.toMatchObject({
      code: 'cofunding.offer_exists',
    });
  });

  it('keeps the window inside the deal window', async () => {
    await expect(
      harness().s.create(MARKETER as never, 'p70', { ...input, validTo: '2026-11-20T00:00:00Z' }, now),
    ).rejects.toMatchObject({
      code: 'validation.failed',
    });
  });

  it('is refused while the capacity-deals surface is off', async () => {
    const h = harness();
    h.surfaces.assert.mockRejectedValueOnce(
      new DomainException('loyalty.feature_disabled', { params: { surface: 'capacityDeals' } }),
    );
    await expect(h.s.create(MARKETER as never, 'p70', input, now)).rejects.toMatchObject({
      code: 'loyalty.feature_disabled',
    });
  });

  it('lets only a decide user of that factory answer, before respondBy', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-06T00:00:00Z'));
    try {
      const h = harness();
      await h.s.answer(OWNER, 'o1', 'accept');
      expect(h.updates[0]).toMatchObject({ status: 'accepted', answeredById: 7n });
      expect(h.events.map((e) => e.type)).toEqual(['cofunding.offer_accepted', 'cofunding.offer_answered']);
      await expect(
        harness({ perms: ['factory_cofunding.read'] }).s.answer(OWNER as never, 'o1', 'accept'),
      ).rejects.toMatchObject({ code: 'auth.forbidden' });
      await expect(
        harness({ inScope: false }).s.answer(OWNER as never, 'o1', 'decline', 'ต้นทุนสูง'),
      ).rejects.toMatchObject({ code: 'http.not_found' });
      jest.setSystemTime(new Date('2026-11-08T00:00:00Z'));
      await expect(harness().s.answer(OWNER as never, 'o1', 'accept')).rejects.toMatchObject({
        code: 'cofunding.response_closed',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('withdraws a proposed or accepted offer with If-Match, and nothing else', async () => {
    const h = harness();
    await h.s.withdraw(MARKETER, 'o1', offerEtag(offerRow()), 'ดีลถูกยกเลิก ไม่ต้องร่วมสนับสนุน');
    expect(h.updates[0]).toMatchObject({ status: 'withdrawn', withdrawnById: 42n });
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.offer_withdrawn']);
    const h2 = harness();
    h2.tx.cofundingOffer.findUnique.mockResolvedValue(offerRow({ status: 'declined' }));
    await expect(
      h2.s.withdraw(MARKETER as never, 'o1', offerEtag(offerRow()), 'ดีลถูกยกเลิก ไม่ต้องร่วมสนับสนุน'),
    ).rejects.toMatchObject({ code: 'cofunding.invalid_transition' });
  });

  it('expires unanswered offers past respondBy (the hourly job)', async () => {
    const h = harness();
    expect(await h.s.expireAndEnd(now)).toBe(1);
    expect(h.events.map((e) => e.type)).toEqual(['cofunding.offer_expired']);
  });

  it('never lets routing read offers (the production module imports no co-funding code)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(__dirname, '..', '..', 'production');
    const sources = readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => readFileSync(join(dir, f), 'utf8'));
    expect(sources.filter((src) => /cofunding/i.test(src))).toEqual([]);
  });
});
