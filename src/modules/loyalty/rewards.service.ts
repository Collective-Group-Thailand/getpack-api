import { randomBytes } from 'node:crypto';

import { type Actor, systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { assertIfMatch, etagOf } from '@common/etag/etag';
import { uuidv7 } from '@common/ids/uuidv7';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type PointsEntry, type Prisma, type RewardRedemptionSource } from '@generated/prisma/client';
import { benefitSummary } from '@modules/promotions/benefit-summary';
import { assertPromotionShape } from '@modules/promotions/promotion-schemas';
import { assertKnownAddon } from '@modules/promotions/promotions-admin.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { AuditService } from '@platform/audit/audit.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { EntitiesService } from '@platform/entities/entities.service';
import { RealtimePublisher } from '@platform/realtime/realtime.publisher';
import { SettingsService } from '@platform/settings/settings.service';

import { LoyaltyService } from './loyalty.service';
import { ProgrammeBudgetService } from './programme-budget.service';
import {
  type BlockedReason,
  blockedReasonOf,
  conditionLines,
  couponExpiry,
  couponReturnOf,
  itemErrors,
  promotionConditionsOf,
  type RewardConstraints,
  type RewardKind,
  rewardPreviewOf,
} from './rewards';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const DAY_MS = 86_400_000;
/** D-477: a reward held for Marketing's identity review (activity rewards) blocks redemptions too. */
const HELD_REASON = 'held_duplicate_identity';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const REWARD_ITEM_INCLUDE = {
  promotion: { select: { id: true, publicId: true, systemKey: true } },
} as const satisfies Prisma.RewardCatalogItemInclude;
export type RewardItemRow = Prisma.RewardCatalogItemGetPayload<{ include: typeof REWARD_ITEM_INCLUDE }>;

export const REDEMPTION_INCLUDE = {
  item: { select: { publicId: true, code: true, kind: true, name: true } },
  couponCode: { select: { code: true } },
  usedOrder: { select: { publicId: true, orderCode: true } },
  user: { select: { publicId: true, displayName: true } },
} as const satisfies Prisma.RewardRedemptionInclude;
export type RedemptionRow = Prisma.RewardRedemptionGetPayload<{ include: typeof REDEMPTION_INCLUDE }>;

export interface RewardItemInput {
  code: string;
  kind: RewardKind;
  name: { th: string; en?: string | null };
  description?: { th?: string | null; en?: string | null } | null;
  costPoints: number;
  value: Record<string, unknown>;
  constraints?: RewardConstraints | null;
  tierRequired?: 'member' | 'silver' | 'gold' | 'platinum' | null;
  validityDays: number;
  activeFrom: string;
  activeTo?: string | null;
  sortOrder?: number;
}

export interface StoreRewardItem {
  id: string;
  code: string;
  kind: string;
  name: string;
  description: string | null;
  costPoints: number;
  valueText: string;
  conditions: string[];
  tierRequired: string | null;
  validityDays: number;
  canRedeem: boolean | null;
  blockedReason: BlockedReason | null;
  missingPoints: number;
  nextAvailableAt: Date | null;
  cancelWindowDays: number;
}

export const rewardItemEtag = (r: { publicId: string; rowVersion: number }) =>
  etagOf(r.publicId, r.rowVersion);
const textOf = (v: unknown, lang: 'th' | 'en'): string | null => {
  const o = (v ?? {}) as { th?: string | null; en?: string | null };
  return (lang === 'en' ? o.en : o.th) ?? o.th ?? null;
};

/**
 * The reward catalogue (D-498, D-479): items backed by hidden system promotions (`reward.<code>`), redemption with
 * points (FIFO lots, one coupon, P11 at redemption), cancellation within the window (P11R), expiry (P12C) and the
 * expiry reminder. Tier-perk coupons (D-500) are issued through {@link issueCoupon} with no points.
 */
@Injectable()
export class RewardsService {
  private readonly logger = new Logger(RewardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly loyalty: LoyaltyService,
    private readonly events: DomainEvents,
    private readonly audit: AuditService,
    private readonly entities: EntitiesService,
    private readonly realtime: RealtimePublisher,
    @Optional() private readonly budget?: ProgrammeBudgetService,
  ) {}

  // --- store ------------------------------------------------------------------------------------------------------

