import { systemActor } from '@common/context/actor';
import { addCalendarDays, bangkokDate, startOfBangkokDay } from '@common/time/bangkok';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type LoyaltyCampaignKind, type LoyaltyCampaignStatus, type Prisma } from '@generated/prisma/client';
import { CompaniesService } from '@modules/companies/companies.service';
import { skuKeyOfOrder } from '@modules/reorders/sku-key';
import { Injectable, Logger } from '@nestjs/common';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { RealtimePublisher } from '@platform/realtime/realtime.publisher';
import { SettingsService } from '@platform/settings/settings.service';

import { type ActivityOutcome, ActivityRewardsService } from './activity-rewards.service';
import { canReceiveMarketing } from './marketing-reach';
import { winbackEligible } from './reorder-prediction';

const DAY_MS = 86_400_000;
const BATCH = 2000;
const THAI_DATE = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' });
const EN_DATE = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Asia/Bangkok' });

export const CAMPAIGN_INCLUDE = {
  user: { select: { publicId: true, displayName: true } },
  createdBy: { select: { publicId: true, displayName: true } },
  reorderReminder: {
    select: {
      companyId: true,
      productType: { select: { code: true, nameTh: true, nameEn: true } },
      lastOrder: { select: { publicId: true, orderCode: true } },
      convertedOrder: { select: { orderCode: true } },
    },
  },
} as const satisfies Prisma.LoyaltyCampaignInclude;
export type CampaignRow = Prisma.LoyaltyCampaignGetPayload<{ include: typeof CAMPAIGN_INCLUDE }>;

/** The end of the Bangkok day `days` after `at` (a win-back lot "ใช้ได้ถึง 4 ธ.ค." lasts the whole day). */
export function endOfBangkokDayAfter(at: Date, days: number): Date {
  return new Date(startOfBangkokDay(addCalendarDays(bangkokDate(at), days + 1)).getTime() - 1000);
}

/**
 * Loyalty lifecycle (PLAN §2.3, D-492, D-493): the first-order bonus (pending with the first completed order's points),
 * the win-back lot for customers who stopped ordering, and the points campaigns the reorder reminder opens — their end,
 * their conversion and the customer's and Marketing's lists.
 */
@Injectable()
export class LoyaltyLifecycleService {
  private readonly logger = new Logger(LoyaltyLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rewards: ActivityRewardsService,
    private readonly events: DomainEvents,
    private readonly realtime: RealtimePublisher,
    private readonly companies: CompaniesService,
  ) {}

  // --- first order (D-493) -------------------------------------------------------------------------------------------

  /**
   * The account's first completed standard order earns `firstOrderBaht` (THB 300 = 120 points) once, pending until the
   * order's points are credited (same date: claim window end), under the D-476 cap.
   */
  @OnDomainEvent('order.fact_recorded', { consumer: 'loyalty.first_order' })
  async onFact(event: DomainEventEnvelope, tx: Tx): Promise<ActivityOutcome | null> {
    if (event.payload['fact'] !== 'completed') return null;
    const order = await tx.order.findUnique({ where: { publicId: String(event.payload['orderId']) } });
    if (!order || order.status !== 'completed' || order.kind !== 'standard') return null;
    const earlier = await tx.order.count({
      where: {
        customerUserId: order.customerUserId,
        kind: 'standard',
        status: 'completed',
        id: { not: order.id },
        completedAt: { lte: order.completedAt ?? new Date() },
      },
    });
    if (earlier > 0) return null;
    const now = new Date();
    const [bonuses, window] = await Promise.all([
      this.settings.at('loyalty.lifecycle_bonuses', { at: now, tx }),
      this.settings.at('claims.window_days', { at: now, tx }),
    ]);
    const completedAt = order.completedAt ?? now;
    const availableAt =
      order.claimWindowEndsAt ?? new Date(completedAt.getTime() + Number(window.value) * DAY_MS);
    return this.rewards.earnFor(
      tx,
      order.customerUserId,
      'earn_bonus',
      {
        baht: bonuses.value.firstOrderBaht,
        meta: { reason: 'first_order', orderId: order.publicId },
        links: { orderId: order.id, orderGroupId: order.orderGroupId },
        pendingUntil: availableAt,
      },
      now,
    );
  }

