/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { DomainException } from '@common/errors/domain.exception';

import { LoyaltyService } from './loyalty.service';
import {
  bangkokQuarter,
  blockedReasonOf,
  conditionLines,
  couponExpiry,
  couponReturnOf,
  endOfBangkokQuarter,
  itemErrors,
  promotionConditionsOf,
  rewardPreviewOf,
} from './rewards';
import { RewardsService } from './rewards.service';

const NOW = new Date('2026-11-04T07:05:00Z'); // 14:05 Bangkok
const DAY = 86_400_000;
const EXPIRY_CLOCK = { now: NOW };

/** A small in-memory stand-in for the Prisma client: lots, ledger, coupons and redemptions. */
function fakeDb() {
  let seq = 100n;
  const id = () => (seq += 1n);
  const db = {
    lots: [
      { id: 1n, userId: 7n, remaining: 30, expiresAt: new Date(NOW.getTime() + 20 * DAY), earnEntryId: 11n },
      { id: 2n, userId: 7n, remaining: 50, expiresAt: new Date(NOW.getTime() + 200 * DAY), earnEntryId: 12n },
      {
        id: 3n,
        userId: 7n,
        remaining: 100,
        expiresAt: new Date(NOW.getTime() + 300 * DAY),
        earnEntryId: 13n,
      },
    ],
    entries: [] as Record<string, unknown>[],
    consumptions: [] as { id: bigint; lotId: bigint; consumingEntryId: bigint; points: number }[],
    coupons: [] as { id: bigint; code: string; usedCount: number; status: string; promotionId: bigint }[],
    redemptions: [] as Record<string, unknown>[],
    tier: 'member',
    held: 0,
  };
  const withIncludes = (r: Record<string, unknown>) => ({
    ...r,
    bahtValue: { toFixed: () => String(r['bahtValue']) },
    item: { publicId: 'item-pub', code: 'free_shipping', kind: 'free_shipping', name: { th: 'ส่งฟรี' } },
    couponCode: db.coupons.find((c) => c.id === r['couponCodeId']) ?? { code: '', usedCount: 0 },
    usedOrder: null,
    user: { publicId: 'user-pub', displayName: 'ลูกค้า' },
  });
  const client = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      if (strings.join('').includes('ORDER BY'))
        return db.lots
          .filter((l) => l.remaining > 0 && l.expiresAt > NOW)
          .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
          .map((l) => ({ id: l.id, remaining: l.remaining }));
      return [];
    }),
    pointsLot: {
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: bigint };
          data: { remaining: { decrement?: number; increment?: number } };
        }) => {
          const lot = db.lots.find((l) => l.id === where.id)!;
          lot.remaining += (data.remaining.increment ?? 0) - (data.remaining.decrement ?? 0);
          return lot;
        },
      ),
    },
    pointsLotConsumption: {
      create: jest.fn(
        async ({ data }: { data: { lotId: bigint; consumingEntryId: bigint; points: number } }) => {
          const row = { id: id(), ...data };
          db.consumptions.push(row);
          return row;
        },
      ),
      findMany: jest.fn(async ({ where }: { where: { consumingEntryId: bigint } }) =>
        db.consumptions
          .filter((c) => c.consumingEntryId === where.consumingEntryId)
          .reverse()
          .map((c) => ({ ...c, lot: { expiresAt: db.lots.find((l) => l.id === c.lotId)!.expiresAt } })),
      ),
    },
    pointsEntry: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: id(), publicId: `entry-${String(seq)}`, ...data };
        db.entries.push(row);
        return row;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: bigint } }) =>
        db.entries.find((e) => e.id === where.id)!,
      ),
      count: jest.fn(async () => db.held),
    },
    couponCode: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: { code: string; promotionId: bigint } }) => {
        const row = { id: id(), usedCount: 0, status: 'active', ...data };
        db.coupons.push(row);
        return row;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: bigint } }) =>
        db.coupons.find((c) => c.id === where.id)!,
      ),
      update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: { status: string } }) => {
        Object.assign(
          db.coupons.find((c) => c.id === where.id)!,
          data,
        );
      }),
    },
    rewardRedemption: {
      findUnique: jest.fn(
        async ({ where }: { where: { userId_idempotencyKey?: { idempotencyKey: string } } }) => {
          const key = where.userId_idempotencyKey?.idempotencyKey;
          const r = db.redemptions.find((x) => key && x['idempotencyKey'] === key);
          return r ? withIncludes(r) : null;
        },
      ),
      findFirst: jest.fn(
        async ({ where }: { where: { publicId: string } }) =>
          db.redemptions.find((r) => r['publicId'] === where.publicId) ?? null,
      ),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: bigint } }) =>
        withIncludes(db.redemptions.find((r) => r['id'] === where.id)!),
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: id(),
          publicId: data['publicId'] ?? `red-${String(seq)}`,
          status: 'issued',
          createdAt: NOW,
          ...data,
        };
        db.redemptions.push(row);
        return withIncludes(row);
      }),
      update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: Record<string, unknown> }) => {
        Object.assign(
          db.redemptions.find((r) => r['id'] === where.id)!,
          data,
        );
      }),
      groupBy: jest.fn(async ({ where }: { where: { status?: unknown } }) => {
        const mine = db.redemptions.filter((r) =>
          where.status === 'issued' ? r['status'] === 'issued' : r['status'] !== 'cancelled',
        );
        if (mine.length === 0) return [];
        return where.status === 'issued'
          ? [{ itemId: 1n, _count: { _all: mine.length } }]
          : [{ itemId: 1n, _max: { createdAt: mine.at(-1)!['createdAt'] } }];
      }),
    },
    rewardCatalogItem: { findFirst: jest.fn() },
    loyaltyMembership: { findUnique: jest.fn(async () => ({ tier: db.tier })) },
    user: { findUniqueOrThrow: jest.fn(async () => ({ publicId: 'user-pub' })) },
  };
  return { db, client };
}