  /** Active items in their window; for a signed-in customer with balance, `canRedeem` and the blocked reason. */
  async list(userId: bigint | null, lang: 'th' | 'en', now = new Date()) {
    const items = await this.prisma.rewardCatalogItem.findMany({
      where: {
        status: 'active',
        activeFrom: { lte: now },
        OR: [{ activeTo: null }, { activeTo: { gt: now } }],
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const names = await this.productTypeNames(
      items.flatMap((i) => this.constraintsOf(i).productTypeCodes ?? []),
    );
    const window = (await this.settings.at('loyalty.rewards', { at: now })).value.cancelWindowDays;
    if (userId === null)
      return {
        balance: null,
        items: items.map((i) => this.storeItem(i, lang, names, null, window)),
      };
    const ctx = await this.customerContext(
      this.prisma,
      userId,
      items.map((i) => i.id),
      now,
    );
    return {
      balance: ctx.balance,
      items: items.map((i) => this.storeItem(i, lang, names, this.blocked(i, ctx, now), window)),
    };
  }

  /**
   * What redeeming the item now would leave (`store.rewards.preview`): the cost, the available balance after it and
   * whether it can be redeemed — the same rules as {@link redeem}, without writing anything.
   */
  async preview(userId: bigint, itemPublicId: string, now = new Date()) {
    const item = await this.prisma.rewardCatalogItem.findFirst({
      where: {
        publicId: itemPublicId,
        status: 'active',
        activeFrom: { lte: now },
        OR: [{ activeTo: null }, { activeTo: { gt: now } }],
      },
    });
    if (!item) throw new DomainException('http.not_found');
    const ctx = await this.customerContext(this.prisma, userId, [item.id], now);
    return rewardPreviewOf({
      balance: ctx.balance,
      costPoints: item.costPoints,
      reason: this.blocked(item, ctx, now).reason,
    });
  }

  async redeem(
    actor: UserActor,
    itemPublicId: string,
    opts: { idempotencyKey?: string | null; expectedCostPoints?: number | null },
    now = new Date(),
  ): Promise<RedemptionRow> {
    return this.prisma.withTx(async (tx) => {
      if (opts.idempotencyKey) {
        const replay = await tx.rewardRedemption.findUnique({
          where: { userId_idempotencyKey: { userId: actor.userId, idempotencyKey: opts.idempotencyKey } },
          include: REDEMPTION_INCLUDE,
        });
        if (replay) return replay;
      }
      const item = await tx.rewardCatalogItem.findFirst({
        where: {
          publicId: itemPublicId,
          status: 'active',
          activeFrom: { lte: now },
          OR: [{ activeTo: null }, { activeTo: { gt: now } }],
        },
      });
      if (!item) throw new DomainException('http.not_found');
      if (opts.expectedCostPoints !== undefined && opts.expectedCostPoints !== null)
        if (opts.expectedCostPoints !== item.costPoints)
          throw new DomainException('rewards.cost_changed', { params: { costPoints: item.costPoints } });
      // Row-lock the customer's lots first: two redemptions of one customer never interleave.
      await tx.$queryRaw`SELECT id FROM points_lots WHERE user_id = ${actor.userId} AND remaining > 0 FOR UPDATE`;
      const ctx = await this.customerContext(tx, actor.userId, [item.id], now);
      const blocked = this.blocked(item, ctx, now);
      if (blocked.reason) throw this.blockedError(blocked);
      const value = await this.settings.at('loyalty.point_value', { at: now, tx });
      const pointValue = D(String(value.value));
      const bahtValue = formatMoney(pointValue.mul(item.costPoints));
      const redemptionPublicId = uuidv7(now.getTime());
      const entry = await tx.pointsEntry.create({
        data: {
          userId: actor.userId,
          entryType: 'redeem',
          points: -item.costPoints,
          pointValue: pointValue.toFixed(6),
          pointValueSettingVersionId: value.versionId,
          bahtValue,
          status: 'available',
          meta: { rewardRedemptionId: redemptionPublicId, rewardCode: item.code },
        },
      });
      const taken = await this.loyalty.consume(tx, actor.userId, item.costPoints, entry.id);
      if (taken < item.costPoints)
        throw new DomainException('rewards.insufficient_points', {
          params: { missingPoints: item.costPoints - taken },
        });
      const rules = (await this.settings.at('loyalty.rewards', { at: now, tx })).value;
      const redemption = await this.issueCoupon(tx, {
        userId: actor.userId,
        item,
        source: 'catalogue',
        publicId: redemptionPublicId,
        pointsSpent: item.costPoints,
        bahtValue,
        pointsEntryId: entry.id,
        cancellableUntil: new Date(now.getTime() + rules.cancelWindowDays * DAY_MS),
        expiresAt: couponExpiry(now, item.validityDays),
        idempotencyKey: opts.idempotencyKey ?? null,
        actor,
        now,
      });
      // P11 (catalogue context): Dr 2330 · Cr 4930 at the points' baht value; dimension = the redemption.
      await this.loyalty.record(
        tx,
        actor.userId,
        entry,
        'points.redeemed',
        {
          points: item.costPoints,
          amount: bahtValue,
          context: 'catalogue',
          rewardRedemptionId: redemption.publicId,
          rewardCode: item.code,
        },
        actor,
      );
      return redemption;
    });
  }

  /** Unused, valid reward coupons I hold (`store.loyalty.get` `rewardCoupons`). */
  openCount(userId: bigint, now = new Date()): Promise<number> {
    return this.prisma.rewardRedemption.count({
      where: { userId, status: 'issued', expiresAt: { gt: now } },
    });
  }

  balance(userId: bigint): Promise<number> {
    return this.loyalty.availableBalance(this.prisma, userId);
  }

  listMine(userId: bigint, q: { status?: string; page: number; perPage: number }) {
    const where: Prisma.RewardRedemptionWhereInput = {
      userId,
      ...(q.status && { status: q.status as RedemptionRow['status'] }),
    };
    return Promise.all([
      this.prisma.rewardRedemption.findMany({
        where,
        include: REDEMPTION_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.rewardRedemption.count({ where }),
    ]);
  }

  /**
   * Cancels an unused catalogue coupon: the customer within `cancellableUntil`; staff (`loyalty.adjust`) any time with a
   * reason. The points come back to the lots they came from (lots already expired are not revived; their share lapses,
   * P12C); the coupon is disabled.
   */
  async cancel(
    actor: UserActor,
    redemptionPublicId: string,
    opts: { staff: boolean; reason?: string | null },
    now = new Date(),
  ): Promise<RedemptionRow> {
    return this.prisma.withTx(async (tx) => {
      const r = await tx.rewardRedemption.findFirst({
        where: { publicId: redemptionPublicId, ...(!opts.staff && { userId: actor.userId }) },
      });
      if (!r) throw new DomainException('http.not_found');
      if (r.source !== 'catalogue' || r.pointsEntryId === null)
        throw new DomainException('rewards.not_cancellable');
      if (r.status === 'used') throw new DomainException('rewards.coupon_used');
      if (r.status !== 'issued') throw new DomainException('rewards.not_cancellable');
      if (!opts.staff && (!r.cancellableUntil || r.cancellableUntil <= now))
        throw new DomainException('rewards.cancel_window_closed');
      const coupon = await tx.couponCode.findUniqueOrThrow({ where: { id: r.couponCodeId } });
      if (coupon.usedCount > 0) throw new DomainException('rewards.coupon_used');
      const redeem = await tx.pointsEntry.findUniqueOrThrow({ where: { id: r.pointsEntryId } });
      const restored = await this.restoreUnexpired(tx, redeem.id, now);
      // Every lot behind it expired meanwhile: there is nothing to give back, so the coupon stays (it can still be used).
      if (restored.points === 0) throw new DomainException('rewards.not_cancellable');
      const reversal = await this.writeReversal(tx, r, redeem, restored, actor, opts.reason ?? null);
      await tx.couponCode.update({ where: { id: r.couponCodeId }, data: { status: 'disabled' } });
      await tx.rewardRedemption.update({
        where: { id: r.id },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledById: actor.userId,
          cancelReason: opts.reason ?? (opts.staff ? null : 'customer'),
          reversalEntryId: reversal.id,
        },
      });
      const user = await tx.user.findUniqueOrThrow({ where: { id: r.userId }, select: { publicId: true } });
      await this.events.record(
        tx,
        {
          type: 'reward.redemption_cancelled',
          aggregateType: 'user',
          aggregateId: user.publicId,
          payload: {
            userId: user.publicId,
            redemptionId: r.publicId,
            points: restored.points,
            staff: opts.staff,
          },
        },
        actor,
      );
      if (opts.staff)
        await this.audit.record(tx, {
          category: 'finance',
          action: 'rewards.redemption_cancelled',
          actor,
          resourceType: 'reward_redemption',
          resourcePublicId: r.publicId,
          data: { reason: opts.reason ?? null, points: restored.points },
        });
      return tx.rewardRedemption.findUniqueOrThrow({ where: { id: r.id }, include: REDEMPTION_INCLUDE });
    });
  }

  // --- coupons (catalogue and tier perks) ---------------------------------------------------------------------------

  /** One single-use coupon of the item's system promotion, assigned to the customer, and its redemption row. */
  async issueCoupon(
    tx: Tx,
    input: {
      userId: bigint;
      item: {
        id: bigint;
        publicId: string;
        code: string;
        kind: string;
        name: unknown;
        value: unknown;
        promotionId: bigint;
        costPoints: number;
      };
      source: RewardRedemptionSource;
      publicId?: string;
      pointsSpent: number;
      bahtValue: string;
      pointsEntryId: bigint | null;
      cancellableUntil: Date | null;
      expiresAt: Date;
      idempotencyKey?: string | null;
      perkPeriod?: string | null;
      actor: Actor;
      now: Date;
    },
  ): Promise<RedemptionRow> {
    let couponId: bigint | null = null;
    for (let attempt = 0; attempt < 6 && couponId === null; attempt += 1) {
      const part = () => [...randomBytes(4)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
      const code = `GP-RW-${part()}-${part()}`;
      if (await tx.couponCode.findFirst({ where: { code: { equals: code, mode: 'insensitive' } } })) continue;
      couponId = (
        await tx.couponCode.create({
          data: {
            promotionId: input.item.promotionId,
            code,
            assignedUserId: input.userId,
            usageLimit: 1,
            expiresAt: input.expiresAt,
          },
        })
      ).id;
    }
    if (couponId === null) throw new Error('could not draw a reward coupon code');
    const row = await tx.rewardRedemption.create({
      data: {
        ...(input.publicId && { publicId: input.publicId }),
        userId: input.userId,
        itemId: input.item.id,
        source: input.source,
        pointsSpent: input.pointsSpent,
        bahtValue: input.bahtValue,
        pointsEntryId: input.pointsEntryId,
        couponCodeId: couponId,
        cancellableUntil: input.cancellableUntil,
        expiresAt: input.expiresAt,
        idempotencyKey: input.idempotencyKey ?? null,
        perkPeriod: input.perkPeriod ?? null,
        itemSnapshot: {
          code: input.item.code,
          kind: input.item.kind,
          name: input.item.name,
          value: input.item.value,
          costPoints: input.item.costPoints,
        } as Prisma.InputJsonValue,
      },
      include: REDEMPTION_INCLUDE,
    });
    if (input.source === 'catalogue')
      await this.events.record(
        tx,
        {
          type: 'reward.redeemed',
          aggregateType: 'user',
          aggregateId: row.user.publicId,
          payload: {
            userId: row.user.publicId,
            redemptionId: row.publicId,
            itemCode: input.item.code,
            itemName: input.item.name,
            points: input.pointsSpent,
            couponCode: row.couponCode.code,
            expiresAt: input.expiresAt.toISOString(),
          },
        },
        input.actor,
      );
    return row;
  }

  /** Realtime `reward.redeemed` on the customer's channel (type + id only). */
  @OnDomainEvent('reward.redeemed', { consumer: 'rewards.realtime' })
  async onRedeemed(event: DomainEventEnvelope): Promise<void> {
    const userId = event.payload['userId'];
    const id = event.payload['redemptionId'];
    if (typeof userId !== 'string' || typeof id !== 'string') return;
    await this.realtime.publish(`user:${userId}`, { type: 'reward.redeemed', id });
  }

  // --- jobs -------------------------------------------------------------------------------------------------------

  /** Hourly: unused coupons past their end — redemption `expired`, coupon disabled, P12C for catalogue ones. */
  async expireDue(now = new Date(), limit = 500): Promise<number> {
    const due = await this.prisma.rewardRedemption.findMany({
      where: { status: 'issued', expiresAt: { lte: now } },
      take: limit,
      select: { id: true },
    });
    let expired = 0;
    for (const { id } of due) {
      try {
        await this.prisma.withTx(async (tx) => {
          const r = await tx.rewardRedemption.findUniqueOrThrow({
            where: { id },
            include: { user: { select: { publicId: true } }, couponCode: true },
          });
          if (r.status !== 'issued' || r.couponCode.usedCount > 0) return;
          await tx.rewardRedemption.update({ where: { id }, data: { status: 'expired', expiredAt: now } });
          await tx.couponCode.update({ where: { id: r.couponCodeId }, data: { status: 'disabled' } });
          await this.events.record(
            tx,
            {
              type: 'reward.coupon_expired',
              aggregateType: 'user',
              aggregateId: r.user.publicId,
              // P12C: Dr 4930 · Cr 4990 at the redemption's baht value (0 for a tier perk: nothing posts).
              payload: {
                userId: r.user.publicId,
                redemptionId: r.publicId,
                source: r.source,
                points: r.pointsSpent,
                bahtValue: r.bahtValue.toFixed(2),
              },
            },
            systemActor('rewards.expire'),
          );
          expired += 1;
        });
      } catch (error) {
        this.logger.error(`reward redemption ${id} not expired: ${(error as Error).message}`);
      }
    }
    return expired;
  }

  /** Daily 10:00: one reminder per redemption `expiryReminderDaysBefore` days before its end. */
  async remindExpiring(now = new Date()): Promise<number> {
    const rules = (await this.settings.at('loyalty.rewards', { at: now })).value;
    const until = new Date(now.getTime() + rules.expiryReminderDaysBefore * DAY_MS);
    const rows = await this.prisma.rewardRedemption.findMany({
      where: { status: 'issued', remindedAt: null, expiresAt: { gt: now, lte: until } },
      include: REDEMPTION_INCLUDE,
      take: 500,
    });
    let sent = 0;
    for (const r of rows) {
      await this.prisma.withTx(async (tx) => {
        const { count } = await tx.rewardRedemption.updateMany({
          where: { id: r.id, remindedAt: null, status: 'issued' },
          data: { remindedAt: now },
        });
        if (count === 0) return;
        await this.events.record(
          tx,
          {
            type: 'reward.coupon_expiring',
            aggregateType: 'user',
            aggregateId: r.user.publicId,
            payload: {
              userId: r.user.publicId,
              redemptionId: r.publicId,
              itemName: r.item.name,
              couponCode: r.couponCode.code,
              expiresAt: r.expiresAt.toISOString(),
            },
          },
          systemActor('rewards.remind'),
        );
        sent += 1;
      });
    }
    return sent;
  }

  // --- admin ------------------------------------------------------------------------------------------------------

  listItems(q: { status?: string; page: number; perPage: number }) {
    const where: Prisma.RewardCatalogItemWhereInput = q.status
      ? { status: q.status as RewardItemRow['status'] }
      : {};
    return Promise.all([
      this.prisma.rewardCatalogItem.findMany({
        where,
        include: REWARD_ITEM_INCLUDE,
        orderBy: [{ status: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.rewardCatalogItem.count({ where }),
    ]);
  }

  async item(publicId: string, db: Tx = this.prisma): Promise<RewardItemRow> {
    const row = await db.rewardCatalogItem.findUnique({ where: { publicId }, include: REWARD_ITEM_INCLUDE });
    if (!row) throw new DomainException('http.not_found');
    return row;
  }

  /** Redemptions of the last 30 days per item (the catalogue table). */
  async recentCounts(itemIds: bigint[], now = new Date()): Promise<Map<bigint, number>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.prisma.rewardRedemption.groupBy({
      by: ['itemId'],
      where: { itemId: { in: itemIds }, createdAt: { gt: new Date(now.getTime() - 30 * DAY_MS) } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.itemId, r._count._all]));
  }

  async createItem(actor: UserActor, input: RewardItemInput): Promise<RewardItemRow> {
    this.validate(input);
    await assertKnownAddon(this.prisma, input.value);
    return this.prisma.withTx(async (tx) => {
      if (await tx.rewardCatalogItem.findUnique({ where: { code: input.code } }))
        throw new DomainException('rewards.code_taken', { params: { code: input.code } });
      const promotion = await this.backingPromotion(tx, actor, input, `reward.${input.code}`, 'draft');
      const row = await tx.rewardCatalogItem.create({
        data: {
          code: input.code,
          kind: input.kind,
          name: { th: input.name.th, en: input.name.en ?? null },
          description: { th: input.description?.th ?? null, en: input.description?.en ?? null },
          costPoints: input.costPoints,
          value: input.value as Prisma.InputJsonValue,
          constraints: (input.constraints ?? {}) as Prisma.InputJsonValue,
          tierRequired: input.tierRequired ?? null,
          validityDays: input.validityDays,
          activeFrom: new Date(input.activeFrom),
          activeTo: input.activeTo ? new Date(input.activeTo) : null,
          sortOrder: input.sortOrder ?? 100,
          promotionId: promotion.id,
          createdById: actor.userId,
          updatedById: actor.userId,
        },
      });
      await this.configAudit(tx, actor, row.publicId, 'rewards.item_created', {
        code: row.code,
        kind: row.kind,
      });
      return this.item(row.publicId, tx);
    });
  }

  /**
   * Edits an item. Code and kind are frozen while active (`rewards.item_active`); a change of value or constraints
   * writes a new backing promotion (`reward.<code>.v<n>`) so coupons already issued keep the benefit they were bought
   * with (D-498: "issued coupons keep their snapshot").
   */
  async updateItem(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    patch: Partial<RewardItemInput>,
  ): Promise<RewardItemRow> {
    return this.prisma.withTx(async (tx) => {
      const current = await this.item(publicId, tx);
      assertIfMatch(ifMatch, rewardItemEtag(current));
      if (
        current.status === 'active' &&
        ((patch.code && patch.code !== current.code) || (patch.kind && patch.kind !== current.kind))
      )
        throw new DomainException('rewards.item_active');
      const merged: RewardItemInput = {
        code: patch.code ?? current.code,
        kind: patch.kind ?? current.kind,
        name: patch.name ?? (current.name as RewardItemInput['name']),
        description: patch.description ?? (current.description as RewardItemInput['description']),
        costPoints: patch.costPoints ?? current.costPoints,
        value: patch.value ?? (current.value as Record<string, unknown>),
        constraints: patch.constraints ?? (current.constraints as RewardConstraints),
        tierRequired: patch.tierRequired !== undefined ? patch.tierRequired : current.tierRequired,
        validityDays: patch.validityDays ?? current.validityDays,
        activeFrom: patch.activeFrom ?? current.activeFrom.toISOString(),
        activeTo: patch.activeTo !== undefined ? patch.activeTo : (current.activeTo?.toISOString() ?? null),
        sortOrder: patch.sortOrder ?? current.sortOrder,
      };
      this.validate(merged);
      if (patch.value) await assertKnownAddon(tx, merged.value);
      if (
        merged.code !== current.code &&
        (await tx.rewardCatalogItem.findUnique({ where: { code: merged.code } }))
      )
        throw new DomainException('rewards.code_taken', { params: { code: merged.code } });
      let promotionId = current.promotionId;
      if (patch.value || patch.constraints || (patch.code && patch.code !== current.code)) {
        const promotion = await this.backingPromotion(
          tx,
          actor,
          merged,
          `reward.${merged.code}.v${current.rowVersion + 1}`,
          current.status === 'active' ? 'active' : 'draft',
        );
        promotionId = promotion.id;
      }
      await tx.rewardCatalogItem.update({
        where: { id: current.id },
        data: {
          code: merged.code,
          kind: merged.kind,
          name: { th: merged.name.th, en: merged.name.en ?? null },
          description: { th: merged.description?.th ?? null, en: merged.description?.en ?? null },
          costPoints: merged.costPoints,
          value: merged.value as Prisma.InputJsonValue,
          constraints: (merged.constraints ?? {}) as Prisma.InputJsonValue,
          tierRequired: merged.tierRequired ?? null,
          validityDays: merged.validityDays,
          activeFrom: new Date(merged.activeFrom),
          activeTo: merged.activeTo ? new Date(merged.activeTo) : null,
          sortOrder: merged.sortOrder ?? 100,
          promotionId,
          updatedById: actor.userId,
          rowVersion: { increment: 1 },
        },
      });
      await this.configAudit(tx, actor, current.publicId, 'rewards.item_updated', {
        fields: Object.keys(patch),
      });
      return this.item(current.publicId, tx);
    });
  }

  /** activate (draft / paused → active; its promotion goes live), pause (active → paused), archive (→ archived). */
  async itemAction(actor: UserActor, publicId: string, action: string, ifMatch: string | undefined) {
    const rules: Record<string, { from: string[]; to: 'active' | 'paused' | 'archived' }> = {
      activate: { from: ['draft', 'paused'], to: 'active' },
      pause: { from: ['active'], to: 'paused' },
      archive: { from: ['draft', 'active', 'paused'], to: 'archived' },
    };
    const rule = rules[action];
    if (!rule) throw new DomainException('http.not_found');
    return this.prisma.withTx(async (tx) => {
      const current = await this.item(publicId, tx);
      assertIfMatch(ifMatch, rewardItemEtag(current), { required: false });
      if (!rule.from.includes(current.status))
        throw new DomainException('validation.failed', {
          errors: [
            {
              path: 'status',
              code: 'transition',
              message: `${action} is not allowed from ${current.status}`,
            },
          ],
        });
      // D-507: no new reward goes live while this month's programme budget is used up.
      if (rule.to === 'active' && this.budget && (await this.budget.exhausted(new Date(), tx)))
        throw new DomainException('loyalty.budget_exhausted');
      if (rule.to === 'active') {
        const clash = await tx.rewardCatalogItem.findFirst({
          where: { status: 'active', sortOrder: current.sortOrder, id: { not: current.id } },
          select: { id: true },
        });
        if (clash)
          throw new DomainException('validation.failed', {
            errors: [{ path: 'sortOrder', code: 'taken', message: 'another active item has this place' }],
          });
        // Coupons stay usable after a pause or archive: the backing promotion is never ended here.
        await tx.promotion.updateMany({
          where: { id: current.promotionId, status: { in: ['draft', 'paused'] } },
          data: { status: 'active', updatedById: actor.userId, rowVersion: { increment: 1 } },
        });
      }
      await tx.rewardCatalogItem.update({
        where: { id: current.id },
        data: { status: rule.to, updatedById: actor.userId, rowVersion: { increment: 1 } },
      });
      await this.configAudit(tx, actor, current.publicId, `rewards.item_${action}`, { from: current.status });
      return this.item(current.publicId, tx);
    });
  }

  async listRedemptions(q: {
    status?: string;
    itemId?: string;
    customerUserId?: bigint;
    source?: string;
    page: number;
    perPage: number;
  }) {
    const where: Prisma.RewardRedemptionWhereInput = {
      ...(q.status && { status: q.status as RedemptionRow['status'] }),
      ...(q.source && { source: q.source as RewardRedemptionSource }),
      ...(q.itemId && { item: { publicId: q.itemId } }),
      ...(q.customerUserId !== undefined && { userId: q.customerUserId }),
    };
    return Promise.all([
      this.prisma.rewardRedemption.findMany({
        where,
        include: REDEMPTION_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.rewardRedemption.count({ where }),
    ]);
  }

  // --- helpers ----------------------------------------------------------------------------------------------------

  storeItem(
    i: {
      publicId: string;
      code: string;
      kind: string;
      name: unknown;
      description: unknown;
      costPoints: number;
      value: unknown;
      constraints: unknown;
      tierRequired: string | null;
      validityDays: number;
    },
    lang: 'th' | 'en',
    names: ReadonlyMap<string, { th: string; en: string }>,
    blocked: { reason: BlockedReason | null; missingPoints: number; nextAvailableAt: Date | null } | null,
    cancelWindowDays: number,
  ): StoreRewardItem {
    const constraints = this.constraintsOf(i);
    return {
      id: i.publicId,
      code: i.code,
      kind: i.kind,
      name: textOf(i.name, lang) ?? i.code,
      description: textOf(i.description, lang),
      costPoints: i.costPoints,
      valueText: benefitSummary(i.value)[lang],
      conditions: conditionLines({ kind: i.kind, constraints, tierRequired: i.tierRequired }, lang, names),
      tierRequired: i.tierRequired,
      validityDays: i.validityDays,
      canRedeem: blocked ? blocked.reason === null : null,
      blockedReason: blocked?.reason ?? null,
      missingPoints: blocked?.missingPoints ?? 0,
      nextAvailableAt: blocked?.nextAvailableAt ?? null,
      cancelWindowDays,
    };
  }

  /** Balance, tier, held review, the last redemption and open coupons per item (one query each). */
  async customerContext(db: Tx, userId: bigint, itemIds: bigint[], now: Date) {
    const [balance, membership, held, last, open, rules] = await Promise.all([
      this.loyalty.availableBalance(db, userId, now),
      db.loyaltyMembership.findUnique({ where: { userId }, select: { tier: true } }),
      db.pointsEntry.count({
        where: { userId, status: 'pending', meta: { path: ['reason'], equals: HELD_REASON } },
      }),
      db.rewardRedemption.groupBy({
        by: ['itemId'],
        where: { userId, itemId: { in: itemIds }, status: { not: 'cancelled' } },
        _max: { createdAt: true },
      }),
      db.rewardRedemption.groupBy({
        by: ['itemId'],
        where: { userId, itemId: { in: itemIds }, status: 'issued', expiresAt: { gt: now } },
        _count: { _all: true },
      }),
      this.settings.at('loyalty.rewards', { at: now, tx: db }),
    ]);
    return {
      balance,
      tier: membership?.tier ?? 'member',
      held: held > 0,
      last: new Map(last.map((l) => [l.itemId, l._max.createdAt ?? null])),
      open: new Map(open.map((o) => [o.itemId, o._count._all])),
      maxOpenPerItem: rules.value.maxOpenPerItem,
    };
  }

  blocked(
    item: { id: bigint; costPoints: number; tierRequired: string | null; constraints: unknown },
    ctx: Awaited<ReturnType<RewardsService['customerContext']>>,
    now: Date,
  ) {
    return blockedReasonOf({
      balance: ctx.balance,
      tier: ctx.tier,
      costPoints: item.costPoints,
      tierRequired: item.tierRequired,
      constraints: this.constraintsOf(item),
      lastRedeemedAt: ctx.last.get(item.id) ?? null,
      openCount: ctx.open.get(item.id) ?? 0,
      maxOpenPerItem: ctx.maxOpenPerItem,
      held: ctx.held,
      now,
    });
  }

  private blockedError(b: {
    reason: BlockedReason | null;
    missingPoints: number;
    nextAvailableAt: Date | null;
  }) {
    switch (b.reason) {
      case 'insufficient_points':
        return new DomainException('rewards.insufficient_points', {
          params: { missingPoints: b.missingPoints },
        });
      case 'tier':
        return new DomainException('rewards.tier_required');
      case 'frequency':
        return new DomainException('rewards.frequency_limit', {
          params: { nextAvailableAt: b.nextAvailableAt!.toISOString() },
        });
      case 'open_limit':
        return new DomainException('rewards.open_limit');
      default:
        return new DomainException('rewards.account_held');
    }
  }

  private constraintsOf(i: { constraints: unknown }): RewardConstraints {
    return i.constraints ?? {};
  }

  private async productTypeNames(codes: string[]): Promise<Map<string, { th: string; en: string }>> {
    if (codes.length === 0) return new Map();
    const rows = await this.prisma.productType.findMany({
      where: { code: { in: [...new Set(codes)] } },
      select: { code: true, nameTh: true, nameEn: true },
    });
    return new Map(rows.map((r) => [r.code, { th: r.nameTh, en: r.nameEn }]));
  }

  private validate(input: RewardItemInput): void {
    if (!/^[a-z0-9_]{3,40}$/.test(input.code))
      throw new DomainException('validation.failed', {
        errors: [{ path: 'code', code: 'pattern', message: '^[a-z0-9_]{3,40}$' }],
      });
    const errors = itemErrors({
      kind: input.kind,
      value: input.value,
      constraints: input.constraints ?? {},
      costPoints: input.costPoints,
      validityDays: input.validityDays,
      activeFrom: new Date(input.activeFrom),
      activeTo: input.activeTo ? new Date(input.activeTo) : null,
    });
    if (errors.length) throw new DomainException('validation.failed', { errors });
    // The value is a benefit v2 of the backing promotion (D-497): checked with the promotion schemas.
    try {
      assertPromotionShape(promotionConditionsOf(input.constraints ?? {}), input.value, {
        benefitVersion: 2,
      });
    } catch (error) {
      if (error instanceof DomainException)
        throw new DomainException('validation.failed', {
          errors: (error.errors ?? []).map((e) => ({ ...e, path: e.path.replace(/^benefit/, 'value') })),
        });
      throw error;
    }
  }

  /** The hidden system promotion an item's coupons belong to (origin `system`, stack group `reward:<kind>`). */
  private async backingPromotion(
    tx: Tx,
    actor: UserActor,
    input: RewardItemInput,
    systemKey: string,
    status: 'draft' | 'active',
  ) {
    return tx.promotion.create({
      data: {
        entityId: await this.entities.defaultEntityId(),
        systemKey,
        origin: 'system',
        name: `แลกแต้ม — ${input.name.th} (ระบบ)`,
        description: `D-498 reward catalogue item ${input.code}; coupons issued by redemption only`,
        kind: 'coupon',
        priority: 70,
        stacking: 'stackable',
        stackGroup: `reward:${input.kind}`,
        startsAt: new Date(input.activeFrom),
        endsAt: null,
        conditions: promotionConditionsOf(input.constraints ?? {}) as Prisma.InputJsonValue,
        benefit: input.value as Prisma.InputJsonValue,
        benefitSchemaVersion: 2,
        status,
        visibility: 'hidden',
        createdById: actor.userId,
      },
    });
  }

  private async configAudit(
    tx: Tx,
    actor: UserActor,
    publicId: string,
    action: string,
    data: Record<string, unknown>,
  ) {
    await this.audit.record(tx, {
      category: 'config',
      action,
      actor,
      resourceType: 'reward_catalog_item',
      resourcePublicId: publicId,
      data,
    });
  }

  // --- an order cancelled before production gives its reward coupon back (D-505) -----------------------------------

  /**
   * D-505: a catalogue or tier-perk coupon used on an order that is cancelled before production comes back to the
   * customer — `issued` again with the same expiry, the coupon code usable once more. A coupon already past its end
   * cannot be used again: a catalogue redemption is reversed instead (`redeem_reversal` to the unexpired lots, P11R;
   * any lapsed share P12C) and a tier perk just expires. A coupon still carried by a live order of the group stays used.
   */
  @OnDomainEvent('order.cancelled', { consumer: 'rewards.coupon_return' })
  async onOrderCancelled(event: DomainEventEnvelope, tx: Tx, now = new Date()): Promise<void> {
    const order = await tx.order.findUnique({
      where: { publicId: event.aggregateId },
      select: { id: true, publicId: true, productionStartedAt: true },
    });
    if (!order || order.productionStartedAt) return;
    const discounts = await tx.orderDiscount.findMany({
      where: { orderId: order.id, couponCodeId: { not: null } },
      select: { couponCodeId: true },
    });
    const couponIds = [...new Set(discounts.map((d) => d.couponCodeId!))];
    const rows = await tx.rewardRedemption.findMany({
      where: {
        status: 'used',
        OR: [{ usedOrderId: order.id }, ...(couponIds.length ? [{ couponCodeId: { in: couponIds } }] : [])],
      },
      include: { user: { select: { publicId: true } } },
    });
    const actor = systemActor('rewards.coupon_return');
    for (const r of rows) {
      const live = await tx.orderDiscount.count({
        where: { couponCodeId: r.couponCodeId, order: { status: { not: 'cancelled' } } },
      });
      if (live > 0) continue;
      const outcome = couponReturnOf({
        source: r.source,
        expiresAt: r.expiresAt,
        hasRedeemEntry: r.pointsEntryId !== null,
        now,
      });
      if (outcome === 'return') {
        await tx.couponCode.update({
          where: { id: r.couponCodeId },
          data: { status: 'active', usedCount: 0 },
        });
        await tx.rewardRedemption.update({
          where: { id: r.id },
          data: { status: 'issued', usedAt: null, usedOrderId: null },
        });
        await this.events.record(
          tx,
          {
            type: 'reward.coupon_returned',
            aggregateType: 'user',
            aggregateId: r.user.publicId,
            payload: { userId: r.user.publicId, redemptionId: r.publicId, orderId: order.publicId },
          },
          actor,
        );
        continue;
      }
      await tx.couponCode.update({ where: { id: r.couponCodeId }, data: { status: 'disabled' } });
      const restored =
        outcome === 'reverse'
          ? await this.restoreUnexpired(tx, r.pointsEntryId!, now)
          : { points: 0, byLot: new Map() };
      if (restored.points > 0) {
        const redeem = await tx.pointsEntry.findUniqueOrThrow({ where: { id: r.pointsEntryId! } });
        const reversal = await this.writeReversal(tx, r, redeem, restored, actor, 'order_cancelled');
        await tx.rewardRedemption.update({
          where: { id: r.id },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelReason: 'order_cancelled',
            reversalEntryId: reversal.id,
          },
        });
        await this.events.record(
          tx,
          {
            type: 'reward.redemption_cancelled',
            aggregateType: 'user',
            aggregateId: r.user.publicId,
            payload: {
              userId: r.user.publicId,
              redemptionId: r.publicId,
              points: restored.points,
              staff: false,
              orderId: order.publicId,
            },
          },
          actor,
        );
        continue;
      }
      // Nothing can come back (a tier perk, or every lot behind it expired): the redemption expires, P12C as the job.
      await tx.rewardRedemption.update({ where: { id: r.id }, data: { status: 'expired', expiredAt: now } });
      await this.events.record(
        tx,
        {
          type: 'reward.coupon_expired',
          aggregateType: 'user',
          aggregateId: r.user.publicId,
          payload: {
            userId: r.user.publicId,
            redemptionId: r.publicId,
            source: r.source,
            points: r.pointsSpent,
            bahtValue: r.bahtValue.toFixed(2),
          },
        },
        actor,
      );
    }
  }

  /**
   * The `redeem_reversal` of what came back to unexpired lots, its consumptions, P11R (Dr 4930 · Cr 2330) and — for the
   * share whose lots expired meanwhile — `reward.coupon_expired` with `lapsedOnCancel` (P12C).
   */
  private async writeReversal(
    tx: Tx,
    r: { userId: bigint; publicId: string; pointsSpent: number },
    redeem: PointsEntry,
    restored: { points: number; byLot: Map<bigint, number> },
    actor: Actor,
    reason: string | null,
  ) {
    const pointValue = D(redeem.pointValue);
    const reversal = await tx.pointsEntry.create({
      data: {
        userId: r.userId,
        entryType: 'redeem_reversal',
        points: restored.points,
        pointValue: redeem.pointValue,
        pointValueSettingVersionId: redeem.pointValueSettingVersionId,
        bahtValue: formatMoney(pointValue.mul(restored.points)),
        status: 'available',
        reversesEntryId: redeem.id,
        meta: { rewardRedemptionId: r.publicId },
        reason,
        createdById: actor.type === 'user' ? actor.userId : null,
      },
    });
    await this.restoreConsumptions(tx, restored.byLot, reversal.id);
    const user = await tx.user.findUniqueOrThrow({ where: { id: r.userId }, select: { publicId: true } });
    // P11R: Dr 4930 · Cr 2330 for what came back.
    await this.loyalty.record(
      tx,
      r.userId,
      reversal,
      'points.redemption_reversed',
      { points: restored.points, context: 'catalogue', rewardRedemptionId: r.publicId },
      actor,
    );
    const lapsed = r.pointsSpent - restored.points;
    if (lapsed > 0)
      // The share of lots that expired meanwhile never comes back: P12C releases its 4930 to other income.
      await this.events.record(
        tx,
        {
          type: 'reward.coupon_expired',
          aggregateType: 'user',
          aggregateId: user.publicId,
          payload: {
            userId: user.publicId,
            redemptionId: r.publicId,
            points: lapsed,
            bahtValue: formatMoney(pointValue.mul(lapsed)),
            lapsedOnCancel: true,
          },
        },
        actor,
      );
    return reversal;
  }

  /** The redeemed points back to lots that have not expired, most recently consumed first (ADR-0007). */
  private async restoreUnexpired(tx: Tx, redeemEntryId: bigint, now: Date) {
    const taken = await tx.pointsLotConsumption.findMany({
      where: { consumingEntryId: redeemEntryId },
      include: { lot: { select: { expiresAt: true } } },
      orderBy: { id: 'desc' },
    });
    const byLot = new Map<bigint, number>();
    for (const c of taken)
      if (c.points > 0 && c.lot.expiresAt > now) byLot.set(c.lotId, (byLot.get(c.lotId) ?? 0) + c.points);
    return { points: [...byLot.values()].reduce((a, p) => a + p, 0), byLot };
  }

  private async restoreConsumptions(tx: Tx, byLot: Map<bigint, number>, reversalEntryId: bigint) {
    for (const [lotId, points] of byLot) {
      await tx.pointsLot.update({ where: { id: lotId }, data: { remaining: { increment: points } } });
      await tx.pointsLotConsumption.create({
        data: { lotId, consumingEntryId: reversalEntryId, points: -points },
      });
    }
  }
}
