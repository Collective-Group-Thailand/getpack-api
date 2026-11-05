import { DomainException } from '@common/errors/domain.exception';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { addCalendarDays, startOfBangkokDay } from '@common/time/bangkok';
import { PrismaService } from '@database/prisma.service';
import { REDIS } from '@database/redis.module';
import { Inject, Injectable } from '@nestjs/common';
import { EntitiesService } from '@platform/entities/entities.service';
import { SettingsService } from '@platform/settings/settings.service';
import { type Redis } from 'ioredis';

import { breakage, EARN_SOURCES, type EarnSource, monthsBetween, pct, sourceOf } from './loyalty-analytics';
import { countedBefore, countedBetween, pointsLiabilityAt } from './points-liability';

const CACHE_SECONDS = 300;
const DAY_MS = 86_400_000;
const D = (v: { toString(): string } | string | number | null | undefined) =>
  new MoneyDecimal((v ?? 0).toString());
const monthStart = (month: string) => startOfBangkokDay(`${month}-01`);
const nextMonth = (month: string) => addCalendarDays(`${month}-28`, 4).slice(0, 7);

/** The GL balance of the points liability (account 2330) at an instant, credit positive (a liability). */
export async function ledgerBalance2330(
  prisma: PrismaService,
  entityId: bigint,
  until: Date,
): Promise<string> {
  const [row] = await prisma.$queryRaw<{ amount: string | null }[]>`
    SELECT sum(l.credit - l.debit)::text AS amount
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.journal_entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status = 'posted' AND a.code = '2330' AND l.entity_id = ${entityId}
       AND l.entry_date < ${until}::date`;
  return formatMoney(D(row?.amount));
}

/**
 * `admin.loyaltyAnalytics.get` (PLAN §6, D-495): the points liability at the D-480 rate reconciled to account 2330, the
 * monthly movement with earnings by source (D-488: earnings count at `coalesce(available_at, created_at)`), breakage
 * actual vs assumed, earn vs redeem by source and tier, retention of redeemers and the conversion of the reorder
 * reminder, win-back, quote recovery and surveys. Rates of fewer than 10 customers are null. Cached 5 minutes.
 */
