import { systemActor } from '@common/context/actor';
import { PrismaService, type Tx } from '@database/prisma.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { RealtimePublisher } from '@platform/realtime/realtime.publisher';
import { SettingsService } from '@platform/settings/settings.service';

import { LoyaltySurfacesService } from './loyalty-surfaces.service';
import { bangkokQuarter, endOfBangkokQuarter, TIER_ORDER } from './rewards';
import { RewardsService } from './rewards.service';
import { hasPrioritySupport, hasProductionSlot, perksOfTier, perksToGrant } from './tier-perks';

export interface PerkView {
  code: string;
  status: 'active' | 'granted' | 'used' | 'next_quarter';
  period: string | null;
  redemptionId: string | null;
  couponExpiresAt: Date | null;
}

/**
 * Tier perks (D-500): quarterly coupons through `tier_perk_grants` (one per user × tier × quarter × perk), granted by
 * `loyalty.recalculate_tiers` at the first run of a quarter and on an upgrade when `grantOnUpgrade`; the coupon is a
 * free (0-point) redemption of the catalogue item of the same code, valid to the end of the quarter. Standing perks:
 * free shipping on every order (system promotion `tier.free_shipping`), priority support (the CS inbox tag) and the
 * Platinum production slot (`orders.priority_production`, a planner flag — never a date promise).
 */
@Injectable()
export class TierPerksService {
  private readonly logger = new Logger(TierPerksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rewards: RewardsService,
    private readonly events: DomainEvents,
    private readonly realtime: RealtimePublisher,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
  ) {}