const ITEM = {
  id: 1n,
  publicId: 'item-pub',
  code: 'free_shipping',
  kind: 'free_shipping',
  name: { th: 'ส่งฟรี 1 คำสั่งซื้อ' },
  description: {},
  costPoints: 60,
  value: { type: 'free_shipping' },
  constraints: { minOrderValue: '2000.00' },
  tierRequired: null as string | null,
  validityDays: 90,
  promotionId: 900n,
  status: 'active',
};

function service(item: typeof ITEM = ITEM) {
  const fake = fakeDb();
  fake.client.rewardCatalogItem.findFirst.mockResolvedValue(item);
  const prisma = {
    withTx: (fn: (tx: unknown) => unknown) => fn(fake.client),
    rewardRedemption: {
      findMany: jest.fn(async () =>
        fake.db.redemptions
          .filter((r) => r['status'] === 'issued' && (r['expiresAt'] as Date) <= EXPIRY_CLOCK.now)
          .map((r) => ({ id: r['id'] })),
      ),
    },
  };
  const settings = {
    at: jest.fn(async (key: string) => ({
      versionId: 1n,
      value:
        key === 'loyalty.point_value'
          ? '2.5'
          : { couponValidityDays: 90, cancelWindowDays: 7, maxOpenPerItem: 2, expiryReminderDaysBefore: 7 },
    })),
  };
  const loyalty = new LoyaltyService(
    null as never,
    settings as never,
    null as never,
    null as never,
    null as never,
  );
  jest.spyOn(loyalty, 'record').mockResolvedValue(undefined);
  jest
    .spyOn(loyalty, 'availableBalance')
    .mockImplementation(async () =>
      fake.db.lots.filter((l) => l.expiresAt > NOW).reduce((a, l) => a + l.remaining, 0),
    );
  const events = { record: jest.fn(async () => ({ id: 1n })) };
  const audit = { record: jest.fn() };
  const s = new RewardsService(
    prisma as never,
    settings as never,
    loyalty,
    events as never,
    audit as never,
    null as never,
    { publish: jest.fn() } as never,
  );
  return { s, ...fake, loyalty, events, prisma };
}

const actor = { type: 'user', userId: 7n, publicId: 'user-pub', audience: 'customer', scopes: [] } as const;
const staffActor = { ...actor, userId: 2n, audience: 'staff' } as const;

