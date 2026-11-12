import { systemActor } from '@common/context/actor';
import { bangkokDate } from '@common/time/bangkok';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type ReorderReminder } from '@generated/prisma/client';
import { ReorderSuggestionsService } from '@modules/reorders/reorder-suggestions.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';

import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { canReceiveMarketing } from './marketing-reach';
import { predictStockOut, reminderSkip } from './reorder-prediction';

const DAY_MS = 86_400_000;
const ACTOR = systemActor('loyalty.reorder_reminders');
const THAI_DATE = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Bangkok',
});
const EN_DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Bangkok',
});
const date = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * D-492 reorder reminder (PLAN §2.3): for every D-288 SKU with at least `minOrders` orders, the stock-out is predicted
 * from the average daily usage (`predictStockOut`) and kept per SKU cycle (`reorder_reminders`, one per SKU × last
 * order). `remindDaysBefore` days before it, `reorder.reminder` (marketing) goes to the customer of the last order and
 * a `loyalty_campaigns` row gives ×`bonusMultiplier` on the points of a D-153 reorder of that SKU placed within
 * `windowDays`. One reorder marketing message per cycle: a cycle D-288 already reminded (`reorder.suggestion_due`) is
 * skipped here, and the D-288 job (09:50) skips a cycle reminded here (09:40).
 */
@Injectable()
export class ReorderRemindersService {
  private readonly logger = new Logger(ReorderRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly suggestions: ReorderSuggestionsService,
    private readonly events: DomainEvents,
    @Optional() private readonly rollout?: LoyaltyRolloutService,
  ) {}

  /** Worker `loyalty.reorder_reminders` (09:40): plan every SKU's cycle, then send the due ones. Returns sent. */
  async run(now = new Date()): Promise<number> {
    const setting = await this.settings.at('loyalty.reorder_reminder', { at: now });
    await this.plan(setting.value, setting.versionId);
    return this.sendDue(now);
  }

  /** Upserts each SKU's current-cycle reminder (numbers refreshed while it is still scheduled). */
  async plan(
    rules: { minOrders: number; floorDays: number; remindDaysBefore: number },
    settingVersionId: bigint,
  ): Promise<number> {
    const groups = await this.suggestions.skus();
    let planned = 0;
    for (const [skuKey, group] of groups) {
      const prediction = predictStockOut(group.orders, rules);
      if (!prediction) continue;
      const last = group.orders.at(-1)!;
      const data = {
        orderCount: prediction.orderCount,
        avgDailyUsage: prediction.avgDailyUsage,
        coverDays: prediction.coverDays,
        predictedStockOutOn: date(prediction.predictedStockOutOn),
        remindOn: date(prediction.remindOn),
        settingVersionId,
      };
      await this.prisma.reorderReminder.upsert({
        where: { skuKey_lastOrderId: { skuKey, lastOrderId: last.id } },
        create: {
          skuKey,
          lastOrderId: last.id,
          customerUserId: last.customerUserId,
          companyId: group.companyId,
          productTypeId: group.productTypeId,
          ...data,
        },
        update: {},
      });
      await this.prisma.reorderReminder.updateMany({
        where: { skuKey, lastOrderId: last.id, status: 'scheduled' },
        data,
      });
      // An earlier cycle of the SKU that was never sent ends here (a new order was placed).
      await this.prisma.reorderReminder.updateMany({
        where: { skuKey, lastOrderId: { not: last.id }, status: 'scheduled' },
        data: { status: 'skipped', skipReason: 'reordered' },
      });
      planned += 1;
    }
    return planned;
  }

  /** Sends every scheduled reminder whose day has come, or records why it is skipped. */
  async sendDue(now = new Date()): Promise<number> {
    const today = date(bangkokDate(now));
    const due = await this.prisma.reorderReminder.findMany({
      where: { status: 'scheduled', remindOn: { lte: today } },
      orderBy: { remindOn: 'asc' },
      take: 1000,
    });
    let sent = 0;
    for (const r of due) {
      try {
        if (await this.prisma.withTx((tx) => this.sendOne(tx, r, now))) sent += 1;
      } catch (error) {
        this.logger.warn(`reorder reminder ${r.publicId} not sent: ${(error as Error).message}`);
      }
    }
    return sent;
  }