  /** Called inside `recalculateTiers`' transaction for each customer evaluated. Idempotent. */
  async grantFor(tx: Tx, userId: bigint, tier: string, changedThisRun: boolean, now: Date): Promise<number> {
    // D-509 / D-510: no new perk coupons while the surface is off or outside the cohort (issued ones stay).
    if (this.surfaces && !(await this.surfaces.openFor(userId, 'tierPerks', tx))) return 0;
    const setting = (await this.settings.at('loyalty.tier_perks', { at: now, tx })).value;
    const period = bangkokQuarter(now);
    const tierKey = tier as (typeof TIER_ORDER)[number];
    const existing = await tx.tierPerkGrant.findMany({
      where: { userId, tier: tierKey, period },
      select: { perkCode: true },
    });
    const due = perksToGrant({
      setting,
      tier,
      changedThisRun,
      alreadyGranted: new Set(existing.map((g) => g.perkCode)),
    });
    let granted = 0;
    for (const perk of due) {
      const item = await tx.rewardCatalogItem.findUnique({ where: { code: perk.item } });
      if (!item) {
        this.logger.warn(`tier perk ${perk.code}: no catalogue item "${perk.item}" — not granted`);
        continue;
      }
      // ON CONFLICT DO NOTHING: a concurrent run never grants twice (the unique key is the idempotency key).
      const { count } = await tx.tierPerkGrant.createMany({
        data: [{ userId, tier: tierKey, period, perkCode: perk.code, grantedAt: now }],
        skipDuplicates: true,
      });
      if (count === 0) continue;
      const grant = await tx.tierPerkGrant.findUniqueOrThrow({
        where: { userId_tier_period_perkCode: { userId, tier: tierKey, period, perkCode: perk.code } },
      });
      let first: string | null = null;
      for (let i = 0; i < perk.qty; i += 1) {
        const r = await this.rewards.issueCoupon(tx, {
          userId,
          item,
          source: 'tier_perk',
          pointsSpent: 0,
          bahtValue: '0.00',
          pointsEntryId: null,
          cancellableUntil: null,
          expiresAt: endOfBangkokQuarter(now),
          perkPeriod: period,
          actor: systemActor('loyalty.tier_perks'),
          now,
        });
        if (i === 0) {
          first = r.publicId;
          await tx.tierPerkGrant.update({ where: { id: grant.id }, data: { redemptionId: r.id } });
        }
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
      await this.events.record(
        tx,
        {
          type: 'loyalty.perk_granted',
          aggregateType: 'user',
          aggregateId: user.publicId,
          payload: {
            userId: user.publicId,
            redemptionId: first,
            perkCode: perk.code,
            tier,
            period,
            qty: perk.qty,
            expiresAt: endOfBangkokQuarter(now).toISOString(),
          },
        },
        systemActor('loyalty.tier_perks'),
      );
      granted += 1;
    }
    return granted;
  }

  @OnDomainEvent('loyalty.perk_granted', { consumer: 'loyalty.perk_realtime' })
  async onGranted(event: DomainEventEnvelope): Promise<void> {
    const userId = event.payload['userId'];
    const id = event.payload['redemptionId'];
    if (typeof userId !== 'string' || typeof id !== 'string') return;
    await this.realtime.publish(`user:${userId}`, { type: 'loyalty.perk_granted', id });
  }

  /** D-500: a Platinum customer's new order gets the priority production slot (planner flag only). */
  @OnDomainEvent('order.placed', { consumer: 'loyalty.platinum_slot' })
  async onOrderPlaced(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    const order = await tx.order.findUnique({
      where: { publicId: event.aggregateId },
      select: { id: true, publicId: true, customerUserId: true, priorityProduction: true },
    });
    if (!order || order.priorityProduction) return;
    const membership = await tx.loyaltyMembership.findUnique({ where: { userId: order.customerUserId } });
    if (!membership) return;
    const setting = (await this.settings.at('loyalty.tier_perks', { tx })).value;
    if (!hasProductionSlot(setting, membership.tier)) return;
    await tx.order.update({
      where: { id: order.id },
      data: { priorityProduction: true, priorityReason: 'platinum_slot' },
    });
    await this.events.record(
      tx,
      {
        type: 'order.priority_production_set',
        aggregateType: 'order',
        aggregateId: order.publicId,
        payload: { orderId: order.publicId, reason: 'platinum_slot' },
      },
      systemActor('loyalty.platinum_slot'),
    );
  }

  /** Whether a customer's conversations carry the priority-support tag (D-500). */
  async prioritySupport(userId: bigint | null): Promise<boolean> {
    if (userId === null) return false;
    const membership = await this.prisma.loyaltyMembership.findUnique({
      where: { userId },
      select: { tier: true },
    });
    if (!membership) return false;
    const setting = (await this.settings.at('loyalty.tier_perks')).value;
    return hasPrioritySupport(setting, membership.tier);
  }

  /** `store.loyalty.get` perks of my tier and of the next tier (codes only; copy is the web's). */
  async view(userId: bigint, tier: string, nextTier: string | null, now = new Date()) {
    const setting = (await this.settings.at('loyalty.tier_perks', { at: now })).value;
    const period = bangkokQuarter(now);
    const grants = await this.prisma.tierPerkGrant.findMany({
      where: { userId, tier: tier as (typeof TIER_ORDER)[number], period },
      include: { redemption: { select: { publicId: true, status: true, expiresAt: true } } },
    });
    const byCode = new Map(grants.map((g) => [g.perkCode, g]));
    const perks: PerkView[] = perksOfTier(setting, tier).map((p) => {
      if (p.item === null)
        return { code: p.code, status: 'active', period: null, redemptionId: null, couponExpiresAt: null };
      const g = byCode.get(p.code);
      if (!g)
        return {
          code: p.code,
          status: 'next_quarter',
          period: null,
          redemptionId: null,
          couponExpiresAt: null,
        };
      return {
        code: p.code,
        status: g.redemption?.status === 'used' ? 'used' : 'granted',
        period,
        redemptionId: g.redemption?.publicId ?? null,
        couponExpiresAt: g.redemption?.expiresAt ?? null,
      };
    });
    const nextTierPerks = nextTier ? perksOfTier(setting, nextTier).map((p) => p.code) : [];
    return { perks, nextTierPerks };
  }
}