describe('reward catalogue rules (D-498)', () => {
  it('blocks in order: held review, tier, frequency, open coupons, points', () => {
    const base = {
      balance: 50,
      tier: 'silver',
      costPoints: 60,
      tierRequired: null,
      constraints: {},
      lastRedeemedAt: null,
      openCount: 0,
      maxOpenPerItem: 2,
      held: false,
      now: NOW,
    };
    expect(blockedReasonOf(base)).toEqual({
      reason: 'insufficient_points',
      missingPoints: 10,
      nextAvailableAt: null,
    });
    expect(blockedReasonOf({ ...base, balance: 60 }).reason).toBeNull();
    expect(blockedReasonOf({ ...base, tierRequired: 'gold' }).reason).toBe('tier');
    expect(
      blockedReasonOf({ ...base, tier: 'platinum', tierRequired: 'gold', balance: 99 }).reason,
    ).toBeNull();
    expect(blockedReasonOf({ ...base, openCount: 2 }).reason).toBe('open_limit');
    expect(blockedReasonOf({ ...base, held: true }).reason).toBe('held');
  });

  it('allows the free sample once every 3 months', () => {
    const sample = {
      balance: 500,
      tier: 'member',
      costPoints: 80,
      tierRequired: null,
      constraints: { perUserEveryMonths: 3 },
      openCount: 0,
      maxOpenPerItem: 2,
      held: false,
      now: NOW,
    };
    const last = new Date('2026-09-10T03:00:00Z');
    expect(blockedReasonOf({ ...sample, lastRedeemedAt: last })).toEqual({
      reason: 'frequency',
      missingPoints: 0,
      nextAvailableAt: new Date('2026-12-10T03:00:00Z'),
    });
    expect(
      blockedReasonOf({ ...sample, lastRedeemedAt: new Date('2026-08-01T00:00:00Z') }).reason,
    ).toBeNull();
  });

  it('checks item shape: kind ↔ value, the cash-off minimum order (cap_floor), ranges, window', () => {
    const ok = {
      kind: 'cash_off',
      value: { type: 'fixed', amount: '100.00' },
      constraints: { minOrderValue: '500.00' },
      costPoints: 40,
      validityDays: 90,
      activeFrom: NOW,
      activeTo: null,
    };
    expect(itemErrors(ok)).toEqual([]);
    expect(itemErrors({ ...ok, constraints: { minOrderValue: '499.99' } }).map((e) => e.code)).toEqual([
      'cap_floor',
    ]);
    expect(itemErrors({ ...ok, constraints: {} }).map((e) => e.code)).toEqual(['cap_floor']);
    expect(itemErrors({ ...ok, value: { type: 'percent', pct: '5' } }).map((e) => e.code)).toEqual([
      'kind_mismatch',
    ]);
    expect(
      itemErrors({ ...ok, costPoints: 0, validityDays: 400, activeTo: new Date(NOW.getTime() - 1) }).map(
        (e) => e.code,
      ),
    ).toEqual(['range', 'range', 'after']);
  });

  it('turns constraints into the backing promotion conditions (min order, product types)', () => {
    expect(
      promotionConditionsOf({
        minOrderValue: '2000.00',
        productTypeCodes: ['folding_carton'],
        perUserEveryMonths: 3,
      }),
    ).toEqual({
      minOrderValue: '2000.00',
      productTypeCodes: ['folding_carton'],
    });
    expect(
      conditionLines(
        { kind: 'free_shipping', constraints: { minOrderValue: '2000.00' }, tierRequired: null },
        'th',
      ),
    ).toEqual(['ขั้นต่ำ ฿2,000']);
    expect(
      conditionLines(
        { kind: 'free_sample', constraints: { perUserEveryMonths: 3 }, tierRequired: 'gold' },
        'th',
      ),
    ).toEqual(['1 ครั้งต่อ 3 เดือน', 'สำหรับสมาชิก Gold ขึ้นไป']);
    expect(
      conditionLines({ kind: 'free_rush', constraints: {}, tierRequired: null }, 'th').join(' '),
    ).not.toMatch(/โรงงาน|factory/i);
  });

  it('dates coupons to the end of a Bangkok day and perks to the quarter', () => {
    expect(couponExpiry(NOW, 90).toISOString()).toBe('2027-02-02T16:59:59.000Z');
    expect(bangkokQuarter(new Date('2026-12-31T17:30:00Z'))).toBe('2027-Q1');
    expect(endOfBangkokQuarter(NOW).toISOString()).toBe('2026-12-31T16:59:59.000Z');
  });
});

