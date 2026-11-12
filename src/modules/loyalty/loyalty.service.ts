import { type Actor, systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { formatMoney, MoneyDecimal, type MoneyValue } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type PointsEntry, type PointsEntryType, type Prisma } from '@generated/prisma/client';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { AuditService } from '@platform/audit/audit.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { SettingsService } from '@platform/settings/settings.service';

import { CompanyClaimsService, type CompanyStamp } from './company-claims';
import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { orderFactors } from './order-multipliers';
import {
  combineMultipliers,
  earlyPayMultiplier,
  earnOrderPoints,
  type OrderMultipliers,
  pointsAfterRefund,
  pointsForBaht,
  tierFor,
} from './points-math';
import { cappedFactors } from './programme-budget';
import { ProgrammeBudgetService } from './programme-budget.service';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const DAY_MS = 86_400_000;
const OPEN_INSTALMENTS = ['pending', 'due', 'overdue', 'partially_paid'] as const;

export function addMonths(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

interface Links {
  orderId?: bigint | null;
  orderGroupId?: bigint | null;
  reviewId?: bigint | null;
  referralAttributionId?: bigint | null;
  reversesEntryId?: bigint | null;
  reason?: string | null;
  createdById?: bigint | null;
  /** D-475 `points_ledger.meta` (identity-link provider; P2 survey instance, bonus reason and cycle). */
  meta?: Record<string, unknown> | null;
  /** P2: the lot's own expiry (the 30-day win-back lot, D-493) instead of `loyalty.points_expiry`. */
  expiresAt?: Date | null;
  /** D-508: the verified company a one-off reward is claimed for (`companyClaim`). */
  company?: CompanyStamp | null;
}

const companyColumns = (links: Links) =>
  links.company ? { companyId: links.company.companyId, companyTaxId: links.company.companyTaxId } : {};

/** What the 12-month tier spend counts (`recalculateTiers`), in the customer's words. */
const SPEND_BASIS = {
  th: 'นับยอดเมื่อคำสั่งซื้อเสร็จสิ้นหลังได้รับของ · ยอดก่อน VAT ไม่รวมค่าส่ง · ย้อนหลัง 12 เดือน · อัปเดตวันละครั้ง',
  en: 'Counts orders once completed after delivery · before VAT, without shipping · last 12 months · updated daily',
};

/**
 * Loyalty points (D-130…D-133, P10–P12). Earnings are written **pending** when an order completes and
 * credited — as a lot that expires 12 months later — once its claim window has passed and the group is
 * paid; activity and referral rewards are credited at once. Refunds take back the refunded share,
 * redemptions consume lots FIFO by expiry under row locks and come back when the order is cancelled,
 * lots expire with a reminder 30 days before. Every movement is a ledger row, an activity and an event
 * (`points.issued`, `points.redeemed`, `points.expired` feed the ledger postings P10–P12 in B5).
 */
@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly audit: AuditService,
    @Optional() private readonly rollout?: LoyaltyRolloutService,
    @Optional() private readonly budget?: ProgrammeBudgetService,
    @Optional() private readonly claims?: CompanyClaimsService,
  ) {}

  // --- reads --------------------------------------------------------------------------------------------

  /** Available points (unexpired lots), pending earnings and lots expiring within the reminder window. */
  async summary(userId: bigint, now = new Date()) {
    const [membership, lots, pending, value, expiry, tiers, uncounted, campaigns] = await Promise.all([
      this.prisma.loyaltyMembership.findUnique({ where: { userId } }),
      this.prisma.pointsLot.findMany({
        where: { userId, remaining: { gt: 0 }, expiresAt: { gt: now } },
        orderBy: { expiresAt: 'asc' },
      }),
      this.prisma.pointsEntry.aggregate({ where: { userId, status: 'pending' }, _sum: { points: true } }),
      this.settings.at('loyalty.point_value', { at: now }),
      this.settings.at('loyalty.points_expiry', { at: now }),
      this.settings.at('loyalty.tiers', { at: now }),
      // Paid, not completed, not cancelled: counts once it completes (the tier basis of `recalculateTiers`).
      this.prisma.$queryRaw<{ spend: string | null }[]>`
        SELECT sum(l.net_amount - l.discount_amount)::text AS spend
          FROM orders o JOIN order_lines l ON l.order_id = o.id
         WHERE o.customer_user_id = ${userId} AND o.paid_for_production_at IS NOT NULL
           AND o.completed_at IS NULL AND o.cancelled_at IS NULL AND l.line_type <> 'shipping'`,
      this.prisma.loyaltyCampaign.count({
        where: { userId, status: 'active', startsAt: { lte: now }, endsAt: { gt: now } },
      }),
    ]);
    // D-493: open win-back lots (their own expiry, shown apart from the 12-month lots).
    const bonusLots = await this.prisma.pointsLot.findMany({
      where: {
        userId,
        remaining: { gt: 0 },
        expiresAt: { gt: now },
        earnEntry: { entryType: 'earn_bonus', meta: { path: ['reason'], equals: 'winback' } },
      },
      orderBy: { expiresAt: 'asc' },
      select: { remaining: true, expiresAt: true },
    });
    const available = lots.reduce((a, l) => a + l.remaining, 0);
    // Tier progress (D-134): the next tier above my 12-month spend, from the tier settings, never computed by the web.
    const spend = D(membership?.spend12m.toString() ?? '0');
    const next = [...tiers.value]
      .sort((a, b) => D(a.minSpend12m).cmp(D(b.minSpend12m)))
      .find((t) => D(t.minSpend12m).gt(spend));
    const progressPct = next
      ? MoneyDecimal.min(spend.div(next.minSpend12m).mul(100), D(100))
          .toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN)
          .toFixed(2)
      : '100.00';
    const soon = new Date(now.getTime() + expiry.value.reminderDaysBefore * DAY_MS);
    return {
      tier: membership?.tier ?? 'member',
      multiplier: membership?.multiplier.toString() ?? '1',
      spend12m: membership?.spend12m.toFixed(2) ?? '0.00',
      nextTier: next?.tier ?? null,
      nextTierMinSpend12m: next ? D(next.minSpend12m).toFixed(2) : null,
      nextTierProgressPct: progressPct,
      spendBasisTh: SPEND_BASIS.th,
      spendBasisEn: SPEND_BASIS.en,
      spendNotYetCounted: formatMoney(D(uncounted[0]?.spend ?? '0')),
      availablePoints: available,
      pendingPoints: pending._sum.points ?? 0,
      pointValue: D(value.value).toFixed(2),
      availableValue: formatMoney(D(available).mul(value.value)),
      expiringSoon: lots
        .filter((l) => l.expiresAt <= soon)
        .map((l) => ({ points: l.remaining, expiresAt: l.expiresAt })),
      bonusLots: bonusLots.map((l) => ({ points: l.remaining, reason: 'winback', expiresAt: l.expiresAt })),
      activeCampaigns: campaigns,
    };
  }

  ledger(userId: bigint, page: number, perPage: number, entryType?: PointsEntryType) {
    const where = { userId, ...(entryType && { entryType }) };
    return Promise.all([
      this.prisma.pointsEntry.findMany({
        where,
        include: {
          order: { select: { publicId: true, orderCode: true } },
          orderGroup: { select: { publicId: true, groupCode: true } },
          rewardRedemption: { select: { publicId: true, item: { select: { code: true, name: true } } } },
          rewardReversal: { select: { publicId: true, item: { select: { code: true, name: true } } } },
          // D-508: the verified company a one-off reward was claimed for (staff view only).
          company: { select: { publicId: true, legalName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.pointsEntry.count({ where }),
    ]);
  }

  async availableBalance(db: Tx, userId: bigint, now = new Date()): Promise<number> {
    const r = await db.pointsLot.aggregate({
      where: { userId, remaining: { gt: 0 }, expiresAt: { gt: now } },
      _sum: { remaining: true },
    });
    return r._sum.remaining ?? 0;
  }

  // --- earning on completion (D-130, D-132) -------------------------------------------------------------

  @OnDomainEvent('order.fact_recorded', { consumer: 'loyalty.earn' })
  async onFact(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    const { orderId, fact } = event.payload as { orderId: string; fact: string };
    if (fact !== 'completed') return;
    const order = await tx.order.findUnique({ where: { publicId: orderId } });
    if (order) await this.earnForOrder(tx, order.id);
  }

  /** The order's net before VAT, excluding shipping and after discounts (D-130 "paid" basis). */
  async earnBase(db: Tx, orderId: bigint): Promise<MoneyValue> {
    const lines = await db.orderLine.findMany({ where: { orderId, lineType: { not: 'shipping' } } });
    return lines.reduce((a, l) => a.add(D(l.netAmount).sub(l.discountAmount.toString())), D(0));
  }

  async earnForOrder(tx: Tx, orderId: bigint, now = new Date()): Promise<PointsEntry | null> {
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    if (order.status !== 'completed') return null;
    if (await tx.pointsEntry.findFirst({ where: { orderId, entryType: 'earn_order' } })) return null;
    const [rate, value, window, membership] = await Promise.all([
      this.settings.at('loyalty.earn_rate', { at: now, tx }),
      this.settings.at('loyalty.point_value', { at: now, tx }),
      this.settings.at('claims.window_days', { at: now, tx }),
      tx.loyaltyMembership.findUnique({ where: { userId: order.customerUserId } }),
    ]);
    const base = await this.earnBase(tx, orderId);
    // D-510: outside the rollout cohort only the tier multiplier counts (and no bonus); D-507: while the order's month
    // used its programme budget up, the campaign-type factors count 1 (`budgetCapped`).
    const inCohort = this.rollout
      ? await this.rollout.inCohort(tx, order.customerUserId, order.companyId)
      : true;
    const budgetCapped = inCohort && !!this.budget && (await this.budget.exhausted(order.createdAt, tx));
    // D-495: tier × payment method × reorder campaign × best promotion multiplier, capped at `maxCombined`.
    const resolved = await orderFactors(
      tx,
      this.settings,
      order,
      membership?.multiplier.toString() ?? '1',
      now,
    );
    const earned = earnOrderPoints(
      base,
      rate.value.bahtPerPoint,
      cappedFactors(resolved.factors, { budgetExhausted: budgetCapped, inCohort }),
      resolved.maxCombined,
    );
    const { points } = earned;
    const multipliers = { ...earned.multipliers, budgetCapped };
    const completedAt = order.completedAt ?? now;
    const availableAt =
      order.claimWindowEndsAt ?? new Date(completedAt.getTime() + Number(window.value) * DAY_MS);
    const actor = systemActor('loyalty.earn');
    // Promotion `bonus_points` perks (D-494: advertised, now honoured): order-linked, not capped, credited with it.
    if (inCohort) await this.promotionBonuses(tx, order, resolved.perks, value, availableAt, actor, now);
    if (points <= 0) return null;
    const entry = await tx.pointsEntry.create({
      data: {
        userId: order.customerUserId,
        entryType: 'earn_order',
        points,
        pointValue: D(value.value).toFixed(6),
        pointValueSettingVersionId: value.versionId,
        bahtValue: formatMoney(D(points).mul(value.value)),
        status: 'pending',
        availableAt,
        orderId,
        orderGroupId: order.orderGroupId,
        meta: {
          multipliers,
          multipliersSettingVersionId: String(resolved.settingVersionId),
          // D-499: the earning units (⌊base ÷ baht per point⌋), so early pay can be priced when the entry is credited.
          units: base.div(rate.value.bahtPerPoint).floor().toNumber(),
          ...(resolved.campaign &&
            D(multipliers.reorderCampaign).gt(1) && { campaignId: resolved.campaign.publicId }),
          ...(resolved.adminCampaign &&
            D(multipliers.campaign).gt(1) && { adminCampaignId: resolved.adminCampaign.publicId }),
        },
      },
    });
    await this.record(
      tx,
      order.customerUserId,
      entry,
      'points.earned',
      {
        points,
        base: formatMoney(base),
        availableAt: availableAt.toISOString(),
        multipliers,
      },
      actor,
    );
    return entry;
  }

  /** One pending `earn_bonus` (reason `promotion`) per order × promotion with a `bonus_points` perk. */
  private async promotionBonuses(
    tx: Tx,
    order: { id: bigint; customerUserId: bigint; orderGroupId: bigint },
    perks: readonly { promotionId: string; type: string; value: unknown }[],
    value: { value: unknown; versionId: bigint },
    availableAt: Date,
    actor: Actor,
    now: Date,
  ): Promise<void> {
    for (const perk of perks) {
      if (perk.type !== 'bonus_points' || typeof perk.value !== 'number' || perk.value <= 0) continue;
      const exists = await tx.pointsEntry.findFirst({
        where: {
          orderId: order.id,
          entryType: 'earn_bonus',
          meta: { path: ['promotionId'], equals: perk.promotionId },
        },
        select: { id: true },
      });
      if (exists) continue;
      await this.rewardPending(
        tx,
        order.customerUserId,
        'earn_bonus',
        formatMoney(D(perk.value).mul(String(value.value))),
        {
          orderId: order.id,
          orderGroupId: order.orderGroupId,
          meta: { reason: 'promotion', promotionId: perk.promotionId },
        },
        availableAt,
        actor,
        now,
      );
    }
  }

  /**
   * Scheduled: pending earnings past their claim window are credited (a lot expiring 12 months later) once
   * the group has nothing left to pay; refunds recorded meanwhile reduce what is credited.
   */
  async creditDue(now = new Date(), limit = 500): Promise<number> {
    const due = await this.prisma.pointsEntry.findMany({
      where: { status: 'pending', availableAt: { lte: now } },
      orderBy: { availableAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    let credited = 0;
    for (const { id } of due) {
      try {
        const done = await this.prisma.withTx((tx) => this.credit(tx, id, now));
        if (done) credited += 1;
      } catch (error) {
        this.logger.error(`points entry ${id} not credited: ${(error as Error).message}`);
      }
    }
    return credited;
  }

  private async credit(tx: Tx, entryId: bigint, now: Date): Promise<boolean> {
    const entry = await tx.pointsEntry.findUniqueOrThrow({ where: { id: entryId } });
    if (entry.status !== 'pending') return false;
    // A reward held for Marketing (D-477) is credited by the review, never by the schedule.
    if ((entry.meta as { reason?: string } | null)?.reason === 'held_duplicate_identity') return false;
    // D-493: a first-order bonus is not credited when its order was cancelled or refunded before the credit date.
    if (entry.entryType === 'earn_bonus' && entry.orderId !== null) {
      const order = await tx.order.findUniqueOrThrow({ where: { id: entry.orderId } });
      const refunded = await tx.refund.count({
        where: {
          status: 'succeeded',
          OR: [{ orderId: entry.orderId }, { orderId: null, payment: { orderGroupId: order.orderGroupId } }],
        },
      });
      if (order.status === 'cancelled' || refunded > 0) {
        await tx.pointsEntry.update({ where: { id: entry.id }, data: { status: 'reversed' } });
        await this.record(
          tx,
          entry.userId,
          entry,
          'points.earning_cancelled',
          {
            points: entry.points,
            entryType: entry.entryType,
            reason: order.status === 'cancelled' ? 'cancelled' : 'refunded',
          },
          systemActor('loyalty.credit'),
        );
        return true;
      }
    }
    if (entry.orderGroupId !== null) {
      const unpaid = await tx.instalment.count({
        where: { schedule: { orderGroupId: entry.orderGroupId }, status: { in: [...OPEN_INSTALMENTS] } },
      });
      if (unpaid > 0) return false;
    }
    const reversed = await tx.pointsEntry.aggregate({
      where: { reversesEntryId: entry.id, entryType: 'reversal_claim_refund' },
      _sum: { points: true },
    });
    const creditable = entry.points + (reversed._sum.points ?? 0);
    const actor = systemActor('loyalty.credit');
    if (creditable <= 0) {
      await tx.pointsEntry.update({ where: { id: entry.id }, data: { status: 'reversed' } });
      await this.record(tx, entry.userId, entry, 'points.earning_cancelled', { points: entry.points }, actor);
      return true;
    }
    const expiry = await this.settings.at('loyalty.points_expiry', { at: now, tx });
    const expiresAt = addMonths(now, expiry.value.monthsPerEarning);
    await tx.pointsEntry.update({ where: { id: entry.id }, data: { status: 'available', expiresAt } });
    await tx.pointsLot.create({
      data: {
        earnEntryId: entry.id,
        userId: entry.userId,
        points: creditable,
        remaining: creditable,
        expiresAt,
      },
    });
    await this.issued(tx, entry, creditable, actor);
    if (entry.entryType === 'earn_order') await this.earlyPayBonus(tx, entry, creditable, expiresAt, now);
    return true;
  }

  /**
   * D-499 early pay: when the order's credit-term group was settled in full by one receipt at least `minDaysBeforeDue`
   * days early, the earning gets ×`earlyPay` under the same ×3.00 cap. The ledger is append-only, so the extra points
   * are a credited `earn_bonus` (reason `early_pay`, order-linked, not under the D-476 cap) beside the `earn_order`.
   */
  private async earlyPayBonus(tx: Tx, entry: PointsEntry, credited: number, expiresAt: Date, now: Date) {
    if (entry.orderGroupId === null || entry.orderId === null) return;
    const meta = (entry.meta ?? {}) as { units?: number; multipliers?: OrderMultipliers };
    if (typeof meta.units !== 'number' || !meta.multipliers) return;
    // D-510: no early-pay bonus for an account outside the rollout cohort.
    if (this.rollout && !(await this.rollout.inCohort(tx, entry.userId))) return;
    const setting = await this.settings.at('loyalty.order_multipliers', { at: now, tx });
    const instalments = await tx.instalment.findMany({
      where: { schedule: { orderGroupId: entry.orderGroupId } },
      select: {
        dueTrigger: true,
        dueAt: true,
        status: true,
        payments: { select: { payment: { select: { paidAt: true, status: true } } } },
      },
    });
    const factor = earlyPayMultiplier(
      instalments.map((i) => ({
        ...i,
        payments: i.payments.map((a) => a.payment).filter((p) => p.status === 'succeeded'),
      })),
      setting.value.earlyPay,
    );
    if (D(factor).lte(1)) return;
    if (
      await tx.pointsEntry.findFirst({
        where: {
          orderId: entry.orderId,
          entryType: 'earn_bonus',
          meta: { path: ['reason'], equals: 'early_pay' },
        },
        select: { id: true },
      })
    )
      return;
    const before = combineMultipliers(meta.multipliers, setting.value.maxCombined);
    const after = combineMultipliers({ ...meta.multipliers, earlyPay: factor }, setting.value.maxCombined);
    // Refunds already reduced the earning: the bonus is scaled by what was credited of it.
    const share = entry.points > 0 ? D(credited).div(entry.points) : D(0);
    const extra = D(meta.units)
      .mul(after.exact)
      .floor()
      .sub(D(meta.units).mul(before.exact).floor())
      .mul(share)
      .floor();
    const points = extra.toNumber();
    if (points <= 0) return;
    const bonus = await tx.pointsEntry.create({
      data: {
        userId: entry.userId,
        entryType: 'earn_bonus',
        points,
        pointValue: entry.pointValue,
        pointValueSettingVersionId: entry.pointValueSettingVersionId,
        bahtValue: formatMoney(D(points).mul(entry.pointValue.toString())),
        status: 'available',
        availableAt: now,
        expiresAt,
        orderId: entry.orderId,
        orderGroupId: entry.orderGroupId,
        meta: {
          reason: 'early_pay',
          earnEntryId: entry.publicId,
          multipliers: after.multipliers,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.pointsLot.create({
      data: { earnEntryId: bonus.id, userId: entry.userId, points, remaining: points, expiresAt },
    });
    await this.issued(tx, bonus, points, systemActor('loyalty.early_pay'));
  }

  // --- activity and referral rewards (D-135, D-136) ----------------------------------------------------

  /** A reward in baht credited at once at the point value in force (rounded down, D-131). */
  async reward(
    tx: Tx,
    userId: bigint,
    type: PointsEntryType,
    baht: string,
    links: Links,
    actor: Actor,
    now = new Date(),
  ) {
    const value = await this.settings.at('loyalty.point_value', { at: now, tx });
    const points = pointsForBaht(baht, String(value.value));
    if (points <= 0) return null;
    const expiry = await this.settings.at('loyalty.points_expiry', { at: now, tx });
    const expiresAt = links.expiresAt ?? addMonths(now, expiry.value.monthsPerEarning);
    const entry = await tx.pointsEntry.create({
      data: {
        userId,
        entryType: type,
        points,
        pointValue: D(value.value).toFixed(6),
        pointValueSettingVersionId: value.versionId,
        bahtValue: formatMoney(D(points).mul(value.value)),
        status: 'available',
        // D-488: credited at once, so it counts in the liability from now (the report reads coalesce(available_at, …)).
        availableAt: now,
        expiresAt,
        orderId: links.orderId ?? null,
        orderGroupId: links.orderGroupId ?? null,
        reviewId: links.reviewId ?? null,
        referralAttributionId: links.referralAttributionId ?? null,
        reason: links.reason ?? null,
        createdById: links.createdById ?? null,
        ...companyColumns(links),
        ...(links.meta &&
          Object.keys(links.meta).length > 0 && { meta: links.meta as Prisma.InputJsonValue }),
      },
    });
    await tx.pointsLot.create({
      data: { earnEntryId: entry.id, userId, points, remaining: points, expiresAt },
    });
    await this.issued(tx, entry, points, actor);
    return entry;
  }

  /**
   * A reward written **pending** and credited by the hourly job at `availableAt` (P2 first-order bonus, D-493: credited
   * with the first order's points; reversed instead when that order is cancelled or refunded before then). Nothing
   * posts until it is credited (P10 runs on `points.issued`).
   */
  async rewardPending(
    tx: Tx,
    userId: bigint,
    type: PointsEntryType,
    baht: string,
    links: Links,
    availableAt: Date,
    actor: Actor,
    now = new Date(),
  ): Promise<PointsEntry | null> {
    const value = await this.settings.at('loyalty.point_value', { at: now, tx });
    const points = pointsForBaht(baht, String(value.value));
    if (points <= 0) return null;
    const entry = await tx.pointsEntry.create({
      data: {
        userId,
        entryType: type,
        points,
        pointValue: D(value.value).toFixed(6),
        pointValueSettingVersionId: value.versionId,
        bahtValue: formatMoney(D(points).mul(value.value)),
        status: 'pending',
        availableAt,
        orderId: links.orderId ?? null,
        orderGroupId: links.orderGroupId ?? null,
        ...companyColumns(links),
        ...(links.meta &&
          Object.keys(links.meta).length > 0 && { meta: links.meta as Prisma.InputJsonValue }),
      },
    });
    await this.record(
      tx,
      userId,
      entry,
      'points.earned',
      { points, entryType: type, availableAt: availableAt.toISOString(), ...(links.meta ?? {}) },
      actor,
    );
    return entry;
  }

  /** Sign-up reward for customers who registered themselves (not accounts CS created). */
  @OnDomainEvent('customer.registered', { consumer: 'loyalty.signup' })
  async onRegistered(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    if (event.payload['via'] === 'cs') return;
    const user = await tx.user.findUnique({ where: { publicId: event.aggregateId } });
    if (!user || user.kind !== 'customer') return;
    if (await tx.pointsEntry.findFirst({ where: { userId: user.id, entryType: 'earn_signup' } })) return;
    // D-508: once per verified company as well (a new account rarely has one yet).
    const claim = this.claims
      ? await this.claims.check(tx, user, 'earn_signup')
      : { skip: false as const, stamp: null };
    if (claim.skip) return;
    const rewards = await this.settings.at('loyalty.activity_rewards', { tx });
    await this.reward(
      tx,
      user.id,
      'earn_signup',
      rewards.value.signupBaht,
      { company: claim.stamp },
      systemActor('loyalty.signup'),
    );
  }

  // LINE / Google / Apple linking (D-135 → D-475) and the other onboarding rewards: `ActivityRewardsService`.

  /** The referrer's reward once a referral qualifies (D-136); the referral becomes `rewarded`. */
  @OnDomainEvent('referral.qualified', { consumer: 'loyalty.referral' })
  async onReferralQualified(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    const referral = await tx.referralAttribution.findUnique({ where: { publicId: event.aggregateId } });
    if (!referral || referral.status !== 'qualified') return;
    const baht = String(event.payload['rewardBaht']);
    await this.reward(
      tx,
      referral.referrerUserId,
      'earn_referral',
      baht,
      { referralAttributionId: referral.id },
      systemActor('loyalty.referral'),
    );
    await tx.referralAttribution.update({
      where: { id: referral.id },
      data: { status: 'rewarded', rewardedAt: new Date() },
    });
  }

  // --- reversals for refunds and claims (D-132) ------------------------------------------------------

  @OnDomainEvent('refund.succeeded', { consumer: 'loyalty.refund' })
  async onRefund(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    const refund = await tx.refund.findUnique({
      where: { publicId: event.aggregateId },
      include: { payment: true },
    });
    if (!refund) return;
    const orderIds = refund.orderId
      ? [refund.orderId]
      : refund.payment.orderGroupId
        ? (
            await tx.order.findMany({
              where: { orderGroupId: refund.payment.orderGroupId },
              select: { id: true },
            })
          ).map((o) => o.id)
        : [];
    for (const orderId of orderIds) await this.reverseForOrder(tx, orderId, systemActor('loyalty.refund'));
  }

  /**
   * Brings an order's earning down to what its refunded base still allows. Refunds tied to the order count
   * fully; group-level refunds count by the order's share of the group's gross. Claims (B4.5) call this too.
   */
  async reverseForOrder(
    tx: Tx,
    orderId: bigint,
    actor: Actor,
    extraRefundedBase: MoneyValue = D(0),
  ): Promise<number> {
    const earn = await tx.pointsEntry.findFirst({
      where: { orderId, entryType: 'earn_order', status: { in: ['pending', 'available'] } },
    });
    if (!earn) return 0;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const siblings = await tx.order.findMany({
      where: { orderGroupId: order.orderGroupId, status: { not: 'cancelled' } },
    });
    const groupGross = siblings.reduce((a, o) => a.add(o.grossAmount.toString()), D(0));
    const refunds = await tx.refund.findMany({
      where: {
        status: 'succeeded',
        OR: [{ orderId }, { orderId: null, payment: { orderGroupId: order.orderGroupId } }],
      },
    });
    const refundedGross = refunds.reduce(
      (a, r) =>
        a.add(
          r.orderId === orderId
            ? D(r.amount)
            : groupGross.gt(0)
              ? D(r.amount).mul(order.grossAmount.toString()).div(groupGross)
              : D(0),
        ),
      D(0),
    );
    const base = await this.earnBase(tx, orderId);
    const gross = D(order.grossAmount);
    const refundedBase = (gross.gt(0) ? refundedGross.mul(base).div(gross) : D(0)).add(extraRefundedBase);
    const target = pointsAfterRefund(earn.points, base, refundedBase);
    const already = await tx.pointsEntry.aggregate({
      where: { reversesEntryId: earn.id, entryType: 'reversal_claim_refund' },
      _sum: { points: true },
    });
    const toReverse = earn.points + (already._sum.points ?? 0) - target;
    if (toReverse <= 0) return 0;
    const entry = await tx.pointsEntry.create({
      data: {
        userId: earn.userId,
        entryType: 'reversal_claim_refund',
        points: -toReverse,
        pointValue: earn.pointValue,
        pointValueSettingVersionId: earn.pointValueSettingVersionId,
        bahtValue: formatMoney(D(toReverse).mul(earn.pointValue.toString())),
        status: 'available',
        orderId,
        orderGroupId: order.orderGroupId,
        reversesEntryId: earn.id,
      },
    });
    // A pending earning is simply credited smaller; a credited one gives the points back from its lots.
    const unrecovered =
      earn.status === 'available'
        ? toReverse - (await this.consume(tx, earn.userId, toReverse, entry.id, earn.id))
        : 0;
    await this.record(
      tx,
      earn.userId,
      entry,
      'points.reversed',
      {
        points: toReverse,
        orderId: order.publicId,
        earningStatus: earn.status,
        unrecoveredPoints: unrecovered,
      },
      actor,
    );
    return toReverse;
  }

  // --- redemption (D-133, P11) -------------------------------------------------------------------------

  /** Writes the group's redemption and takes the points from the lots (row-locked, FIFO by expiry). */
  async redeem(
    tx: Tx,
    userId: bigint,
    groupId: bigint,
    points: number,
    pointValue: string,
    versionId: bigint,
    actor: Actor,
  ) {
    const amount = formatMoney(D(points).mul(pointValue));
    const entry = await tx.pointsEntry.create({
      data: {
        userId,
        entryType: 'redeem',
        points: -points,
        pointValue: D(pointValue).toFixed(6),
        pointValueSettingVersionId: versionId,
        bahtValue: amount,
        status: 'available',
        orderGroupId: groupId,
      },
    });
    const taken = await this.consume(tx, userId, points, entry.id);
    if (taken < points)
      throw new DomainException('loyalty.insufficient_points', {
        params: { requested: points, available: taken },
      });
    await this.record(
      tx,
      userId,
      entry,
      'points.redeemed',
      {
        points,
        amount,
        groupId: (await tx.orderGroup.findUniqueOrThrow({ where: { id: groupId } })).publicId,
      },
      actor,
    );
    return entry;
  }

  /** A cancelled order gives back its share of the group's redeemed points (the last one gives the rest). */
  @OnDomainEvent('order.cancelled', { consumer: 'loyalty.redemption_return' })
  async onOrderCancelled(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    const order = await tx.order.findUnique({ where: { publicId: event.aggregateId } });
    if (!order) return;
    const redeem = await tx.pointsEntry.findFirst({
      where: { orderGroupId: order.orderGroupId, entryType: 'redeem' },
    });
    if (!redeem) return;
    const discounts = await tx.orderDiscount.aggregate({
      where: { orderId: order.id, source: 'points_redemption' },
      _sum: { amount: true },
    });
    const amount = D(discounts._sum.amount ?? 0);
    if (amount.lte(0)) return;
    const returned = await tx.pointsEntry.aggregate({
      where: { reversesEntryId: redeem.id, entryType: 'redeem_reversal' },
      _sum: { points: true },
    });
    const outstanding = -redeem.points - (returned._sum.points ?? 0);
    const live = await tx.order.count({
      where: { orderGroupId: order.orderGroupId, status: { not: 'cancelled' } },
    });
    const points = Math.min(
      outstanding,
      live === 0 ? outstanding : amount.div(redeem.pointValue.toString()).floor().toNumber(),
    );
    if (points <= 0) return;
    const entry = await tx.pointsEntry.create({
      data: {
        userId: redeem.userId,
        entryType: 'redeem_reversal',
        points,
        pointValue: redeem.pointValue,
        pointValueSettingVersionId: redeem.pointValueSettingVersionId,
        bahtValue: formatMoney(D(points).mul(redeem.pointValue.toString())),
        status: 'available',
        orderId: order.id,
        orderGroupId: order.orderGroupId,
        reversesEntryId: redeem.id,
      },
    });
    await this.restore(tx, redeem.id, entry.id, points);
    await this.record(
      tx,
      redeem.userId,
      entry,
      'points.redemption_reversed',
      { points, orderId: order.publicId },
      systemActor('loyalty.redemption_return'),
    );
  }

  // --- expiry and reminders (D-132, P12) ------------------------------------------------------------

  /** Scheduled: lots past their expiry lose what is left (one `expire` entry per customer and run). */
  async expireDue(now = new Date()): Promise<number> {
    const users = await this.prisma.pointsLot.findMany({
      where: { remaining: { gt: 0 }, expiresAt: { lte: now } },
      distinct: ['userId'],
      select: { userId: true },
    });
    let expired = 0;
    for (const { userId } of users) {
      try {
        await this.prisma.withTx(async (tx) => {
          const lots = await tx.$queryRaw<{ id: bigint; remaining: number; earn_entry_id: bigint }[]>`
            SELECT id, remaining, earn_entry_id FROM points_lots
             WHERE user_id = ${userId} AND remaining > 0 AND expires_at <= ${now}
             ORDER BY expires_at, id FOR UPDATE`;
          if (lots.length === 0) return;
          const earns = await tx.pointsEntry.findMany({
            where: { id: { in: lots.map((l) => l.earn_entry_id) } },
          });
          const valueOf = new Map(earns.map((e) => [e.id, D(e.pointValue)]));
          const points = lots.reduce((a, l) => a + l.remaining, 0);
          const baht = lots.reduce((a, l) => a.add(valueOf.get(l.earn_entry_id)!.mul(l.remaining)), D(0));
          const version = earns[0]!.pointValueSettingVersionId;
          const entry = await tx.pointsEntry.create({
            data: {
              userId,
              entryType: 'expire',
              points: -points,
              pointValue: baht.div(points).toDecimalPlaces(6).toFixed(6),
              pointValueSettingVersionId: version,
              bahtValue: formatMoney(baht),
              status: 'available',
            },
          });
          for (const l of lots) {
            await tx.pointsLot.update({ where: { id: l.id }, data: { remaining: 0 } });
            await tx.pointsLotConsumption.create({
              data: { lotId: l.id, consumingEntryId: entry.id, points: l.remaining },
            });
          }
          await tx.pointsEntry.updateMany({
            where: { id: { in: earns.map((e) => e.id) }, status: 'available' },
            data: { status: 'expired' },
          });
          await this.record(
            tx,
            userId,
            entry,
            'points.expired',
            { points, bahtValue: formatMoney(baht) },
            systemActor('loyalty.expire'),
          );
          expired += 1;
        });
      } catch (error) {
        this.logger.error(`points expiry failed for user ${userId}: ${(error as Error).message}`);
      }
    }
    return expired;
  }

  /** Scheduled: one reminder per lot, 30 days (setting) before it expires. */
  async remindExpiring(now = new Date()): Promise<number> {
    const expiry = await this.settings.at('loyalty.points_expiry', { at: now });
    const until = new Date(now.getTime() + expiry.value.reminderDaysBefore * DAY_MS);
    const lots = await this.prisma.pointsLot.findMany({
      where: {
        remaining: { gt: 0 },
        remindedAt: null,
        expiresAt: { gt: now, lte: until },
        // D-493: a win-back lot is announced with its own expiry date (`loyalty.winback_bonus`); no second reminder.
        NOT: { earnEntry: { entryType: 'earn_bonus', meta: { path: ['reason'], equals: 'winback' } } },
      },
      orderBy: { expiresAt: 'asc' },
    });
    const byUser = new Map<bigint, typeof lots>();
    for (const l of lots) byUser.set(l.userId, [...(byUser.get(l.userId) ?? []), l]);
    for (const [userId, own] of byUser) {
      await this.prisma.withTx(async (tx) => {
        const { count } = await tx.pointsLot.updateMany({
          where: { id: { in: own.map((l) => l.id) }, remindedAt: null },
          data: { remindedAt: now },
        });
        if (count === 0) return;
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
        const points = own.reduce((a, l) => a + l.remaining, 0);
        await this.events.record(
          tx,
          {
            type: 'points.expiring',
            aggregateType: 'user',
            aggregateId: user.publicId,
            payload: { userId: user.publicId, points, firstExpiresAt: own[0]!.expiresAt.toISOString() },
          },
          systemActor('loyalty.remind'),
        );
      });
    }
    return byUser.size;
  }

  // --- tiers (D-134) ------------------------------------------------------------------------------------

  /**
   * Nightly: every customer's tier from the spend of the last 12 months — completed orders, net before VAT,
   * excluding shipping, after discounts (the earning basis). Tier changes publish `loyalty.tier_changed`.
   */
  async recalculateTiers(
    now = new Date(),
    /** D-500: called in each customer's transaction with the tier and whether it changed in this run (perk grants). */
    onEvaluated?: (tx: Tx, userId: bigint, tier: string, changed: boolean) => Promise<unknown>,
  ): Promise<number> {
    const since = addMonths(now, -12);
    const tiers = await this.settings.at('loyalty.tiers', { at: now });
    const spends = await this.prisma.$queryRaw<{ user_id: bigint; spend: string }[]>`
      SELECT o.customer_user_id AS user_id, sum(l.net_amount - l.discount_amount)::text AS spend
        FROM orders o JOIN order_lines l ON l.order_id = o.id
       WHERE o.status = 'completed' AND o.completed_at > ${since} AND o.completed_at <= ${now}
         AND l.line_type <> 'shipping'
       GROUP BY o.customer_user_id`;
    const spendOf = new Map(spends.map((r) => [r.user_id, D(r.spend)]));
    const members = await this.prisma.loyaltyMembership.findMany({ select: { userId: true } });
    const users = new Set<bigint>([...spendOf.keys(), ...members.map((m) => m.userId)]);
    let changed = 0;
    for (const userId of users) {
      const spend = spendOf.get(userId) ?? D(0);
      const rule = tierFor(spend, tiers.value);
      await this.prisma.withTx(async (tx) => {
        const before = await tx.loyaltyMembership.findUnique({ where: { userId } });
        const data = {
          tier: rule.tier,
          spend12m: formatMoney(spend),
          multiplier: D(rule.multiplier).toFixed(2),
          tiersSettingVersionId: tiers.versionId,
          evaluatedAt: now,
        };
        await tx.loyaltyMembership.upsert({
          where: { userId },
          create: { userId, ...data },
          update: { ...data, rowVersion: { increment: 1 } },
        });
        const changedTier = (before?.tier ?? 'member') !== rule.tier;
        if (onEvaluated) await onEvaluated(tx, userId, rule.tier, changedTier);
        if (!changedTier) return;
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
        const payload = {
          from: before?.tier ?? 'member',
          to: rule.tier,
          spend12m: formatMoney(spend),
          multiplier: data.multiplier,
        };
        const event = await this.events.record(
          tx,
          {
            type: 'loyalty.tier_changed',
            aggregateType: 'user',
            aggregateId: user.publicId,
            payload: { userId: user.publicId, ...payload },
          },
          systemActor('loyalty.tiers'),
        );
        await this.activity.record(tx, {
          aggregateType: 'user',
          aggregatePublicId: user.publicId,
          action: 'loyalty.tier_changed',
          messageKey: 'activity.loyalty.tier_changed',
          messageParams: payload,
          visibility: ['internal', 'customer'],
          domainEventId: event.id,
          actor: systemActor('loyalty.tiers'),
        });
        changed += 1;
      });
    }
    return changed;
  }

  // --- staff adjustments -------------------------------------------------------------------------------

  /**
   * Adds (a lot expiring 12 months later) or removes (FIFO from the lots) points with a reason; audited
   * as a finance action. Removing more than the balance is refused.
   */
  async adjust(
    actor: UserActor,
    userId: bigint,
    points: number,
    reason: string,
    now = new Date(),
  ): Promise<PointsEntry> {
    return this.prisma.withTx(async (tx) => {
      const value = await this.settings.at('loyalty.point_value', { at: now, tx });
      const expiry = await this.settings.at('loyalty.points_expiry', { at: now, tx });
      const positive = points > 0;
      const expiresAt = positive ? addMonths(now, expiry.value.monthsPerEarning) : null;
      const entry = await tx.pointsEntry.create({
        data: {
          userId,
          entryType: 'adjust',
          points,
          pointValue: D(value.value).toFixed(6),
          pointValueSettingVersionId: value.versionId,
          bahtValue: formatMoney(D(Math.abs(points)).mul(value.value)),
          status: 'available',
          expiresAt,
          reason,
          createdById: actor.userId,
        },
      });
      if (positive) {
        await tx.pointsLot.create({
          data: { earnEntryId: entry.id, userId, points, remaining: points, expiresAt: expiresAt! },
        });
      } else {
        const taken = await this.consume(tx, userId, -points, entry.id);
        if (taken < -points)
          throw new DomainException('loyalty.insufficient_points', {
            params: { requested: -points, available: taken },
          });
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
      await this.audit.record(tx, {
        category: 'finance',
        action: 'loyalty.points_adjusted',
        actor,
        resourceType: 'user',
        resourcePublicId: user.publicId,
        data: { points, reason, entryId: entry.publicId },
      });
      await this.record(tx, userId, entry, 'points.adjusted', { points, reason }, actor);
      return entry;
    });
  }

  // --- lots -------------------------------------------------------------------------------------------

  /** Takes up to `points` from unexpired lots (one lot first when given, then FIFO by expiry); returns what it took. */
  async consume(
    tx: Tx,
    userId: bigint,
    points: number,
    entryId: bigint,
    preferEarnEntryId?: bigint,
  ): Promise<number> {
    const lots = await tx.$queryRaw<{ id: bigint; remaining: number }[]>`
      SELECT id, remaining FROM points_lots
       WHERE user_id = ${userId} AND remaining > 0 AND expires_at > now()
       ORDER BY (earn_entry_id = ${preferEarnEntryId ?? -1n}) DESC, expires_at, id
       FOR UPDATE`;
    let left = points;
    for (const l of lots) {
      if (left <= 0) break;
      const take = Math.min(left, l.remaining);
      await tx.pointsLot.update({ where: { id: l.id }, data: { remaining: { decrement: take } } });
      await tx.pointsLotConsumption.create({
        data: { lotId: l.id, consumingEntryId: entryId, points: take },
      });
      left -= take;
    }
    return points - left;
  }

  /** Gives redeemed points back to the lots they came from, most recently consumed first. */
  private async restore(
    tx: Tx,
    redeemEntryId: bigint,
    reversalEntryId: bigint,
    points: number,
  ): Promise<void> {
    const taken = await tx.pointsLotConsumption.findMany({
      where: { consumingEntryId: redeemEntryId },
      orderBy: { id: 'desc' },
    });
    const reversals = await tx.pointsEntry.findMany({
      where: { reversesEntryId: redeemEntryId, entryType: 'redeem_reversal' },
      select: { id: true },
    });
    const given = await tx.pointsLotConsumption.groupBy({
      by: ['lotId'],
      where: { consumingEntryId: { in: reversals.map((r) => r.id) } },
      _sum: { points: true },
    });
    const back = new Map(given.map((g) => [g.lotId, -(g._sum.points ?? 0)]));
    let left = points;
    for (const c of taken) {
      if (left <= 0) break;
      const room = c.points - (back.get(c.lotId) ?? 0);
      if (room <= 0) continue;
      const put = Math.min(room, left);
      await tx.pointsLot.update({ where: { id: c.lotId }, data: { remaining: { increment: put } } });
      await tx.pointsLotConsumption.create({
        data: { lotId: c.lotId, consumingEntryId: reversalEntryId, points: -put },
      });
      back.set(c.lotId, (back.get(c.lotId) ?? 0) + put);
      left -= put;
    }
  }

  // --- helpers ------------------------------------------------------------------------------------------

  /** `points.issued` (P10) for a credited entry; also used by the activity rewards when Marketing approves one. */
  async issued(tx: Tx, entry: PointsEntry, points: number, actor: Actor) {
    const rate = await this.settings.at('loyalty.expected_redemption_rate_pct', { tx });
    await this.record(
      tx,
      entry.userId,
      entry,
      'points.issued',
      {
        entryType: entry.entryType,
        points,
        pointValue: D(entry.pointValue).toFixed(2),
        bahtValue: formatMoney(D(points).mul(entry.pointValue.toString())),
        expectedRedemptionRatePct: String(rate.value),
        expiresAt: entry.expiresAt?.toISOString() ?? null,
      },
      actor,
    );
  }

  /** One ledger movement: its domain event (amounts for P10–P12) and the customer-visible activity row. */
  async record(
    tx: Tx,
    userId: bigint,
    entry: PointsEntry,
    type: string,
    data: Record<string, unknown>,
    actor: Actor,
  ) {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
    const event = await this.events.record(
      tx,
      {
        type,
        aggregateType: 'user',
        aggregateId: user.publicId,
        // Amounts the ledger posts (P10–P12, ADR-0007): the entry's baht value and the liability rate.
        payload: {
          userId: user.publicId,
          entryId: entry.publicId,
          bahtValue: D(entry.bahtValue).abs().toFixed(2),
          signedBahtValue: (entry.points < 0
            ? D(entry.bahtValue).abs().neg()
            : D(entry.bahtValue).abs()
          ).toFixed(2),
          expectedRedemptionRatePct: String(
            (await this.settings.at('loyalty.expected_redemption_rate_pct', { tx })).value,
          ),
          ...data,
        },
      },
      actor,
    );
    await this.activity.record(tx, {
      aggregateType: 'user',
      aggregatePublicId: user.publicId,
      action: type,
      messageKey: `activity.${type}`,
      messageParams: data,
      visibility: ['internal', 'customer'],
      domainEventId: event.id,
      actor,
    });
  }
}

export type LedgerRow = Prisma.PointsEntryGetPayload<{
  include: {
    order: { select: { publicId: true; orderCode: true } };
    orderGroup: { select: { publicId: true; groupCode: true } };
    rewardRedemption: { select: { publicId: true; item: { select: { code: true; name: true } } } };
    rewardReversal: { select: { publicId: true; item: { select: { code: true; name: true } } } };
  };
}> & { company?: { publicId: string; legalName: string } | null };