  // --- win-back (D-493) ----------------------------------------------------------------------------------------------

  /**
   * Worker `loyalty.winback` (10:30): customers whose last placed (not cancelled) order is more than `inactiveDays` old,
   * with no win-back in the last `minDaysBetween` days and marketing consent on e-mail or LINE, get a `bonusBaht` lot
   * expiring at the end of the day `expiryDays` later (`earn_bonus` reason `winback`, cycle = that last order) and
   * `loyalty.winback_bonus`. Under the D-476 cap (refused whole, audited). Returns how many lots were granted.
   */
  async winback(now = new Date()): Promise<number> {
    const setting = (await this.settings.at('loyalty.lifecycle_bonuses', { at: now })).value.winback;
    if (!setting.enabled) return 0;
    const threshold = new Date(now.getTime() - setting.inactiveDays * DAY_MS);
    const since = new Date(now.getTime() - setting.minDaysBetween * DAY_MS);
    // Most recently lapsed first: customers who just crossed `inactiveDays` are offered the lot first.
    const rows = await this.prisma.$queryRaw<{ user_id: bigint; last_at: Date; last_id: string }[]>`
      WITH last AS (
        SELECT DISTINCT ON (o.customer_user_id)
               o.customer_user_id AS user_id, o.created_at AS last_at, o.public_id::text AS last_id
          FROM orders o JOIN users u ON u.id = o.customer_user_id
         WHERE o.status <> 'cancelled' AND u.kind = 'customer' AND u.status = 'active' AND u.anonymised_at IS NULL
         ORDER BY o.customer_user_id, o.created_at DESC)
      SELECT l.user_id, l.last_at, l.last_id FROM last l
       WHERE l.last_at < ${threshold}
         AND NOT EXISTS (SELECT 1 FROM points_ledger p
                          WHERE p.user_id = l.user_id AND p.entry_type = 'earn_bonus'
                            AND p.meta ->> 'reason' = 'winback'
                            AND (p.meta ->> 'cycle' = l.last_id OR p.created_at > ${since}))
       ORDER BY l.last_at DESC
       LIMIT ${BATCH}`;
    let granted = 0;
    for (const r of rows) {
      try {
        const done = await this.prisma.withTx((tx) => this.grantWinback(tx, r, setting, now));
        if (done) granted += 1;
      } catch (error) {
        this.logger.warn(`win-back not granted to user ${r.user_id}: ${(error as Error).message}`);
      }
    }
    return granted;
  }