describe('RewardsService redeem / cancel (D-498)', () => {
  it('consumes lots FIFO by expiry, writes one redeem entry and issues one single-use coupon', async () => {
    const t = service();
    const r = await t.s.redeem(actor, 'item-pub', { idempotencyKey: 'k1' }, NOW);
    expect(t.db.lots.map((l) => l.remaining)).toEqual([0, 20, 100]);
    expect(t.db.consumptions.map((c) => [c.lotId, c.points])).toEqual([
      [1n, 30],
      [2n, 30],
    ]);
    expect(t.db.entries).toHaveLength(1);
    expect(t.db.entries[0]).toMatchObject({ entryType: 'redeem', points: -60, bahtValue: '150.00' });
    expect((t.db.entries[0]!['meta'] as { rewardRedemptionId: string }).rewardRedemptionId).toBe(r.publicId);
    expect(t.db.coupons).toHaveLength(1);
    expect(t.db.coupons[0]!.code).toMatch(/^GP-RW-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(r).toMatchObject({ source: 'catalogue', pointsSpent: 60, status: 'issued' });
    expect((r.cancellableUntil as Date).getTime() - NOW.getTime()).toBe(7 * DAY);
    expect(t.loyalty.record).toHaveBeenCalledWith(
      expect.anything(),
      7n,
      expect.anything(),
      'points.redeemed',
      expect.objectContaining({ context: 'catalogue', rewardRedemptionId: r.publicId }),
      actor,
    );
    // Replay with the same Idempotency-Key: the first redemption, nothing written twice.
    const again = await t.s.redeem(actor, 'item-pub', { idempotencyKey: 'k1' }, NOW);
    expect(again.publicId).toBe(r.publicId);
    expect(t.db.entries).toHaveLength(1);
  });

  it('refuses insufficient points, a tier above mine, a changed cost and the open-coupon limit', async () => {
    const poor = service({ ...ITEM, costPoints: 500 });
    await expect(poor.s.redeem(actor as never, 'item-pub', {}, NOW)).rejects.toMatchObject({
      code: 'rewards.insufficient_points',
      params: { missingPoints: 320 },
    });
    const gold = service({ ...ITEM, tierRequired: 'gold' });
    await expect(gold.s.redeem(actor as never, 'item-pub', {}, NOW)).rejects.toMatchObject({
      code: 'rewards.tier_required',
    });
    const t = service();
    await expect(
      t.s.redeem(actor as never, 'item-pub', { expectedCostPoints: 50 }, NOW),
    ).rejects.toMatchObject({
      code: 'rewards.cost_changed',
    });
    await t.s.redeem(actor, 'item-pub', {}, NOW);
    await t.s.redeem(actor, 'item-pub', {}, NOW);
    await expect(t.s.redeem(actor as never, 'item-pub', {}, NOW)).rejects.toMatchObject({
      code: 'rewards.open_limit',
    });
    expect(t.db.entries).toHaveLength(2);
  });

  it('cancels inside 7 days: redeem_reversal back to the same lots, coupon disabled; refused after or once used', async () => {
    const t = service();
    const r = await t.s.redeem(actor, 'item-pub', {}, NOW);
    const later = new Date(NOW.getTime() + 8 * DAY);
    await expect(t.s.cancel(actor as never, r.publicId, { staff: false }, later)).rejects.toMatchObject({
      code: 'rewards.cancel_window_closed',
    });
    const done = await t.s.cancel(actor, r.publicId, { staff: false }, new Date(NOW.getTime() + DAY));
    expect(done.status).toBe('cancelled');
    expect(t.db.lots.map((l) => l.remaining)).toEqual([30, 50, 100]);
    expect(t.db.entries[1]).toMatchObject({ entryType: 'redeem_reversal', points: 60, bahtValue: '150.00' });
    expect(t.db.coupons[0]!.status).toBe('disabled');
    expect(t.loyalty.record).toHaveBeenCalledWith(
      expect.anything(),
      7n,
      expect.anything(),
      'points.redemption_reversed',
      expect.objectContaining({ points: 60, context: 'catalogue' }),
      actor,
    );
    const used = service();
    const u = await used.s.redeem(actor, 'item-pub', {}, NOW);
    used.db.coupons[0]!.usedCount = 1;
    await expect(used.s.cancel(actor as never, u.publicId, { staff: false }, NOW)).rejects.toMatchObject({
      code: 'rewards.coupon_used',
    });
  });

  it('never revives an expired lot: its share lapses (P12C) and only the rest comes back', async () => {
    const t = service();
    const r = await t.s.redeem(actor, 'item-pub', {}, NOW);
    t.db.lots[0]!.expiresAt = new Date(NOW.getTime() + DAY); // lot 1 expires before the cancel
    await t.s.cancel(
      staffActor,
      r.publicId,
      { staff: true, reason: 'ลูกค้าขอยกเลิก — แลกผิดรายการ' },
      new Date(NOW.getTime() + 2 * DAY),
    );
    expect(t.db.entries[1]).toMatchObject({ entryType: 'redeem_reversal', points: 30 });
    expect(t.events.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'reward.coupon_expired',
        payload: expect.objectContaining({ points: 30, bahtValue: '75.00', lapsedOnCancel: true }),
      }),
      staffActor,
    );
  });

  it('expires unused coupons after their end (P12C at the redemption value) and leaves used ones', async () => {
    const t = service();
    const a = await t.s.redeem(actor, 'item-pub', {}, NOW);
    await t.s.redeem(actor, 'item-pub', {}, NOW);
    t.db.coupons[1]!.usedCount = 1;
    EXPIRY_CLOCK.now = new Date(NOW.getTime() + 100 * DAY);
    expect(await t.s.expireDue(EXPIRY_CLOCK.now)).toBe(1);
    EXPIRY_CLOCK.now = NOW;
    expect(t.db.redemptions.map((r) => r['status'])).toEqual(['expired', 'issued']);
    expect(t.db.coupons[0]!.status).toBe('disabled');
    expect(t.events.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'reward.coupon_expired',
        payload: expect.objectContaining({
          redemptionId: a.publicId,
          bahtValue: '150.00',
          source: 'catalogue',
        }),
      }),
      expect.anything(),
    );
  });

  it('has no cash-out or transfer path', () => {
    const methods = Object.getOwnPropertyNames(RewardsService.prototype);
    expect(methods.filter((m) => /cash|transfer|payout|withdraw/i.test(m))).toEqual([]);
    expect(new DomainException('rewards.not_cancellable').code).toBe('rewards.not_cancellable');
  });
});