  private async sendOne(tx: Tx, r: ReorderReminder, now: Date): Promise<boolean> {
    const setting = await this.settings.at('loyalty.reorder_reminder', { at: now, tx });
    const claimed = await tx.reorderReminder.findFirst({ where: { id: r.id, status: 'scheduled' } });
    if (!claimed) return false;
    const skuSha256 = Uint8Array.from(Buffer.from(r.skuKey, 'hex'));
    const [suggestion, newer] = await Promise.all([
      tx.reorderSuggestion.findUnique({ where: { skuSha256 } }),
      tx.order.count({
        where: { reorderOfOrderId: r.lastOrderId, status: { not: 'cancelled' } },
      }),
    ]);
    const sameCycle = suggestion?.lastOrderId === r.lastOrderId;
    const skip = reminderSkip({
      enabled: setting.value.enabled,
      newerOrder: newer > 0 || (suggestion !== null && !sameCycle),
      suggestionDismissed: sameCycle && suggestion?.status === 'dismissed',
      d288Reminded: sameCycle && suggestion?.remindedAt !== null && suggestion?.remindedAt !== undefined,
      canReceiveMarketing: await canReceiveMarketing(tx, r.customerUserId),
    });
    // D-510: no reminder campaign for an account outside the rollout cohort.
    const outOfCohort = !skip && this.rollout && !(await this.rollout.inCohort(tx, r.customerUserId));
    if (outOfCohort) {
      await tx.reorderReminder.update({
        where: { id: r.id },
        data: { status: 'skipped', skipReason: 'out_of_cohort' },
      });
      return false;
    }
    if (skip) {
      await tx.reorderReminder.update({ where: { id: r.id }, data: { status: 'skipped', skipReason: skip } });
      return false;
    }
    const endsAt = new Date(now.getTime() + setting.value.windowDays * DAY_MS);
    await tx.reorderReminder.update({ where: { id: r.id }, data: { status: 'sent', sentAt: now } });
    const campaign = await tx.loyaltyCampaign.create({
      data: {
        userId: r.customerUserId,
        kind: 'reorder_bonus',
        multiplier: setting.value.bonusMultiplier,
        skuKey: r.skuKey,
        reorderReminderId: r.id,
        startsAt: now,
        endsAt,
        reason: 'reorder_reminder',
        settingVersionId: setting.versionId,
      },
    });
    const [customer, type, last] = await Promise.all([
      tx.user.findUniqueOrThrow({ where: { id: r.customerUserId }, select: { publicId: true } }),
      tx.productType.findUniqueOrThrow({
        where: { id: r.productTypeId },
        select: { code: true, nameTh: true, nameEn: true },
      }),
      tx.order.findUniqueOrThrow({
        where: { id: r.lastOrderId },
        select: { publicId: true, orderCode: true },
      }),
    ]);
    await this.events.record(
      tx,
      {
        type: 'reorder.reminder',
        aggregateType: 'reorder_reminder',
        aggregateId: r.publicId,
        payload: {
          reminderId: r.publicId,
          customerId: customer.publicId,
          orderId: last.publicId,
          orderCode: last.orderCode,
          productTypeCode: type.code,
          productTypeNameTh: type.nameTh,
          productTypeNameEn: type.nameEn,
          predictedStockOutOn: r.predictedStockOutOn.toISOString().slice(0, 10),
          multiplier: Number(setting.value.bonusMultiplier).toString(),
          windowDays: setting.value.windowDays,
          endsOn: THAI_DATE.format(endsAt),
          endsOnEn: EN_DATE.format(endsAt),
          campaignId: campaign.publicId,
        },
      },
      ACTOR,
    );
    await this.events.record(
      tx,
      {
        type: 'loyalty.campaign_started',
        aggregateType: 'loyalty_campaign',
        aggregateId: campaign.publicId,
        payload: {
          campaignId: campaign.publicId,
          customerId: customer.publicId,
          kind: 'reorder_bonus',
          multiplier: setting.value.bonusMultiplier,
          endsAt: endsAt.toISOString(),
        },
      },
      ACTOR,
    );
    return true;
  }
}