  private async grantWinback(
    tx: Tx,
    r: { user_id: bigint; last_at: Date; last_id: string },
    setting: { bonusBaht: string; inactiveDays: number; expiryDays: number; minDaysBetween: number },
    now: Date,
  ): Promise<boolean> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${r.user_id} FOR UPDATE`;
    const last = await tx.pointsEntry.findFirst({
      where: { userId: r.user_id, entryType: 'earn_bonus', meta: { path: ['reason'], equals: 'winback' } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const eligible = winbackEligible({
      lastOrderAt: r.last_at,
      lastWinbackAt: last?.createdAt ?? null,
      canReceiveMarketing: await canReceiveMarketing(tx, r.user_id),
      inactiveDays: setting.inactiveDays,
      minDaysBetween: setting.minDaysBetween,
      now,
    });
    if (!eligible) return false;
    const expiresAt = endOfBangkokDayAfter(now, setting.expiryDays);
    const outcome = await this.rewards.earnFor(
      tx,
      r.user_id,
      'earn_bonus',
      { baht: setting.bonusBaht, meta: { reason: 'winback', cycle: r.last_id }, expiresAt },
      now,
    );
    if (outcome.outcome !== 'credited') return false;
    const user = await tx.user.findUniqueOrThrow({ where: { id: r.user_id }, select: { publicId: true } });
    await this.events.record(
      tx,
      {
        type: 'loyalty.winback_bonus',
        aggregateType: 'user',
        aggregateId: user.publicId,
        payload: {
          customerId: user.publicId,
          entryId: outcome.entry.publicId,
          points: outcome.entry.points,
          expiresAt: expiresAt.toISOString(),
          expiresOn: THAI_DATE.format(expiresAt),
          expiresOnEn: EN_DATE.format(expiresAt),
        },
      },
      systemActor('loyalty.winback'),
    );
    return true;
  }

  // --- campaigns (D-492) ---------------------------------------------------------------------------------------------

  /**
   * Hourly `loyalty.campaigns_end`: a sent reminder becomes `converted` once a qualifying reorder (a D-153 reorder of the
   * SKU placed inside the campaign window) exists; campaigns past `ends_at` end (`loyalty.campaign_ended`).
   */
  async endCampaigns(now = new Date()): Promise<number> {
    const live = await this.prisma.loyaltyCampaign.findMany({
      where: { kind: 'reorder_bonus', reorderReminder: { status: 'sent' }, status: { not: 'cancelled' } },
      include: { reorderReminder: true },
      take: BATCH,
    });
    for (const c of live) {
      const orders = await this.prisma.order.findMany({
        where: {
          customerUserId: c.userId ?? -1n,
          reorderOfOrderId: { not: null },
          status: { not: 'cancelled' },
          createdAt: { gte: c.startsAt, lt: c.endsAt },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true, reorderOfOrderId: true },
      });
      for (const o of orders) {
        if ((await skuKeyOfOrder(this.prisma, o.reorderOfOrderId!)) !== c.skuKey) continue;
        await this.prisma.reorderReminder.updateMany({
          where: { id: c.reorderReminderId!, status: 'sent' },
          data: { status: 'converted', convertedOrderId: o.id },
        });
        break;
      }
    }
    const due = await this.prisma.loyaltyCampaign.findMany({
      where: { status: 'active', endsAt: { lte: now } },
      include: { user: { select: { publicId: true } } },
      take: BATCH,
    });
    for (const c of due)
      await this.prisma.withTx(async (tx) => {
        const { count } = await tx.loyaltyCampaign.updateMany({
          where: { id: c.id, status: 'active' },
          data: { status: 'ended' },
        });
        if (count === 0) return;
        await this.events.record(
          tx,
          {
            type: 'loyalty.campaign_ended',
            aggregateType: 'loyalty_campaign',
            aggregateId: c.publicId,
            payload: { campaignId: c.publicId, customerId: c.user?.publicId ?? null, kind: c.kind },
          },
          systemActor('loyalty.campaigns_end'),
        );
      });
    return due.length;
  }

  /** Realtime `loyalty.campaign_started` (type + id only; the web refetches campaigns and reorder suggestions). */
  @OnDomainEvent('loyalty.campaign_started', { consumer: 'loyalty.campaign_realtime' })
  async onCampaignStarted(event: DomainEventEnvelope): Promise<void> {
    const customerId = event.payload['customerId'];
    if (typeof customerId !== 'string') return;
    await this.realtime.publish(`user:${customerId}`, {
      type: 'loyalty.campaign_started',
      id: event.aggregateId,
    });
  }

  /** `store.loyalty.campaigns`: my active campaigns and those of companies where I may order. */
  async mine(userId: bigint, now = new Date()): Promise<CampaignRow[]> {
    const companies = await this.companies.mine(userId);
    const ordering: bigint[] = [];
    for (const c of companies)
      if (await this.companies.hasCompanyPermission(userId, c.id, 'company_orders.place'))
        ordering.push(c.id);
    return this.prisma.loyaltyCampaign.findMany({
      where: {
        status: 'active',
        startsAt: { lte: now },
        endsAt: { gt: now },
        OR: [{ userId }, ...(ordering.length ? [{ reorderReminder: { companyId: { in: ordering } } }] : [])],
      },
      include: CAMPAIGN_INCLUDE,
      orderBy: { endsAt: 'asc' },
    });
  }

  /** `admin.loyaltyCampaigns.list` (read-only in P2). */
  list(q: {
    page: number;
    perPage: number;
    status?: LoyaltyCampaignStatus;
    kind?: LoyaltyCampaignKind;
    customerUserId?: bigint;
  }) {
    const where: Prisma.LoyaltyCampaignWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.kind && { kind: q.kind }),
      ...(q.customerUserId !== undefined && { userId: q.customerUserId }),
    };
    return Promise.all([
      this.prisma.loyaltyCampaign.findMany({
        where,
        include: CAMPAIGN_INCLUDE,
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.loyaltyCampaign.count({ where }),
    ]);
  }
}