describe('store.rewards.preview — the API computes the balance after (D-498)', () => {
  it('gives the balance after an eligible redemption and null with the blocked reason otherwise', () => {
    expect(rewardPreviewOf({ balance: 214, costPoints: 60, reason: null })).toEqual({
      costPoints: 60,
      balanceAfter: 154,
      eligible: true,
      reason: null,
    });
    expect(rewardPreviewOf({ balance: 40, costPoints: 60, reason: 'insufficient_points' })).toEqual({
      costPoints: 60,
      balanceAfter: null,
      eligible: false,
      reason: 'insufficient_points',
    });
    expect(rewardPreviewOf({ balance: 500, costPoints: 60, reason: 'tier' })).toMatchObject({
      eligible: false,
      balanceAfter: null,
      reason: 'tier',
    });
  });

  it('previews against my lots and the item rules without writing anything', async () => {
    const t = service();
    Object.assign(t.prisma, { ...t.client, withTx: t.prisma.withTx });
    expect(await t.s.preview(7n, 'item-pub', NOW)).toEqual({
      costPoints: 60,
      balanceAfter: 120,
      eligible: true,
      reason: null,
    });
    expect(t.db.entries).toHaveLength(0);
    const gold = service({ ...ITEM, tierRequired: 'gold' });
    Object.assign(gold.prisma, { ...gold.client, withTx: gold.prisma.withTx });
    expect(await gold.s.preview(7n, 'item-pub', NOW)).toMatchObject({ eligible: false, reason: 'tier' });
    const none = service();
    Object.assign(none.prisma, { ...none.client, withTx: none.prisma.withTx });
    none.client.rewardCatalogItem.findFirst.mockResolvedValue(null);
    await expect(none.s.preview(7n, 'nope', NOW)).rejects.toMatchObject({ code: 'http.not_found' });
  });

  it('lists the cancel window with every item', async () => {
    const t = service();
    Object.assign(t.prisma, {
      rewardCatalogItem: { findMany: jest.fn(async () => [ITEM]) },
      productType: { findMany: jest.fn(async () => []) },
    });
    const visitor = await t.s.list(null, 'th', NOW);
    expect(visitor.items[0]).toMatchObject({ cancelWindowDays: 7, canRedeem: null });
  });
});