@Injectable()
export class LoyaltyAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly entities: EntitiesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async get(from: string, to: string, now = new Date()) {
    const months = monthsBetween(from, to, 24);
    if (!months)
      throw new DomainException('validation.failed', {
        errors: [
          { path: 'from', code: 'range', message: 'from and to are YYYY-MM, from ≤ to, at most 24 months' },
        ],
      });
    const key = `getpack:loyalty:analytics:${from}:${to}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as Awaited<ReturnType<LoyaltyAnalyticsService['compute']>>;
    const result = await this.compute(months, now);
    await this.redis.set(key, JSON.stringify(result), 'EX', CACHE_SECONDS).catch(() => undefined);
    return result;
  }

  /**
   * D-506 funding split per capacity deal for the months `from`..`to` (Finance read-only): orders of the deal placed in
   * the range, the deal discount, the factory share (accrued + netted; refunded and reversed ones are `reversed`) and
   * getpack's share. Capacity deals only. Cached 5 minutes.
   */
  async funding(from: string, to: string, page: number, perPage: number, now = new Date()) {
    const months = monthsBetween(from, to, 24);
    if (!months)
      throw new DomainException('validation.failed', {
        errors: [
          { path: 'from', code: 'range', message: 'from and to are YYYY-MM, from ≤ to, at most 24 months' },
        ],
      });
    const key = `getpack:loyalty:funding:${from}:${to}:${page}:${perPage}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as Awaited<ReturnType<LoyaltyAnalyticsService['computeFunding']>>;
    const result = await this.computeFunding(monthStart(from), monthStart(nextMonth(to)), page, perPage, now);
    await this.redis.set(key, JSON.stringify(result), 'EX', CACHE_SECONDS).catch(() => undefined);
    return result;
  }

  private async computeFunding(start: Date, end: Date, page: number, perPage: number, now: Date) {
    const rows = await this.prisma.$queryRaw<
      {
        promotion_id: string;
        name: string;
        product_type_name: string;
        week_start: Date;
        orders: bigint;
        discount_total: string | null;
        factory_share: string | null;
        reversed: string | null;
        factory_count: bigint;
        offers_accepted: bigint;
      }[]
    >`
      SELECT p.public_id::text AS promotion_id, p.name, t.name_th AS product_type_name, d.week_start,
             (SELECT count(DISTINCT od.order_id) FROM order_discounts od JOIN orders o ON o.id = od.order_id
               WHERE od.promotion_id = p.id AND o.cancelled_at IS NULL
                 AND o.created_at >= ${start} AND o.created_at < ${end})::bigint AS orders,
             (SELECT sum(od.amount - od.capped_amount) FROM order_discounts od JOIN orders o ON o.id = od.order_id
               WHERE od.promotion_id = p.id AND o.cancelled_at IS NULL
                 AND o.created_at >= ${start} AND o.created_at < ${end})::text AS discount_total,
             (SELECT sum(c.share_amount) FROM cofunding_contributions c JOIN orders o ON o.id = c.order_id
               WHERE c.promotion_id = p.id AND c.status IN ('accrued', 'netted')
                 AND o.created_at >= ${start} AND o.created_at < ${end})::text AS factory_share,
             (SELECT sum(c.share_amount) FROM cofunding_contributions c JOIN orders o ON o.id = c.order_id
               WHERE c.promotion_id = p.id AND c.status IN ('reversed', 'refunded')
                 AND o.created_at >= ${start} AND o.created_at < ${end})::text AS reversed,
             (SELECT count(DISTINCT f.factory_id) FROM cofunding_offers f
               WHERE f.promotion_id = p.id AND f.answered_at IS NOT NULL AND f.decline_reason IS NULL)::bigint AS factory_count,
             (SELECT count(*) FROM cofunding_offers f
               WHERE f.promotion_id = p.id AND f.answered_at IS NOT NULL AND f.decline_reason IS NULL)::bigint AS offers_accepted
        FROM promotions p
        JOIN capacity_deal_drafts d ON d.promotion_id = p.id
        JOIN product_types t ON t.id = d.product_type_id
       WHERE p.origin = 'capacity_deal'
         AND EXISTS (SELECT 1 FROM order_discounts od JOIN orders o ON o.id = od.order_id
                      WHERE od.promotion_id = p.id AND o.created_at >= ${start} AND o.created_at < ${end})
       ORDER BY d.week_start DESC, p.id DESC`;
    const data = rows.map((r) => {
      const discount = D(r.discount_total);
      const factory = D(r.factory_share);
      return {
        promotionId: r.promotion_id,
        name: r.name,
        productTypeName: r.product_type_name,
        weekStart: r.week_start.toISOString().slice(0, 10),
        orders: Number(r.orders),
        discountTotal: formatMoney(discount),
        factoryShare: formatMoney(factory),
        getpackShare: formatMoney(MoneyDecimal.max(discount.sub(factory), 0)),
        reversed: formatMoney(D(r.reversed)),
        factoryCount: Number(r.factory_count),
        offersAccepted: Number(r.offers_accepted),
      };
    });
    const sum = (k: 'discountTotal' | 'factoryShare' | 'getpackShare') =>
      formatMoney(data.reduce((a, r) => a.add(r[k]), D(0)));
    return {
      data: data.slice((page - 1) * perPage, page * perPage),
      meta: {
        page,
        perPage,
        total: data.length,
        totals: {
          discountTotal: sum('discountTotal'),
          factoryShare: sum('factoryShare'),
          getpackShare: sum('getpackShare'),
        },
      },
      asOf: now.toISOString(),
      currency: 'THB' as const,
    };
  }

  private async compute(months: string[], now: Date) {
    const from = months[0]!;
    const to = months.at(-1)!;
    const start = monthStart(from);
    const end = monthStart(nextMonth(to));
    const [analytics, liability, entityId] = await Promise.all([
      this.settings.at('loyalty.analytics', { at: now }),
      pointsLiabilityAt(this.prisma, this.settings, now),
      this.entities.defaultEntityId(),
    ]);
    const ledger = await ledgerBalance2330(this.prisma, entityId, now);

    // --- movement per month
    const movement = [];
    for (const month of months) {
      const s = monthStart(month);
      const e = monthStart(nextMonth(month));
      const [opening, closing, byType] = await Promise.all([
        this.sumBefore(s),
        this.sumBefore(e),
        this.prisma.$queryRaw<{ entry_type: string; points: bigint }[]>`
          SELECT entry_type::text AS entry_type, sum(points) AS points FROM points_ledger
           WHERE ${countedBetween(s, e)} GROUP BY 1`,
      ]);
      const of = (t: string) => Number(byType.find((r) => r.entry_type === t)?.points ?? 0);
      const earned = Object.fromEntries(EARN_SOURCES.map((k) => [k, 0])) as Record<EarnSource, number>;
      for (const r of byType) {
        const src = sourceOf(r.entry_type);
        if (src) earned[src] += Number(r.points);
      }
      movement.push({
        month,
        openingPoints: opening,
        earned,
        redeemed: -of('redeem'),
        returned: of('redeem_reversal'),
        reversed: -of('reversal_claim_refund'),
        expired: -of('expire'),
        adjusted: of('adjust'),
        closingPoints: closing,
      });
    }

    // --- breakage (trailing window ending `to`)
    const windowMonths = analytics.value.breakageMinMonths;
    const windowStart = monthStart(
      new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - windowMonths, 1))
        .toISOString()
        .slice(0, 7),
    );
    const [issued, expired, first] = await Promise.all([
      this.prisma.$queryRaw<{ points: bigint | null }[]>`
        SELECT sum(points) AS points FROM points_ledger
         WHERE entry_type::text LIKE 'earn%' AND ${countedBetween(windowStart, end)}`,
      this.prisma.$queryRaw<{ points: bigint | null }[]>`
        SELECT -sum(points) AS points FROM points_ledger
         WHERE entry_type = 'expire' AND created_at >= ${windowStart} AND created_at < ${end}`,
      this.prisma.pointsEntry.findFirst({ orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    const monthsOfData = first
      ? Math.max(
          0,
          Math.min(windowMonths, Math.ceil((end.getTime() - first.createdAt.getTime()) / (30.4375 * DAY_MS))),
        )
      : 0;

    // --- earn vs redeem (period)
    const [bySourceRows, byTierRows] = await Promise.all([
      this.prisma.$queryRaw<{ entry_type: string; points: bigint }[]>`
        SELECT entry_type::text AS entry_type, sum(points) AS points FROM points_ledger
         WHERE entry_type::text LIKE 'earn%' AND ${countedBetween(start, end)} GROUP BY 1`,
      this.prisma.$queryRaw<
        { tier: string; members: bigint; earned: bigint | null; redeemed: bigint | null }[]
      >`
        SELECT COALESCE(m.tier::text, 'member') AS tier, count(DISTINCT p.user_id) AS members,
               sum(p.points) FILTER (WHERE p.entry_type::text LIKE 'earn%') AS earned,
               -sum(p.points) FILTER (WHERE p.entry_type = 'redeem') AS redeemed
          FROM (SELECT user_id, entry_type, points FROM points_ledger
                 WHERE ${countedBetween(start, end)}
                   AND (entry_type::text LIKE 'earn%' OR entry_type = 'redeem')) p
          LEFT JOIN loyalty_memberships m ON m.user_id = p.user_id
         GROUP BY 1 ORDER BY 1`,
    ]);
    const bySource = EARN_SOURCES.map((source) => ({
      source,
      earned: bySourceRows
        .filter((r) => sourceOf(r.entry_type) === source)
        .reduce((a, r) => a + Number(r.points), 0),
    }));
    const byTier = byTierRows.map((r) => ({
      tier: r.tier,
      members: Number(r.members),
      earned: Number(r.earned ?? 0),
      redeemed: Number(r.redeemed ?? 0),
      redemptionPct: pct(Number(r.redeemed ?? 0), Number(r.earned ?? 0), Number(r.members)),
    }));

    return {
      from,
      to,
      asOf: now,
      liability: {
        outstandingPoints: liability.outstandingPoints,
        faceValue: liability.faceValue,
        expectedRedemptionRatePct: liability.expectedRedemptionRatePct,
        rateConfirmation: liability.rateConfirmation,
        rateSettingVersionId: liability.rateSettingVersionId,
        estimatedLiability: liability.estimatedLiability,
        ledgerBalance2330: ledger,
        difference: formatMoney(D(liability.estimatedLiability).sub(ledger)),
      },
      movement,
      breakage: breakage({
        windowMonths,
        issuedPoints: Number(issued[0]?.points ?? 0),
        expiredPoints: Number(expired[0]?.points ?? 0),
        expectedRedemptionRatePct: liability.expectedRedemptionRatePct,
        monthsOfData,
        minMonths: analytics.value.breakageMinMonths,
      }),
      earnVsRedeem: { bySource, byTier },
      retention: {
        repeatOrderRate: await this.repeatRate(start, end, analytics.value.repeatWindowDays),
        programmes: await this.programmes(start, end, analytics.value.conversionWindowDays),
      },
      currency: 'THB' as const,
    };
  }

  private async sumBefore(until: Date): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ points: bigint | null }[]>`
      SELECT sum(points) AS points FROM points_ledger WHERE ${countedBefore(until)}`;
    return Number(row?.points ?? 0);
  }

  /**
   * Repeat-order rate of redeemers vs non-redeemers: customers with a paid order group in the period, split by whether
   * they redeemed points in it, and the share of each that placed another paid group within `windowDays` of their
   * first one in the period.
   */
  private async repeatRate(start: Date, end: Date, windowDays: number) {
    const rows = await this.prisma.$queryRaw<{ redeemer: boolean; customers: bigint; repeaters: bigint }[]>`
      WITH firsts AS (
        SELECT g.customer_user_id AS user_id, min(g.created_at) AS first_at FROM order_groups g
         WHERE g.created_at >= ${start} AND g.created_at < ${end}
           AND g.status NOT IN ('waiting_payment', 'pending_company_approval', 'cancelled')
         GROUP BY 1)
      SELECT EXISTS (SELECT 1 FROM points_ledger p WHERE p.user_id = f.user_id AND p.entry_type = 'redeem'
                       AND p.created_at >= ${start} AND p.created_at < ${end}) AS redeemer,
             count(*) AS customers,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM order_groups g2 WHERE g2.customer_user_id = f.user_id AND g2.created_at > f.first_at
                  AND g2.created_at <= f.first_at + make_interval(days => ${windowDays})
                  AND g2.status NOT IN ('waiting_payment', 'pending_company_approval', 'cancelled'))) AS repeaters
        FROM firsts f GROUP BY 1`;
    const of = (r: boolean) => rows.find((x) => x.redeemer === r);
    const n = (r: boolean) => Number(of(r)?.customers ?? 0);
    const rep = (r: boolean) => Number(of(r)?.repeaters ?? 0);
    return {
      windowDays,
      redeemersPct: pct(rep(true), n(true), n(true)),
      nonRedeemersPct: pct(rep(false), n(false), n(false)),
      redeemers: n(true),
      nonRedeemers: n(false),
    };
  }

  /** Conversion of the P2 programmes and quote recovery in the period (null rate below 10 sent). */
  private async programmes(
    start: Date,
    end: Date,
    windows: { reorderReminder: number; winback: number; quoteRecovery: number },
  ) {
    const [reorder, winback, quote, survey] = await Promise.all([
      this.prisma.$queryRaw<{ sent: bigint; converted: bigint }[]>`
        SELECT count(*) AS sent, count(*) FILTER (WHERE status = 'converted') AS converted FROM reorder_reminders
         WHERE sent_at >= ${start} AND sent_at < ${end}`,
      this.prisma.$queryRaw<{ sent: bigint; converted: bigint }[]>`
        SELECT count(*) AS sent, count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM order_groups g WHERE g.customer_user_id = p.user_id AND g.created_at > p.created_at
                    AND g.created_at <= p.created_at + make_interval(days => ${windows.winback})
                    AND g.status <> 'cancelled')) AS converted
          FROM points_ledger p
         WHERE p.entry_type = 'earn_bonus' AND p.meta ->> 'reason' = 'winback'
           AND p.created_at >= ${start} AND p.created_at < ${end}`,
      this.prisma.$queryRaw<{ sent: bigint; converted: bigint }[]>`
        SELECT count(*) AS sent, count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM orders o WHERE o.quote_id = q.quote_id
                    AND o.created_at <= COALESCE(q.second_sent_at, q.first_sent_at)
                                        + make_interval(days => ${windows.quoteRecovery}))) AS converted
          FROM quote_recovery_states q
         WHERE q.first_sent_at >= ${start} AND q.first_sent_at < ${end}`,
      this.prisma.$queryRaw<{ sent: bigint; converted: bigint }[]>`
        SELECT count(*) AS sent, count(*) FILTER (WHERE status = 'completed') AS converted FROM survey_instances
         WHERE opened_at >= ${start} AND opened_at < ${end}`,
    ]);
    const row = (
      programme: string,
      r: { sent: bigint; converted: bigint } | undefined,
      windowDays: number,
    ) => {
      const sent = Number(r?.sent ?? 0);
      const converted = Number(r?.converted ?? 0);
      return { programme, sent, converted, ratePct: pct(converted, sent, sent), windowDays };
    };
    return [
      row('reorder_reminder', reorder[0], windows.reorderReminder),
      row('winback', winback[0], windows.winback),
      row('quote_recovery', quote[0], windows.quoteRecovery),
      row('survey', survey[0], 30),
    ];
  }
}

export type LoyaltyAnalytics = Awaited<ReturnType<LoyaltyAnalyticsService['get']>>;
