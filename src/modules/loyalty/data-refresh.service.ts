import { systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { PrismaService, type Tx } from '@database/prisma.service';
import { Injectable } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';

import { monthsAfter } from './activity-rewards';
import { ActivityRewardsService } from './activity-rewards.service';
import { canReceiveMarketing } from './marketing-reach';

const DAY_MS = 86_400_000;

export interface DataRefreshView {
  due: boolean;
  lastConfirmedAt: Date | null;
  nextDueAt: Date | null;
  rewardPoints: number;
  company: { id: string; legalName: string } | null;
  taxProfiles: { id: string; label: string }[];
  addresses: { id: string; label: string; isDefault: boolean }[];
}

/** Whether the yearly confirmation is due (never confirmed, or the last one is `monthsBetween` months old). */
export function dataRefreshDue(lastConfirmedAt: Date | null, monthsBetween: number, now: Date): boolean {
  return lastConfirmedAt === null || monthsAfter(lastConfirmedAt, monthsBetween) <= now;
}

/**
 * D-490 data refresh (`/account/confirm-data`): the customer reads a summary of their company, tax profiles and
 * addresses and confirms it is right. Confirming stamps `customer_profiles.data_confirmed_at`, emits
 * `customer.data_refreshed` and earns `earn_data_refresh` (THB 30) when the last one is more than `monthsBetween`
 * months old (an earlier confirmation is stamped but earns nothing); the reward is capped (D-476) and held like the
 * other P2 activity rewards (D-477). The yearly reminder `loyalty.data_refresh_due` is marketing.
 */
@Injectable()
export class DataRefreshService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly rewards: ActivityRewardsService,
  ) {}

  async get(userId: bigint, now = new Date(), db: Tx = this.prisma): Promise<DataRefreshView> {
    const [refresh, profile, member, taxProfiles, addresses, earned] = await Promise.all([
      this.settings.at('loyalty.data_refresh', { at: now, tx: db }),
      db.customerProfile.findUnique({ where: { userId }, select: { dataConfirmedAt: true } }),
      db.companyMember.findFirst({
        where: { userId, status: 'active' },
        orderBy: { joinedAt: 'asc' },
        select: { company: { select: { publicId: true, legalName: true } } },
      }),
      db.taxProfile.findMany({
        where: { userId, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: { publicId: true, name: true, branchType: true, branchCode: true },
      }),
      db.customerAddress.findMany({
        where: { userId, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: { publicId: true, label: true, isDefault: true },
      }),
      db.pointsEntry.findFirst({
        where: { userId, entryType: 'earn_data_refresh', status: { not: 'reversed' } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    const months = refresh.value.monthsBetween;
    const last = profile?.dataConfirmedAt ?? null;
    const rewardOpen = earned === null || monthsAfter(earned.createdAt, months) <= now;
    return {
      due: dataRefreshDue(last, months, now),
      lastConfirmedAt: last,
      nextDueAt: last ? monthsAfter(last, months) : null,
      rewardPoints: rewardOpen ? await this.rewards.previewPoints(db, userId, 'earn_data_refresh', now) : 0,
      company: member ? { id: member.company.publicId, legalName: member.company.legalName } : null,
      taxProfiles: taxProfiles.map((t) => ({
        id: t.publicId,
        label: `${t.name} (${t.branchType === 'head_office' ? 'สำนักงานใหญ่' : `สาขา ${t.branchCode}`})`,
      })),
      addresses: addresses.map((a) => ({ id: a.publicId, label: a.label, isDefault: a.isDefault })),
    };
  }

  /** `store.loyalty.confirmDataRefresh`: stamps the date, emits `customer.data_refreshed`; the reward follows it. */
  async confirm(actor: UserActor, confirmed: boolean, now = new Date()): Promise<DataRefreshView> {
    if (confirmed !== true)
      throw new DomainException('validation.failed', {
        errors: [{ path: 'confirmed', code: 'equals', message: 'confirm with true' }],
      });
    return this.prisma.withTx(async (tx) => {
      // The profile is created on first use (`CustomersService.ensureProfile`): a customer who never saved one confirms
      // too.
      await tx.customerProfile.createMany({
        data: [{ userId: actor.userId, createdVia: 'self' }],
        skipDuplicates: true,
      });
      // Serialises two confirmations of one customer (the reward is checked under this lock).
      await tx.$queryRaw`SELECT user_id FROM customer_profiles WHERE user_id = ${actor.userId} FOR UPDATE`;
      await tx.customerProfile.update({
        where: { userId: actor.userId },
        data: { dataConfirmedAt: now, rowVersion: { increment: 1 } },
      });
      const event = await this.events.record(
        tx,
        {
          type: 'customer.data_refreshed',
          aggregateType: 'user',
          aggregateId: actor.publicId,
          payload: { customerId: actor.publicId, confirmedAt: now.toISOString() },
        },
        actor,
      );
      await this.activity.record(tx, {
        aggregateType: 'user',
        aggregatePublicId: actor.publicId,
        action: 'customer.data_refreshed',
        messageKey: 'activity.customer.data_refreshed',
        messageParams: {},
        visibility: ['internal', 'customer'],
        domainEventId: event.id,
        actor,
      });
      // The reward in the same transaction as the stamp (the consumer `loyalty.data_refresh` would find it written).
      await this.rewards.earnFor(tx, actor.userId, 'earn_data_refresh', {}, now);
      return this.get(actor.userId, now, tx);
    });
  }

  /**
   * Worker `loyalty.data_refresh_remind` (daily 11:00): `loyalty.data_refresh_due` (marketing) once per cycle when the
   * last confirmation — or the account's creation — is older than `monthsBetween` − `reminderDaysBefore` days, to
   * customers who can receive marketing (D-487 rule). The cycle is the due date, kept in the event payload.
   */
  async remindDue(now = new Date(), limit = 500): Promise<number> {
    const refresh = await this.settings.at('loyalty.data_refresh', { at: now });
    const { monthsBetween, reminderDaysBefore } = refresh.value;
    const threshold = new Date(monthsAfter(now, -monthsBetween).getTime() + reminderDaysBefore * DAY_MS);
    const rows = await this.prisma.$queryRaw<{ user_id: bigint; public_id: string; base: Date }[]>`
      SELECT u.id AS user_id, u.public_id::text AS public_id, COALESCE(cp.data_confirmed_at, u.created_at) AS base
        FROM users u JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.kind = 'customer' AND u.status = 'active' AND u.anonymised_at IS NULL
         AND COALESCE(cp.data_confirmed_at, u.created_at) <= ${threshold}
       ORDER BY 3 LIMIT ${limit}`;
    let sent = 0;
    for (const r of rows) {
      const dueOn = monthsAfter(r.base, monthsBetween).toISOString().slice(0, 10);
      const done = await this.prisma.withTx(async (tx) => {
        const already = await tx.domainEvent.count({
          where: {
            type: 'loyalty.data_refresh_due',
            aggregateId: r.public_id,
            payload: { path: ['dueOn'], equals: dueOn },
          },
        });
        if (already > 0 || !(await canReceiveMarketing(tx, r.user_id))) return false;
        const points = await this.rewards.previewPoints(tx, r.user_id, 'earn_data_refresh', now);
        await this.events.record(
          tx,
          {
            type: 'loyalty.data_refresh_due',
            aggregateType: 'user',
            aggregateId: r.public_id,
            payload: { customerId: r.public_id, dueOn, points },
          },
          systemActor('loyalty.data_refresh_remind'),
        );
        return true;
      });
      if (done) sent += 1;
    }
    return sent;
  }
}