describe('a cancelled order gives its reward coupon back (D-505)', () => {
  const ORDER_ID = 50n;
  function cancelled(t: ReturnType<typeof service>, live = 0, productionStartedAt: Date | null = null) {
    const r = t.db.redemptions[0]!;
    Object.assign(r, { status: 'used', usedOrderId: ORDER_ID, usedAt: NOW });
    Object.assign(t.db.coupons[0]!, { usedCount: 1, status: 'used_up' });
    const tx = {
      ...t.client,
      order: {
        findUnique: jest.fn(async () => ({ id: ORDER_ID, publicId: 'order-pub', productionStartedAt })),
      },
      orderDiscount: {
        findMany: jest.fn(async () => [{ couponCodeId: t.db.coupons[0]!.id }]),
        count: jest.fn(async () => live),
      },
      rewardRedemption: {
        ...t.client.rewardRedemption,
        findMany: jest.fn(async () =>
          t.db.redemptions
            .filter((x) => x['status'] === 'used')
            .map((x) => ({
              ...x,
              bahtValue: { toFixed: () => String(x['bahtValue']) },
              user: { publicId: 'user-pub' },
            })),
        ),
      },
    };
    return { tx, event: { aggregateId: 'order-pub' } as never };
  }

  it('decides: unexpired → return; past its end → reverse a catalogue coupon, expire a tier perk', () => {
    const base = { hasRedeemEntry: true, now: NOW };
    expect(couponReturnOf({ ...base, source: 'catalogue', expiresAt: new Date(NOW.getTime() + DAY) })).toBe(
      'return',
    );
    expect(couponReturnOf({ ...base, source: 'catalogue', expiresAt: NOW })).toBe('reverse');
    expect(couponReturnOf({ ...base, source: 'tier_perk', hasRedeemEntry: false, expiresAt: NOW })).toBe(
      'expire',
    );
  });

  it('returns an unexpired coupon: issued again with the same expiry, the code usable again, no ledger entry', async () => {
    const t = service();
    const r = await t.s.redeem(actor, 'item-pub', {}, NOW);
    const expiresAt = r.expiresAt;
    const { tx, event } = cancelled(t);
    await t.s.onOrderCancelled(event, tx as never, new Date(NOW.getTime() + 3 * DAY));
    expect(t.db.redemptions[0]).toMatchObject({
      status: 'issued',
      usedAt: null,
      usedOrderId: null,
      expiresAt,
    });
    expect(t.db.coupons[0]).toMatchObject({ status: 'active', usedCount: 0 });
    expect(t.db.entries).toHaveLength(1);
    expect(t.events.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'reward.coupon_returned',
        payload: expect.objectContaining({ redemptionId: r.publicId, orderId: 'order-pub' }),
      }),
      expect.objectContaining({ type: 'system' }),
    );
  });

  it('reverses the redemption when the coupon has passed its end: the points come back (redeem_reversal, P11R)', async () => {
    const t = service();
    await t.s.redeem(actor, 'item-pub', {}, NOW);
    const { tx, event } = cancelled(t);
    const after = new Date(NOW.getTime() + 15 * DAY);
    t.db.redemptions[0]!['expiresAt'] = new Date(NOW.getTime() + 10 * DAY);
    await t.s.onOrderCancelled(event, tx as never, after);
    expect(t.db.redemptions[0]).toMatchObject({ status: 'cancelled', cancelReason: 'order_cancelled' });
    expect(t.db.entries[1]).toMatchObject({
      entryType: 'redeem_reversal',
      points: 60,
      reason: 'order_cancelled',
    });
    expect(t.db.lots.map((l) => l.remaining)).toEqual([30, 50, 100]);
    expect(t.db.coupons[0]!.status).toBe('disabled');
    expect(t.loyalty.record).toHaveBeenCalledWith(
      expect.anything(),
      7n,
      expect.anything(),
      'points.redemption_reversed',
      expect.objectContaining({ points: 60, context: 'catalogue' }),
      expect.objectContaining({ type: 'system' }),
    );
  });

  it('keeps the coupon used while another live order carries it, and after production started', async () => {
    const t = service();
    await t.s.redeem(actor, 'item-pub', {}, NOW);
    const live = cancelled(t, 1);
    await t.s.onOrderCancelled(live.event, live.tx as never, NOW);
    expect(t.db.redemptions[0]!['status']).toBe('used');
    const started = cancelled(t, 0, NOW);
    await t.s.onOrderCancelled(started.event, started.tx as never, NOW);
    expect(t.db.redemptions[0]!['status']).toBe('used');
    expect(t.db.entries).toHaveLength(1);
  });
});
