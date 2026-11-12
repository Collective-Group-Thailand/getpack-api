import { MoneyDecimal } from '@common/money/money';
import { ActivityRewardsService } from '@modules/loyalty/activity-rewards.service';
import { LoyaltyLifecycleService } from '@modules/loyalty/lifecycle.service';
import { LoyaltyService } from '@modules/loyalty/loyalty.service';
import { SHOWCASE_REVIEW_POLICY, ShowcaseConsentService } from '@modules/loyalty/showcase-consent.service';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  seedShipping,
  setSetting,
  staffToken,
} from '../support/commerce-e2e';
import {
  cartWith,
  checkout,
  complete,
  DAY,
  deliver,
  payAll,
  scrubbedImage,
  userOf,
} from '../support/loyalty-e2e';

/**
 * P2 engagement and lifecycle earn (API-CHANGES-P2.md "Earn rules", PLAN §8 P2): review THB 25 + photo THB 25, first
 * sample once, data refresh once per 12 months, showcase approve → reward / reject → none, first-order bonus, the
 * QR / transfer ×1.2 and the D-476 cap refusing a P2 reward whole.
 */
describe('loyalty P2 earn (e2e)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let loyalty: LoyaltyService;
  let rewards: ActivityRewardsService;
  let lifecycle: LoyaltyLifecycleService;

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    loyalty = ctx.app.get(LoyaltyService);
    rewards = ctx.app.get(ActivityRewardsService);
    lifecycle = ctx.app.get(LoyaltyLifecycleService);
  });

  afterAll(async () => {
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  const entries = (userId: bigint, entryType: string) =>
    ctx.prisma.pointsEntry.findMany({ where: { userId, entryType: entryType as never } });

  /** A customer with one completed order (delivered, so it can be reviewed). */
  async function customerWithOrder(n: number, method = 'bank_transfer_slip') {
    const { token, phone } = await customerToken(ctx, n);
    const user = await userOf(ctx, phone);
    await cartWith(ctx, fixture, token, postcode);
    const { groupId, orderId } = await checkout(ctx, token);
    await payAll(ctx, groupId, method);
    await complete(ctx, orderId);
    return { token, user, groupId, orderId };
  }

  it('rewards a review with THB 25 and its first photo with THB 25, once per review (D-490)', async () => {
    const { token, user, orderId } = await customerWithOrder(201);
    const photo = await scrubbedImage(ctx, user.id);
    const raw = await scrubbedImage(ctx, user.id, false);
    // A photo whose metadata was not stripped is refused.
    await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review`, { rating: 5, photoFileIds: [raw] })
      .expect(422)
      .expect((r) =>
        expect(r.body.errors[0]).toMatchObject({ path: 'photoFileIds[0]', code: 'file_not_ready' }),
      );
    const review = await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review`, { rating: 5, comment: 'ดีมาก', photoFileIds: [photo] })
      .expect(201);
    expect(review.body).toMatchObject({ rewardPoints: 20, photoRewardPoints: 10 });
    expect(review.body.photos).toHaveLength(1);
    // More photos later: no second photo reward; a fifth photo is refused.
    const more = await Promise.all([1, 2, 3].map(() => scrubbedImage(ctx, user.id)));
    const added = await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review/photos`, { photoFileIds: more })
      .expect(201);
    expect(added.body).toMatchObject({ rewardPoints: 20, photoRewardPoints: 10 });
    expect(added.body.photos).toHaveLength(4);
    await as(ctx, token)
      .post(`/v1/store/orders/${orderId}/review/photos`, {
        photoFileIds: [await scrubbedImage(ctx, user.id)],
      })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('reviews.photo_limit'));
    expect(await entries(user.id, 'earn_review_photo')).toHaveLength(1);
    // The public list serves the scrubbed photos of the published review.
    const listed = await as(ctx, token).get('/v1/store/reviews').expect(200);
    const mine = (listed.body.data as { id: string; photos: unknown[] }[]).find(
      (r) => r.id === review.body.id,
    );
    expect(mine?.photos).toHaveLength(4);
  });

  it('rewards the first paid sample once per account (D-490)', async () => {
    const { phone } = await customerToken(ctx, 202);
    const user = await userOf(ctx, phone);
    const first = await rewards.earnFor(ctx.prisma, user.id, 'earn_first_sample');
    expect(first.outcome).toBe('credited');
    const again = await rewards.earnFor(ctx.prisma, user.id, 'earn_first_sample');
    expect(again).toEqual({ outcome: 'skipped', reason: 'already_earned' });
    expect(await entries(user.id, 'earn_first_sample')).toEqual([
      expect.objectContaining({ points: 20, status: 'available' }),
    ]);
  });

  it('pays the data refresh once per 12 months; an early confirmation is stamped without points (D-490)', async () => {
    const { token, phone } = await customerToken(ctx, 203);
    const user = await userOf(ctx, phone);
    const before = await as(ctx, token).get('/v1/store/loyalty/data-refresh').expect(200);
    expect(before.body).toMatchObject({ due: true, lastConfirmedAt: null, rewardPoints: 12 });
    const confirmed = await as(ctx, token)
      .post('/v1/store/loyalty/data-refresh/actions/confirm', { confirmed: true })
      .expect(200);
    expect(confirmed.body).toMatchObject({ due: false, rewardPoints: 0 });
    expect(confirmed.body.nextDueAt).not.toBeNull();
    await as(ctx, token)
      .post('/v1/store/loyalty/data-refresh/actions/confirm', { confirmed: true })
      .expect(200);
    expect(await entries(user.id, 'earn_data_refresh')).toHaveLength(1);
    await as(ctx, token)
      .post('/v1/store/loyalty/data-refresh/actions/confirm', { confirmed: false })
      .expect(422);
    const tasks = await as(ctx, token).get('/v1/store/loyalty/tasks').expect(200);
    expect(
      (tasks.body.tasks as { code: string; status: string; nextDueAt: string | null }[]).find(
        (t) => t.code === 'data_refresh',
      ),
    ).toMatchObject({
      status: 'done',
      nextDueAt: expect.any(String),
    });
  });

  it('rewards an approved showcase consent once; a rejected one earns nothing; withdrawing keeps the reward (D-490)', async () => {
    const marketing = await staffToken(ctx, 'marketing');
    const approve = async (token: string) => {
      const granted = await as(ctx, token)
        .put('/v1/store/loyalty/showcase-consent', {
          granted: true,
          scope: ['brand_name', 'packaging_photos'],
          consentTextVersion: '2026-11-v1',
        })
        .expect(200);
      expect(granted.body).toMatchObject({ status: 'requested', rewardPoints: 40 });
      // A second grant while the first is open.
      await as(ctx, token)
        .put('/v1/store/loyalty/showcase-consent', {
          granted: true,
          scope: ['logo'],
          consentTextVersion: '2026-11-v1',
        })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('showcase.consent_pending'));
      const request = await ctx.prisma.approvalRequest.findFirstOrThrow({
        where: { policy: { key: SHOWCASE_REVIEW_POLICY } },
        orderBy: { createdAt: 'desc' },
      });
      return request.publicId;
    };
    const a = await customerToken(ctx, 204);
    const userA = await userOf(ctx, a.phone);
    await as(ctx, a.token)
      .put('/v1/store/loyalty/showcase-consent', {
        granted: true,
        scope: ['logo'],
        consentTextVersion: '2025-01-v0',
      })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('showcase.text_outdated'));
    const requestA = await approve(a.token);
    await as(ctx, marketing)
      .post(`/v1/admin/approvals/${requestA}/actions/approve`, { comment: 'ok (fake)' })
      .expect(200);
    await deliver(ctx, 'approval.approved', requestA, (e, tx) =>
      ctx.app.get(ShowcaseConsentService).onDecision(e, tx),
    );
    expect(await entries(userA.id, 'earn_showcase_consent')).toHaveLength(1);
    expect((await as(ctx, a.token).get('/v1/store/loyalty/showcase-consent').expect(200)).body).toMatchObject(
      {
        status: 'approved',
        rewardPoints: 40,
      },
    );
    await as(ctx, a.token).put('/v1/store/loyalty/showcase-consent', { granted: false }).expect(200);
    expect(await entries(userA.id, 'earn_showcase_consent')).toEqual([
      expect.objectContaining({ status: 'available' }),
    ]);
    const listed = await as(ctx, marketing).get('/v1/admin/showcase-consents?status=withdrawn').expect(200);
    expect((listed.body.data as { doNotUse: boolean }[]).some((r) => r.doNotUse)).toBe(true);

    const b = await customerToken(ctx, 205);
    const userB = await userOf(ctx, b.phone);
    const requestB = await approve(b.token);
    await as(ctx, marketing)
      .post(`/v1/admin/approvals/${requestB}/actions/reject`, { comment: 'no (fake)' })
      .expect(200);
    await deliver(ctx, 'approval.rejected', requestB, (e, tx) =>
      ctx.app.get(ShowcaseConsentService).onDecision(e, tx),
    );
    expect(await entries(userB.id, 'earn_showcase_consent')).toEqual([]);
    expect((await as(ctx, b.token).get('/v1/store/loyalty/showcase-consent').expect(200)).body.status).toBe(
      'rejected',
    );
  });

  it('gives the first completed order +120 points pending with its points, once (D-493)', async () => {
    const { user, orderId, token } = await customerWithOrder(206);
    await deliver(ctx, 'order.fact_recorded', orderId, (e, tx) => lifecycle.onFact(e, tx));
    await deliver(ctx, 'order.fact_recorded', orderId, (e, tx) => lifecycle.onFact(e, tx));
    const bonus = await entries(user.id, 'earn_bonus');
    expect(bonus).toEqual([expect.objectContaining({ points: 120, status: 'pending' })]);
    expect((bonus[0]!.meta as { reason: string }).reason).toBe('first_order');
    // Credited with the order's points after the claim window.
    await deliver(ctx, 'order.fact_recorded', orderId, (e, tx) => loyalty.onFact(e, tx));
    await loyalty.creditDue(new Date(Date.now() + 8 * DAY));
    expect((await entries(user.id, 'earn_bonus'))[0]!.status).toBe('available');
    const ledger = await as(ctx, token).get('/v1/store/loyalty/ledger').expect(200);
    expect(ledger.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryType: 'earn_bonus', bonusReason: 'first_order' }),
      ]),
    );
    // A second completed order earns no second bonus.
    await cartWith(ctx, fixture, token, postcode);
    const second = await checkout(ctx, token);
    await payAll(ctx, second.groupId);
    await complete(ctx, second.orderId);
    await deliver(ctx, 'order.fact_recorded', second.orderId, (e, tx) => lifecycle.onFact(e, tx));
    expect(await entries(user.id, 'earn_bonus')).toHaveLength(1);
  });

  it('multiplies order points by 1.2 when every payment was QR or bank transfer, and shows the breakdown (D-490, D-495)', async () => {
    const card = await customerWithOrder(207, 'card_2c2p');
    const qr = await customerWithOrder(208, 'scb_qr');
    for (const c of [card, qr])
      await deliver(ctx, 'order.fact_recorded', c.orderId, (e, tx) => loyalty.onFact(e, tx));
    const earnOf = async (orderPublicId: string) => {
      const order = await ctx.prisma.order.findUniqueOrThrow({ where: { publicId: orderPublicId } });
      return ctx.prisma.pointsEntry.findFirstOrThrow({
        where: { orderId: order.id, entryType: 'earn_order' },
      });
    };
    const base = await loyalty.earnBase(
      ctx.prisma,
      (await ctx.prisma.order.findUniqueOrThrow({ where: { publicId: qr.orderId } })).id,
    );
    const units = new MoneyDecimal(base.toString()).div(500).floor();
    expect((await earnOf(card.orderId)).points).toBe(units.toNumber());
    const qrEarn = await earnOf(qr.orderId);
    expect(qrEarn.points).toBe(units.mul('1.2').floor().toNumber());
    expect((qrEarn.meta as { multipliers: Record<string, unknown> }).multipliers).toMatchObject({
      paymentMethod: '1.20',
      combined: '1.20',
      capped: false,
    });
    // The checkout preview offers the bonus and never computes it with no method declared.
    await cartWith(ctx, fixture, qr.token, postcode);
    const preview = await as(ctx, qr.token).post('/v1/store/checkout/actions/preview', {}).expect(200);
    expect(preview.body.points).toMatchObject({
      paymentBonus: { multiplier: '1.20' },
      multipliers: expect.objectContaining({ paymentMethod: '1.00' }),
    });
    expect(preview.body.points.toEarnWithPaymentBonus).toBeGreaterThanOrEqual(preview.body.points.toEarn);
  });

  it('refuses a P2 reward whole over the 12-month cap, with an audit note (D-476)', async () => {
    const { phone } = await customerToken(ctx, 209);
    const user = await userOf(ctx, phone);
    await setSetting(ctx, 'loyalty.activity_cap', { bahtPer12m: '40.00' });
    try {
      // 16 points of room: the 20-point first-sample reward does not fit and is refused whole.
      const out = await rewards.earnFor(ctx.prisma, user.id, 'earn_first_sample');
      expect(out).toMatchObject({ outcome: 'refused_cap', points: 20, remainingPoints: 16 });
      expect(await entries(user.id, 'earn_first_sample')).toEqual([]);
      expect(
        await ctx.prisma.auditLog.count({
          where: { action: 'loyalty.activity_reward_refused', resourcePublicId: user.publicId },
        }),
      ).toBe(1);
    } finally {
      await setSetting(ctx, 'loyalty.activity_cap', { bahtPer12m: '1500.00' });
    }
  });
});
