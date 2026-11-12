import { randomUUID } from 'node:crypto';

import { systemActor } from '@common/context/actor';
import { MoneyDecimal } from '@common/money/money';
import { CustomersService } from '@modules/customers/customers.service';
import { ActivityRewardsService, REWARD_REVIEW_POLICY } from '@modules/loyalty/activity-rewards.service';
import { LoyaltyService } from '@modules/loyalty/loyalty.service';
import { OrdersService } from '@modules/orders/orders.service';
import { PaymentSchedulesService } from '@modules/payment-schedules/payment-schedules.service';
import { type DomainEventEnvelope, envelopeFromRow } from '@platform/domain-events/domain-event';
import request from 'supertest';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  addAddress,
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  fakeTaxId,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  saveQuote,
  seedShipping,
  setSetting,
  staffToken,
} from '../support/commerce-e2e';

const DAY = 86_400_000;

/** Points: rewards, earning on completion, crediting, reversal, redemption at checkout, expiry (B3.4 slice 2). */
describe('loyalty points (e2e, B3.4)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let loyalty: LoyaltyService;
  /** The customer and order completed in the earning test (reused by reviews and tiers). */
  let completed: { token: string; phone: string; orderId: string };

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    loyalty = ctx.app.get(LoyaltyService);
  });

  afterAll(async () => {
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  const userOf = (phone: string) => ctx.prisma.user.findFirstOrThrow({ where: { phone } });

  /** Runs a loyalty subscriber on the latest event of a type for an aggregate. */
  async function deliver(
    type: string,
    aggregateId: string,
    handler: (e: DomainEventEnvelope, tx: never) => Promise<void>,
  ) {
    const events = await ctx.prisma.domainEvent.findMany({
      where: { type, aggregateId },
      orderBy: { occurredAt: 'asc' },
    });
    for (const e of events) await ctx.prisma.withTx((tx) => handler(envelopeFromRow(e), tx as never));
    return events.length;
  }

  async function cart(token: string, quantity = 1000) {
    const address = await addAddress(ctx, token, postcode);
    const quote = await saveQuote(ctx, token, fixture, [quantity]);
    await as(ctx, token)
      .post('/v1/store/cart/items', {
        quoteId: quote.id,
        quoteOptionId: quote.options[0]!.id,
        designOption: 'own_file',
        destinations: [{ addressId: address.id, quantity }],
      })
      .expect(201);
  }

  /** Pays every instalment of the group (fixture: a succeeded slip payment applied to the schedule). */
  async function payAll(groupPublicId: string) {
    const schedules = ctx.app.get(PaymentSchedulesService);
    await ctx.prisma.withTx(async (tx) => {
      const group = await tx.orderGroup.findUniqueOrThrow({ where: { publicId: groupPublicId } });
      const cash = group.cashAmount.toFixed(2);
      const payment = await tx.payment.create({
        data: {
          entityId: group.entityId,
          orderGroupId: group.id,
          method: 'bank_transfer_slip',
          provider: 'slip',
          status: 'succeeded',
          referenceCode: `E2E${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`,
          amount: cash,
          cashAmount: cash,
          paidAt: new Date(),
        },
      });
      await schedules.applyPayment(tx, group.id, payment.id, cash, systemActor('e2e'));
    });
  }

  /** Drives an order to completed through the facts B4 will record. */
  async function complete(orderPublicId: string) {
    const orders = ctx.app.get(OrdersService);
    await ctx.prisma.withTx(async (tx) => {
      const order = await tx.order.findUniqueOrThrow({ where: { publicId: orderPublicId } });
      for (const fact of [
        { kind: 'artwork_approved' },
        { kind: 'production_started', mode: 'auto' },
        { kind: 'shipped' },
        { kind: 'delivered' },
        { kind: 'completed', mode: 'customer_confirmed' },
      ] as const)
        await orders.applyFact(tx, order.id, fact, systemActor('e2e'));
    });
  }

  it('rewards self sign-up (not CS-created accounts) with THB 50 = 20 points, once', async () => {
    const { phone, token } = await customerToken(ctx, 1);
    const user = await userOf(phone);
    expect(await deliver('customer.registered', user.publicId, (e, tx) => loyalty.onRegistered(e, tx))).toBe(
      1,
    );
    await deliver('customer.registered', user.publicId, (e, tx) => loyalty.onRegistered(e, tx));
    const summary = await as(ctx, token).get('/v1/store/loyalty').expect(200);
    expect(summary.body).toMatchObject({
      tier: 'member',
      availablePoints: 20,
      pendingPoints: 0,
      pointValue: '2.50',
      availableValue: '50.00',
      // D-134 tier progress from the tier settings (U-B0.1): no spend yet → 0 % towards Silver.
      nextTier: 'silver',
      nextTierMinSpend12m: '50000.00',
      nextTierProgressPct: '0.00',
    });
    const ledger = await as(ctx, token).get('/v1/store/loyalty/ledger').expect(200);
    expect(ledger.body.data).toEqual([
      expect.objectContaining({ entryType: 'earn_signup', points: 20, status: 'available' }),
    ]);
  });

  it('earns on completion, credits after the claim window, and takes back a claimed share while pending', async () => {
    const { phone, token } = await customerToken(ctx, 2);
    const user = await userOf(phone);
    await cart(token);
    const placed = await as(ctx, token)
      .post('/v1/store/checkout', {})
      .set('Idempotency-Key', randomUUID())
      .expect(201);
    const orderId = placed.body.orders[0].id as string;
    await payAll(placed.body.id as string);
    await complete(orderId);
    completed = { token, phone, orderId };
    await deliver('order.fact_recorded', orderId, (e, tx) => loyalty.onFact(e, tx));

    const order = await ctx.prisma.order.findUniqueOrThrow({ where: { publicId: orderId } });
    const base = await loyalty.earnBase(ctx.prisma, order.id);
    const earn = await ctx.prisma.pointsEntry.findFirstOrThrow({
      where: { orderId: order.id, entryType: 'earn_order' },
    });
    // 1 point per THB 500, at the order's multipliers: paid by bank-transfer slip only → ×1.20 (D-490, D-495).
    const multipliers = (earn.meta as { multipliers: { paymentMethod: string; combined: string } })
      .multipliers;
    expect(multipliers.paymentMethod).toBe('1.20');
    const expected = new MoneyDecimal(base.toString())
      .div(500)
      .floor()
      .mul(multipliers.combined)
      .floor()
      .toNumber();
    expect(earn).toMatchObject({ status: 'pending', points: expected });
    expect(earn.availableAt!.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
    expect((await as(ctx, token).get('/v1/store/loyalty').expect(200)).body.pendingPoints).toBe(expected);

    // A claim for half the order before the window ends: the earning is credited smaller.
    const reversed = await ctx.prisma.withTx((tx) =>
      loyalty.reverseForOrder(tx, order.id, systemActor('e2e'), new MoneyDecimal(base.toString()).div(2)),
    );
    expect(reversed).toBeGreaterThan(0);
    expect(await loyalty.creditDue(new Date())).toBe(0);
    await loyalty.creditDue(new Date(Date.now() + 8 * DAY));
    const credited = await ctx.prisma.pointsEntry.findUniqueOrThrow({
      where: { id: earn.id },
      include: { lot: true },
    });
    expect(credited.status).toBe('available');
    expect(credited.lot!.points).toBe(expected - reversed);
    expect(credited.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 360 * DAY);
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'points.issued', aggregateId: user.publicId } }),
    ).toBe(1);
  });

  it('redeems points at checkout within the limits and gives them back when the order is cancelled', async () => {
    const { phone, token } = await customerToken(ctx, 3);
    const user = await userOf(phone);
    await deliver('customer.registered', user.publicId, (e, tx) => loyalty.onRegistered(e, tx));
    await cart(token);

    const tooFew = await as(ctx, token)
      .post('/v1/store/checkout/actions/preview', { redeemPoints: 3 })
      .expect(200);
    expect(tooFew.body.notices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'points.rejected',
          params: expect.objectContaining({ reason: 'below_minimum' }),
        }),
      ]),
    );
    const tooMany = await as(ctx, token)
      .post('/v1/store/checkout/actions/preview', { redeemPoints: 500 })
      .expect(200);
    expect(tooMany.body.notices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'points.capped',
          params: expect.objectContaining({ points: 20, reason: 'capped_balance' }),
        }),
      ]),
    );

    const preview = await as(ctx, token)
      .post('/v1/store/checkout/actions/preview', { redeemPoints: 8 })
      .expect(200);
    expect(preview.body.orders[0].discounts).toEqual([
      expect.objectContaining({ source: 'points_redemption', amount: '20.00' }),
    ]);
    expect(preview.body.totals.discountAmount).toBe('20.00');
    const placed = await as(ctx, token)
      .post('/v1/store/checkout', { redeemPoints: 8, expectedGrossAmount: preview.body.totals.grossAmount })
      .set('Idempotency-Key', randomUUID())
      .expect(201);
    expect((await as(ctx, token).get('/v1/store/loyalty').expect(200)).body.availablePoints).toBe(12);
    const group = await ctx.prisma.orderGroup.findUniqueOrThrow({
      where: { publicId: placed.body.id as string },
    });
    expect(
      await ctx.prisma.pointsEntry.findFirst({ where: { orderGroupId: group.id, entryType: 'redeem' } }),
    ).toMatchObject({ points: -8 });
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'points.redeemed', aggregateId: user.publicId } }),
    ).toBe(1);

    await as(ctx, token)
      .post(`/v1/store/order-groups/${group.publicId}/actions/cancel`, { reasonCode: 'customer_request' })
      .expect(200);
    await deliver('order.cancelled', placed.body.orders[0].id as string, (e, tx) =>
      loyalty.onOrderCancelled(e, tx),
    );
    expect((await as(ctx, token).get('/v1/store/loyalty').expect(200)).body.availablePoints).toBe(20);
    const history = await as(ctx, token).get('/v1/store/loyalty/ledger').expect(200);
    expect((history.body.data as { entryType: string }[]).map((e) => e.entryType)).toEqual([
      'redeem_reversal',
      'redeem',
      'earn_signup',
    ]);
  });

  it('reminds 30 days before expiry and expires lots after 12 months (P12)', async () => {
    const { phone } = await customerToken(ctx, 4);
    const user = await userOf(phone);
    await deliver('customer.registered', user.publicId, (e, tx) => loyalty.onRegistered(e, tx));
    const lot = await ctx.prisma.pointsLot.findFirstOrThrow({ where: { userId: user.id } });

    await ctx.prisma.pointsLot.update({
      where: { id: lot.id },
      data: { expiresAt: new Date(Date.now() + 10 * DAY) },
    });
    expect(await loyalty.remindExpiring()).toBeGreaterThanOrEqual(1);
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'points.expiring', aggregateId: user.publicId } }),
    ).toBe(1);
    await loyalty.remindExpiring();
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'points.expiring', aggregateId: user.publicId } }),
    ).toBe(1);

    await ctx.prisma.pointsLot.update({
      where: { id: lot.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await loyalty.expireDue();
    const expired = await ctx.prisma.pointsLot.findUniqueOrThrow({
      where: { id: lot.id },
      include: { earnEntry: true },
    });
    expect(expired.remaining).toBe(0);
    expect(expired.earnEntry.status).toBe('expired');
    const entry = await ctx.prisma.pointsEntry.findFirstOrThrow({
      where: { userId: user.id, entryType: 'expire' },
    });
    expect(entry).toMatchObject({ points: -20 });
    expect(entry.bahtValue.toFixed(2)).toBe('50.00');
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'points.expired', aggregateId: user.publicId } }),
    ).toBe(1);
  });

  it('rewards one review of a delivered order (D-135); Marketing moderates, CS replies, the public sees it (D-265)', async () => {
    const { token, orderId } = completed;
    const review = await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review`, { rating: 5, comment: 'ดีมาก' })
      .expect(201);
    expect(review.body).toMatchObject({ rating: 5, status: 'published', rewardPoints: 10, reply: null });
    const row = await ctx.prisma.orderReview.findFirstOrThrow({
      where: { publicId: review.body.id as string },
    });
    expect(row.orderLineId).not.toBeNull();
    await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review`, { rating: 4 })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('reviews.exists'));
    await as(ctx, token).post(`/v1/store/orders/${orderId}/review`, { rating: 9 }).expect(422);
    await as(ctx, token)
      .get(`/v1/store/orders/${orderId}/review`)
      .expect(200)
      .expect((r) => expect(r.body.id).toBe(review.body.id));

    // An order that is not delivered cannot be reviewed.
    await cart(token);
    const other = await as(ctx, token)
      .post('/v1/store/checkout', {})
      .set('Idempotency-Key', randomUUID())
      .expect(201);
    await as(ctx, token)
      .post(`/v1/store/orders/${other.body.orders[0].id as string}/review`, { rating: 5 })
      .expect(409);

    // D-265: CS replies (an edit is audited); the public list shows it with an abbreviated name.
    const cs = await staffToken(ctx, 'cs');
    await as(ctx, cs)
      .put(`/v1/admin/reviews/${review.body.id as string}/reply`, { body: 'ขอบคุณครับ (fake)' })
      .expect(200);
    const replied = await as(ctx, cs)
      .put(`/v1/admin/reviews/${review.body.id as string}/reply`, { body: 'ขอบคุณที่ไว้วางใจครับ (fake)' })
      .expect(200);
    expect(replied.body.reply).toMatchObject({ body: 'ขอบคุณที่ไว้วางใจครับ (fake)' });
    expect(
      await ctx.prisma.auditLog.count({
        where: { action: 'review.reply_edited', resourcePublicId: review.body.id },
      }),
    ).toBe(1);
    const listed = await request(ctx.server).get('/v1/store/reviews?perPage=100').expect(200);
    const mine = (listed.body.data as { id: string; reviewerName: string; productTypeCode: string }[]).find(
      (r) => r.id === review.body.id,
    )!;
    expect(mine.productTypeCode).toEqual(expect.any(String));
    expect(JSON.stringify(listed.body)).not.toContain(orderId);
    const summary = await request(ctx.server).get('/v1/store/reviews/summary').expect(200);
    expect(summary.body.count).toBeGreaterThanOrEqual(1);

    // D-265: moderation is Marketing's only.
    await as(ctx, await staffToken(ctx, 'cs-lead'))
      .post(`/v1/admin/reviews/${review.body.id as string}/actions/hide`)
      .expect(403);
    const marketing = await staffToken(ctx, 'marketing');
    const hidden = await as(ctx, marketing)
      .post(`/v1/admin/reviews/${review.body.id as string}/actions/hide`)
      .expect(200);
    expect(hidden.body).toMatchObject({ status: 'hidden', rewardPoints: 10 });
    const afterHide = await request(ctx.server).get('/v1/store/reviews?perPage=100').expect(200);
    expect((afterHide.body.data as { id: string }[]).map((r) => r.id)).not.toContain(review.body.id);
    await as(ctx, cs)
      .post(`/v1/admin/reviews/${review.body.id as string}/actions/publish`)
      .expect(403);
  });

  it('recalculates tiers from 12-month spend and changes the earn multiplier (D-134)', async () => {
    const setting = await ctx.prisma.setting.findFirstOrThrow({
      where: { key: 'loyalty.tiers', scopeType: 'platform' },
    });
    const current = await ctx.prisma.settingVersion.findFirstOrThrow({
      where: { settingId: setting.id, status: 'approved' },
      orderBy: { versionNo: 'desc' },
    });
    await setSetting(ctx, 'loyalty.tiers', [
      { tier: 'member', minSpend12m: '0.00', multiplier: '1' },
      { tier: 'silver', minSpend12m: '100.00', multiplier: '1.25' },
      { tier: 'gold', minSpend12m: '999999999.00', multiplier: '1.5' },
    ]);
    try {
      await loyalty.recalculateTiers();
      const user = await userOf(completed.phone);
      const membership = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { userId: user.id } });
      expect(membership).toMatchObject({ tier: 'silver' });
      expect(membership.multiplier.toFixed(2)).toBe('1.25');
      expect(
        await ctx.prisma.domainEvent.count({
          where: { type: 'loyalty.tier_changed', aggregateId: user.publicId },
        }),
      ).toBe(1);
      const summary = await as(ctx, completed.token).get('/v1/store/loyalty').expect(200);
      expect(summary.body).toMatchObject({ tier: 'silver', multiplier: '1.25' });
    } finally {
      await setSetting(ctx, 'loyalty.tiers', current.value);
    }
  });

  it('lets Marketing adjust points with a reason, audited; never below zero', async () => {
    const user = await userOf(completed.phone);
    const marketing = await staffToken(ctx, 'marketing');
    const key = randomUUID();
    const url = `/v1/admin/customers/${user.publicId}/loyalty/adjustments`;
    const added = await as(ctx, marketing)
      .post(url, { points: 40, reason: 'ชดเชยงานล่าช้า' })
      .set('Idempotency-Key', key)
      .expect(201);
    expect(added.body).toMatchObject({ entryType: 'adjust', points: 40, reason: 'ชดเชยงานล่าช้า' });
    const replay = await as(ctx, marketing)
      .post(url, { points: 40, reason: 'ชดเชยงานล่าช้า' })
      .set('Idempotency-Key', key)
      .expect(201);
    expect(replay.body.id).toBe(added.body.id);
    await as(ctx, marketing)
      .post(url, { points: -1_000_000, reason: 'ทดสอบ' })
      .set('Idempotency-Key', randomUUID())
      .expect(409);
    await as(ctx, marketing)
      .post(url, { points: 0, reason: 'ทดสอบ' })
      .set('Idempotency-Key', randomUUID())
      .expect(422);
    await as(ctx, await staffToken(ctx, 'cs'))
      .post(url, { points: 5, reason: 'ทดสอบ' })
      .set('Idempotency-Key', randomUUID())
      .expect(403);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'loyalty.points_adjusted', resourcePublicId: user.publicId },
    });
    expect(audit.category).toBe('finance');
    const ledger = await as(ctx, marketing)
      .get(`/v1/admin/customers/${user.publicId}/loyalty/ledger`)
      .expect(200);
    expect(ledger.body.data[0]).toMatchObject({ entryType: 'adjust', points: 40 });
    // U-B0.2: filter the ledger by entry type; read the customer's consents.
    const adjustments = await as(ctx, marketing)
      .get(`/v1/admin/customers/${user.publicId}/loyalty/ledger?entryType=adjust`)
      .expect(200);
    expect((adjustments.body.data as { entryType: string }[]).every((e) => e.entryType === 'adjust')).toBe(
      true,
    );
    const cs = await staffToken(ctx, 'cs');
    const consents = await as(ctx, cs).get(`/v1/admin/customers/${user.publicId}/consents`).expect(200);
    expect(consents.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ purpose: expect.any(String), outdated: expect.any(Boolean) }),
      ]),
    );
    const summary = await as(ctx, marketing).get(`/v1/admin/customers/${user.publicId}/loyalty`).expect(200);
    expect(summary.body.availablePoints).toBeGreaterThanOrEqual(44);
  });

  // --- P1 onboarding rewards and the earn checklist (D-475…D-477, API-CHANGES-P1.md) ---------------------

  describe('P1 activity rewards', () => {
    let activity: ActivityRewardsService;
    let province: string;

    beforeAll(async () => {
      activity = ctx.app.get(ActivityRewardsService);
      province = (await ctx.prisma.geoProvince.findUniqueOrThrow({ where: { code: 'DEV1' } })).publicId;
    });

    const onActivity = (e: DomainEventEnvelope, tx: never) => activity.onActivityEvent(e, tx);
    const taxProfile = (token: string, taxId: string) =>
      as(ctx, token)
        .post('/v1/store/tax-profiles', {
          taxType: 'juristic',
          name: 'บริษัท ทดสอบแต้ม จำกัด',
          taxId,
          branchType: 'head_office',
          line1: '1 ถนนทดสอบ',
          provinceId: province,
          postcode,
        })
        .expect(201);
    const entries = (userId: bigint, entryType: string) =>
      ctx.prisma.pointsEntry.findMany({ where: { userId, entryType: entryType as never } });
    const tasksOf = async (token: string) =>
      (await as(ctx, token).get('/v1/store/loyalty/tasks').expect(200)).body as {
        tasks: {
          code: string;
          points: number;
          status: string;
          heldReason: string | null;
          recommended: boolean;
        }[];
        earnedPoints: number;
        remainingPoints: number;
        capPoints: number;
        capRemainingPoints: number;
        pointValue: string;
      };

    it('earns each onboarding reward once at the setting value and lists it on the checklist (D-475)', async () => {
      const { phone, token } = await customerToken(ctx, 21);
      const user = await userOf(phone);
      await deliver('customer.registered', user.publicId, (e, tx) => loyalty.onRegistered(e, tx));
      // OTP sign-up verified the phone: `customer.phone_verified` was emitted with the account.
      expect(await deliver('customer.phone_verified', user.publicId, onActivity)).toBe(1);
      await addAddress(ctx, token, postcode);
      await taxProfile(token, fakeTaxId(ctx, 21));
      for (let round = 0; round < 2; round++) {
        await deliver('customer.address_created', user.publicId, onActivity);
        await deliver('customer.tax_profile_created', user.publicId, onActivity);
        await deliver('customer.phone_verified', user.publicId, onActivity);
      }
      expect((await entries(user.id, 'earn_phone_verified')).map((e) => e.points)).toEqual([8]);
      expect((await entries(user.id, 'earn_address')).map((e) => e.points)).toEqual([8]);
      expect((await entries(user.id, 'earn_tax_profile')).map((e) => [e.points, e.status])).toEqual([
        [40, 'available'],
      ]);
      // P10: every credited reward is one `points.issued`.
      expect(
        await ctx.prisma.domainEvent.count({ where: { type: 'points.issued', aggregateId: user.publicId } }),
      ).toBe(4);

      const list = await tasksOf(token);
      const byCode = Object.fromEntries(list.tasks.map((t) => [t.code, t]));
      expect(byCode['signup']).toMatchObject({ status: 'done', points: 20 });
      expect(byCode['phone_verified']).toMatchObject({ status: 'done', points: 8 });
      expect(byCode['address']).toMatchObject({ status: 'done', points: 8 });
      expect(byCode['tax_profile']).toMatchObject({ status: 'done', points: 40 });
      expect(byCode['packaging_profile']).toMatchObject({ status: 'todo', points: 40, recommended: true });
      expect(list.tasks.filter((t) => t.recommended)).toHaveLength(1);
      expect(list).toMatchObject({
        earnedPoints: 76,
        capPoints: 600,
        capRemainingPoints: 524,
        pointValue: '2.50',
      });
      // Done tasks come last; the web owns copy and routes, so no title or href is sent.
      expect(list.tasks.slice(-4).every((t) => t.status === 'done')).toBe(true);
      expect(Object.keys(list.tasks[0]!).sort()).toEqual(
        ['code', 'doneAt', 'heldReason', 'nextDueAt', 'points', 'recommended', 'status'].sort(),
      );

      // The partial unique index refuses a second one-off reward even past the service.
      const [first] = await entries(user.id, 'earn_address');
      await expect(
        ctx.prisma.pointsEntry.create({
          data: {
            userId: user.id,
            entryType: 'earn_address',
            points: 8,
            pointValue: first!.pointValue,
            bahtValue: first!.bahtValue,
            status: 'available',
          },
        }),
      ).rejects.toThrow();
    });

    it('rewards LINE, Google and Apple links once per provider; a pre-P1 LINE reward counts', async () => {
      const { phone } = await customerToken(ctx, 22);
      const user = await userOf(phone);
      const earn = (provider: 'line' | 'google' | 'apple') =>
        ctx.prisma.withTx((tx) => activity.earn(tx, user, 'earn_identity_link', provider));
      expect((await earn('google')).outcome).toBe('credited');
      expect((await earn('google')).outcome).toBe('skipped');
      expect((await earn('apple')).outcome).toBe('credited');
      await ctx.prisma.withTx((tx) =>
        loyalty.reward(tx, user.id, 'earn_line_link', '20.00', {}, systemActor('e2e')),
      );
      expect(await earn('line')).toEqual({ outcome: 'skipped', reason: 'already_earned' });
      const links = await entries(user.id, 'earn_identity_link');
      expect(links.map((e) => (e.meta as { provider: string }).provider).sort()).toEqual(['apple', 'google']);
    });

    it('saves the packaging profile, earns its reward once and never 404s (D-475)', async () => {
      const { phone, token } = await customerToken(ctx, 23);
      const user = await userOf(phone);
      const empty = await as(ctx, token).get('/v1/store/loyalty/packaging-profile').expect(200);
      expect(empty.body).toEqual({
        monthlyBoxVolume: null,
        productCategories: null,
        shipToRegions: null,
        peakMonths: null,
        purposeAccepted: null,
        completedAt: null,
        updatedAt: null,
      });
      const body = {
        monthlyBoxVolume: '500_2000',
        productCategories: ['food', 'cosmetics'],
        shipToRegions: ['bangkok_metro', 'north'],
        peakMonths: [12, 11],
        purposeAccepted: true,
      };
      await as(ctx, token)
        .put('/v1/store/loyalty/packaging-profile', { ...body, purposeAccepted: false })
        .expect(422);
      await as(ctx, token)
        .put('/v1/store/loyalty/packaging-profile', { ...body, productCategories: ['toys'] })
        .expect(422);
      const saved = await as(ctx, token).put('/v1/store/loyalty/packaging-profile', body).expect(200);
      expect(saved.body).toMatchObject({ ...body, peakMonths: [11, 12], completedAt: expect.any(String) });
      const again = await as(ctx, token)
        .put('/v1/store/loyalty/packaging-profile', { ...body, monthlyBoxVolume: 'gt_10000' })
        .expect(200);
      expect(again.body).toMatchObject({ monthlyBoxVolume: 'gt_10000', completedAt: saved.body.completedAt });
      expect(
        await ctx.prisma.domainEvent.count({
          where: { type: 'customer.packaging_profile_completed', aggregateId: user.publicId },
        }),
      ).toBe(1);
      await deliver('customer.packaging_profile_completed', user.publicId, onActivity);
      await deliver('customer.packaging_profile_completed', user.publicId, onActivity);
      expect((await entries(user.id, 'earn_packaging_profile')).map((e) => e.points)).toEqual([40]);
      // Customer audience only.
      const cs = await staffToken(ctx, 'cs');
      await as(ctx, cs).get('/v1/store/loyalty/packaging-profile').expect(403);
      await as(ctx, cs).get('/v1/store/loyalty/tasks').expect(403);
    });

    it('emits customer.profile_completed once the profile is saved by the customer with a verified phone', async () => {
      const { phone, token } = await customerToken(ctx, 24);
      const user = await userOf(phone);
      const got = await as(ctx, token).get('/v1/store/customer-profile').expect(200);
      await as(ctx, token)
        .patch('/v1/store/customer-profile', { customerType: 'juristic', displayName: 'ร้านทดสอบแต้ม' })
        .set('If-Match', got.headers['etag'] as string)
        .expect(200);
      const completed = () =>
        ctx.prisma.domainEvent.count({
          where: { type: 'customer.profile_completed', aggregateId: user.publicId },
        });
      expect(await completed()).toBe(1);
      await ctx.prisma.withTx((tx) =>
        ctx.app.get(CustomersService).completeProfileIfReady(tx, user.id, systemActor('e2e')),
      );
      expect(await completed()).toBe(1);
      await deliver('customer.profile_completed', user.publicId, onActivity);
      expect((await entries(user.id, 'earn_profile_completed')).map((e) => e.points)).toEqual([20]);
    });

    it('credits the 600th activity point and refuses the 601st with an audit note (D-476)', async () => {
      const { phone, token } = await customerToken(ctx, 25);
      const user = await userOf(phone);
      // 592 bonus points this year: a first-order bonus, which the cap counts like an activity reward (D-476, D-493).
      await ctx.prisma.withTx(async (tx) => {
        const bonus = await tx.pointsEntry.create({
          data: {
            userId: user.id,
            entryType: 'earn_bonus',
            meta: { reason: 'first_order' },
            points: 592,
            pointValue: '2.500000',
            bahtValue: '1480.00',
            status: 'available',
            expiresAt: new Date(Date.now() + 300 * DAY),
          },
        });
        await tx.pointsLot.create({
          data: {
            earnEntryId: bonus.id,
            userId: user.id,
            points: 592,
            remaining: 592,
            expiresAt: bonus.expiresAt!,
          },
        });
      });
      await addAddress(ctx, token, postcode);
      await deliver('customer.address_created', user.publicId, onActivity);
      expect((await entries(user.id, 'earn_address')).map((e) => e.points)).toEqual([8]);
      await taxProfile(token, fakeTaxId(ctx, 25));
      await deliver('customer.tax_profile_created', user.publicId, onActivity);
      expect(await entries(user.id, 'earn_tax_profile')).toEqual([]);
      const refused = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'loyalty.activity_reward_refused', resourcePublicId: user.publicId },
      });
      expect(refused).toMatchObject({ category: 'finance', outcome: 'denied' });
      expect(refused.data).toMatchObject({ entryType: 'earn_tax_profile', points: 40, usedPoints: 600 });
      const list = await tasksOf(token);
      expect(list).toMatchObject({ capRemainingPoints: 0, remainingPoints: 0 });
    });

    it('holds a reward whose tax ID is another account’s for Marketing: approve credits, reject reverses (D-477)', async () => {
      const shared = fakeTaxId(ctx, 26);
      const first = await customerToken(ctx, 26);
      const firstUser = await userOf(first.phone);
      await taxProfile(first.token, shared);
      await deliver('customer.tax_profile_created', firstUser.publicId, onActivity);
      expect((await entries(firstUser.id, 'earn_tax_profile'))[0]?.status).toBe('available');

      const marketing = await staffToken(ctx, 'marketing');
      const holdFor = async (n: number) => {
        const c = await customerToken(ctx, n);
        const u = await userOf(c.phone);
        await taxProfile(c.token, shared);
        await deliver('customer.tax_profile_created', u.publicId, onActivity);
        const [held] = await entries(u.id, 'earn_tax_profile');
        expect(held).toMatchObject({ status: 'pending', points: 40, availableAt: null });
        expect(held!.meta).toMatchObject({ reason: 'held_duplicate_identity', matches: ['tax_id'] });
        const request = await ctx.prisma.approvalRequest.findFirstOrThrow({
          where: { subjectType: 'points_entry', subjectId: held!.id },
          include: { policy: true },
        });
        expect(request.policy.key).toBe(REWARD_REVIEW_POLICY);
        // The customer sees "held" only — no other account, no reason beyond the enum.
        const list = await tasksOf(c.token);
        expect(list.tasks.find((t) => t.code === 'tax_profile')).toMatchObject({
          status: 'held',
          heldReason: 'duplicate_identity',
          recommended: false,
        });
        expect(JSON.stringify(list)).not.toContain(firstUser.publicId);
        // No credit date: the hourly credit job (`available_at <= now`) never picks it up.
        return { c, u, held: held!, request };
      };

      const approved = await holdFor(27);
      await as(ctx, marketing)
        .post(`/v1/admin/approvals/${approved.request.publicId}/actions/approve`, {})
        .expect(200);
      await deliver('approval.approved', approved.request.publicId, (e, tx) =>
        activity.onReviewOutcome(e, tx),
      );
      const credited = await ctx.prisma.pointsEntry.findUniqueOrThrow({
        where: { id: approved.held.id },
        include: { lot: true },
      });
      expect(credited).toMatchObject({ status: 'available', lot: expect.objectContaining({ points: 40 }) });
      expect(
        await ctx.prisma.domainEvent.count({
          where: { type: 'points.issued', aggregateId: approved.u.publicId },
        }),
      ).toBeGreaterThanOrEqual(1);
      expect((await tasksOf(approved.c.token)).tasks.find((t) => t.code === 'tax_profile')?.status).toBe(
        'done',
      );

      const rejected = await holdFor(28);
      await as(ctx, marketing)
        .post(`/v1/admin/approvals/${rejected.request.publicId}/actions/reject`, { comment: 'บัญชีซ้ำ' })
        .expect(200);
      await deliver('approval.rejected', rejected.request.publicId, (e, tx) =>
        activity.onReviewOutcome(e, tx),
      );
      expect(
        (await ctx.prisma.pointsEntry.findUniqueOrThrow({ where: { id: rejected.held.id } })).status,
      ).toBe('reversed');
      expect(await ctx.prisma.pointsLot.count({ where: { earnEntryId: rejected.held.id } })).toBe(0);
      expect((await tasksOf(rejected.c.token)).tasks.find((t) => t.code === 'tax_profile')).toBeUndefined();
    });
  });
});
