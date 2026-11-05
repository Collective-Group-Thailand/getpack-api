import { systemActor, type UserActor } from '@common/context/actor';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { AppConfig } from '@config/app-config';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type PointsEntry, type PointsEntryType, type User } from '@generated/prisma/client';
import { Injectable, Optional } from '@nestjs/common';
import { ApprovalsService } from '@platform/approvals/approvals.service';
import { AuditService } from '@platform/audit/audit.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { RealtimePublisher } from '@platform/realtime/realtime.publisher';
import { SettingsService } from '@platform/settings/settings.service';

import {
  ACTIVITY_EVENTS,
  ACTIVITY_RULES,
  type ActivityRule,
  bahtFor,
  bahtKeyOf,
  buildChecklist,
  CAPPED_BONUS_REASONS,
  CAPPED_ENTRY_TYPES,
  ENGAGEMENT_RULES,
  HELD_REASON,
  holdApplies,
  IDENTITY_PROVIDERS,
  monthsAfter,
  type RewardProvider,
  rulesFor,
  taskCodeOf,
} from './activity-rewards';
import { CompanyClaimsService, type CompanyStamp } from './company-claims';
import { addMonths, LoyaltyService } from './loyalty.service';
import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { activityCapCheck, pointsForBaht } from './points-math';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const DAY_MS = 86_400_000;
/** D-477 Marketing review of a held reward (same role and approvals inbox as `referral_review`, D-136). */
export const REWARD_REVIEW_POLICY = 'loyalty_reward_review';
const SUBJECT = 'points_entry';

export type ActivityOutcome =
  | { outcome: 'credited' | 'held' | 'pending'; entry: PointsEntry }
  | {
      outcome: 'skipped';
      reason:
        'not_customer' | 'zero_reward' | 'already_earned' | 'filtered' | 'company_claimed' | 'out_of_cohort';
    }
  | { outcome: 'refused_cap'; points: number; remainingPoints: number };

/** What a reward is linked to and how it is written (P2: review links, bonuses, pending and short-lived lots). */
export interface EarnOptions {
  /** The review an `earn_review` / `earn_review_photo` is for; the order of a first-order bonus. */
  links?: { reviewId?: bigint | null; orderId?: bigint | null; orderGroupId?: bigint | null };
  /** `points_ledger.meta` (survey instance, bonus reason and cycle). */
  meta?: Record<string, unknown>;
  /** The baht value when it is not a `loyalty.activity_rewards` key (lifecycle bonuses). */
  baht?: string;
  /** Whether the D-477 hold applies; by default as `holdApplies` says. */
  hold?: boolean;
  /** The lot's expiry instead of `loyalty.points_expiry` (the win-back lot, D-493). */
  expiresAt?: Date;
  /** Written pending until then and credited by the hourly job (the first-order bonus, D-493). */
  pendingUntil?: Date;
}

function customerActor(user: Pick<User, 'id' | 'publicId'>): UserActor {
  return { type: 'user', userId: user.id, publicId: user.publicId, audience: 'customer', scopes: [] };
}

/**
 * Onboarding activity rewards (D-475…D-477, P1). One generic handler, `onActivity`, runs the rules map of
 * `activity-rewards.ts` for every subscribed event: it finds the customer the event is about, applies the rule's
 * filter, refuses a repeat (once per account, or per provider for identity links), refuses a reward that would take
 * the account over the 12-month activity cap (D-476, audited), holds a reward whose phone or tax ID matches another
 * account for Marketing (D-477, `loyalty_reward_review`), and otherwise credits it at once through the lot + P10 path
 * of `LoyaltyService.reward`. Approving a held reward credits it; rejecting reverses it.
 */
@Injectable()
export class ActivityRewardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyService,
    private readonly settings: SettingsService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly config: AppConfig,
    @Optional() private readonly rollout?: LoyaltyRolloutService,
    @Optional() private readonly claims?: CompanyClaimsService,
  ) {}

  // --- subscribers --------------------------------------------------------------------------------------

  /** Every P1 onboarding event except identity links (`onIdentityLinked`). */
  @OnDomainEvent(ACTIVITY_EVENTS, { consumer: 'loyalty.activity' })
  async onActivityEvent(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    for (const rule of rulesFor(event.type)) await this.onActivity(tx, rule, event);
  }

  /**
   * Identity-link rewards (D-135 → D-475): LINE, Google and Apple once each (`earn_identity_link`, meta.provider), and
   * the LINE OA friend reward for a LINE user who followed the OA before linking. Keeps the consumer name of the
   * pre-P1 LINE-only handler, so events it already handled are not processed again.
   */
  @OnDomainEvent('customer.identity_linked', { consumer: 'loyalty.line_link' })
  async onIdentityLinked(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    for (const rule of rulesFor(event.type)) await this.onActivity(tx, rule, event);
  }

  /** Marketing's decision on a held reward (D-477): approve credits it, anything else reverses it. */
  @OnDomainEvent(['approval.approved', 'approval.rejected', 'approval.withdrawn', 'approval.expired'], {
    consumer: 'loyalty.reward_review',
  })
  async onReviewOutcome(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    if (event.payload['policyKey'] !== REWARD_REVIEW_POLICY) return;
    const request = await tx.approvalRequest.findUnique({ where: { publicId: event.aggregateId } });
    if (!request || request.subjectType !== SUBJECT) return;
    const entry = await tx.pointsEntry.findUnique({ where: { id: request.subjectId } });
    if (!entry || entry.status !== 'pending') return;
    if (event.type === 'approval.approved') await this.creditHeld(tx, entry, new Date());
    else await this.rejectHeld(tx, entry, event.type);
  }

  /**
   * Realtime `loyalty.points_awarded` on the customer's channel (contract §6: type + id only; the web refetches): every
   * activity reward and bonus (P1 checklist rewards, P2 engagement rewards, first-order and win-back bonuses), never an
   * order or referral earning.
   */
  @OnDomainEvent(['points.issued', 'points.reward_held'], { consumer: 'loyalty.points_awarded' })
  async onAwarded(event: DomainEventEnvelope): Promise<void> {
    const entryType = event.payload['entryType'] as PointsEntryType | undefined;
    if (!entryType || !CAPPED_ENTRY_TYPES.includes(entryType)) return;
    await this.realtime.publish(`user:${event.aggregateId}`, {
      type: 'loyalty.points_awarded',
      id: String(event.payload['entryId']),
    });
  }

  /** D-490 first sample: the first paid sample of the account delivered earns `firstSampleBaht` once. */
  @OnDomainEvent('sample.delivered', { consumer: 'loyalty.first_sample' })
  async onSampleDelivered(event: DomainEventEnvelope, tx: Tx): Promise<ActivityOutcome> {
    const sample = await tx.sample.findUnique({
      where: { publicId: event.aggregateId },
      select: { customerUserId: true, paidAt: true, sellGrossAmount: true },
    });
    // A free sample (never paid) does not earn it (API-CHANGES-P2.md: "first paid sample").
    if (!sample || sample.paidAt === null) return { outcome: 'skipped', reason: 'filtered' };
    return this.earnFor(tx, sample.customerUserId, 'earn_first_sample');
  }

  /**
   * D-491 a completed survey earns `surveyBaht` once per instance (DB index on meta.surveyInstanceId too); called by
   * `store.surveys.submit` in its transaction, so the response carries the points written.
   */
  async earnSurvey(tx: Tx, instancePublicId: string): Promise<ActivityOutcome> {
    const instance = await tx.surveyInstance.findUnique({
      where: { publicId: instancePublicId },
      include: { template: { select: { rewardEnabled: true } } },
    });
    if (!instance || instance.status !== 'completed' || !instance.template.rewardEnabled)
      return { outcome: 'skipped', reason: 'filtered' };
    return this.earnFor(tx, instance.userId, 'earn_survey', {
      meta: { surveyInstanceId: instance.publicId },
    });
  }

  /** One reward for a customer by id (P2 handlers): skipped for accounts that are not active customers. */
  async earnFor(
    tx: Tx,
    userId: bigint,
    entryType: PointsEntryType,
    opts: EarnOptions = {},
    now = new Date(),
  ): Promise<ActivityOutcome> {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.kind !== 'customer' || user.anonymisedAt || user.status !== 'active')
      return { outcome: 'skipped', reason: 'not_customer' };
    return this.earn(tx, user, entryType, null, now, opts);
  }

  /**
   * The points a reward of this type would give now (0 when the setting gives none or the cap has no room for it):
   * what `rewardPoints` shows on a survey, the data refresh and the showcase consent before they are earned.
   */
  async previewPoints(db: Tx, userId: bigint, entryType: PointsEntryType, now = new Date()): Promise<number> {
    const [rewards, value, cap] = await Promise.all([
      this.settings.at('loyalty.activity_rewards', { at: now, tx: db }),
      this.settings.at('loyalty.point_value', { at: now, tx: db }),
      this.settings.at('loyalty.activity_cap', { at: now, tx: db }),
    ]);
    const key = bahtKeyOf(entryType);
    if (!key) return 0;
    const points = pointsForBaht(bahtFor(rewards.value, key), String(value.value));
    if (points <= 0) return 0;
    const capPoints = pointsForBaht(cap.value.bahtPer12m, String(value.value));
    return activityCapCheck(await this.capUsed(db, userId, now), points, capPoints).allowed ? points : 0;
  }

  // --- the generic handler ------------------------------------------------------------------------------

  async onActivity(
    tx: Tx,
    rule: ActivityRule,
    event: DomainEventEnvelope,
    now = new Date(),
  ): Promise<ActivityOutcome> {
    const target = await this.resolve(tx, rule, event);
    if (!target) return { outcome: 'skipped', reason: 'filtered' };
    const user = await tx.user.findUnique({ where: { id: target.userId } });
    if (!user || user.kind !== 'customer' || user.anonymisedAt || user.status !== 'active')
      return { outcome: 'skipped', reason: 'not_customer' };
    return this.earn(tx, user, rule.entryType, target.provider ?? null, now);
  }

  /**
   * Writes one activity reward for a customer, if they have not earned it: credited, held (D-477) or refused over
   * the cap (D-476). `provider` is the identity provider of an identity-link reward.
   */
  async earn(
    tx: Tx,
    user: User,
    entryType: PointsEntryType,
    provider: RewardProvider | null,
    now = new Date(),
    opts: EarnOptions = {},
  ): Promise<ActivityOutcome> {
    if (await this.alreadyEarned(tx, user.id, entryType, provider, opts, now))
      return { outcome: 'skipped', reason: 'already_earned' };
    // D-510: outside the rollout cohort only the pre-P1 baseline rewards are written (audited otherwise).
    if (this.rollout && !(await this.rollout.allowsReward(tx, user, entryType, provider)))
      return { outcome: 'skipped', reason: 'out_of_cohort' };
    // D-508: a one-off reward counts once per verified company too (never names the colleague who claimed it).
    const claim = this.claims
      ? await this.claims.check(tx, user, entryType, { ...(provider ? { provider } : {}), ...opts.meta })
      : { skip: false as const, stamp: null };
    if (claim.skip) return { outcome: 'skipped', reason: 'company_claimed' };
    const [rewards, value, cap] = await Promise.all([
      this.settings.at('loyalty.activity_rewards', { at: now, tx }),
      this.settings.at('loyalty.point_value', { at: now, tx }),
      this.settings.at('loyalty.activity_cap', { at: now, tx }),
    ]);
    const baht = opts.baht ?? bahtFor(rewards.value, rulesKey(entryType));
    const points = pointsForBaht(baht, String(value.value));
    if (points <= 0) return { outcome: 'skipped', reason: 'zero_reward' };

    const capPoints = pointsForBaht(cap.value.bahtPer12m, String(value.value));
    const used = await this.capUsed(tx, user.id, now);
    const check = activityCapCheck(used, points, capPoints);
    const meta: Record<string, unknown> = { ...(provider ? { provider } : {}), ...opts.meta };
    if (!check.allowed) {
      // D-476: refused whole, with an audit note (never split, never over the cap).
      await this.audit.record(tx, {
        category: 'finance',
        action: 'loyalty.activity_reward_refused',
        outcome: 'denied',
        actor: systemActor('loyalty.activity'),
        resourceType: 'user',
        resourcePublicId: user.publicId,
        data: {
          entryType,
          ...meta,
          points,
          usedPoints: used,
          capPoints,
          remainingPoints: check.remainingPoints,
          capSettingVersionId: String(cap.versionId),
          reason: 'activity_cap_12m',
        },
      });
      return { outcome: 'refused_cap', points, remainingPoints: check.remainingPoints };
    }

    if (opts.hold ?? holdApplies(entryType)) {
      const matches = await this.duplicateIdentity(tx, user.id);
      if (matches.length > 0)
        return {
          outcome: 'held',
          entry: await this.hold(tx, user, entryType, points, value, meta, matches, opts, claim.stamp),
        };
    }

    const links = {
      meta,
      reviewId: opts.links?.reviewId ?? null,
      orderId: opts.links?.orderId ?? null,
      orderGroupId: opts.links?.orderGroupId ?? null,
      expiresAt: opts.expiresAt ?? null,
      company: claim.stamp,
    };
    if (opts.pendingUntil) {
      const entry = await this.loyalty.rewardPending(
        tx,
        user.id,
        entryType,
        baht,
        links,
        opts.pendingUntil,
        systemActor('loyalty.activity'),
        now,
      );
      return entry ? { outcome: 'pending', entry } : { outcome: 'skipped', reason: 'zero_reward' };
    }
    const entry = await this.loyalty.reward(
      tx,
      user.id,
      entryType,
      baht,
      links,
      systemActor('loyalty.activity'),
      now,
    );
    if (!entry) return { outcome: 'skipped', reason: 'zero_reward' };
    return { outcome: 'credited', entry };
  }

  // --- the checklist ------------------------------------------------------------------------------------

  /** `store.loyalty.tasks` (API-CHANGES-P1.md): derived from settings and the ledger, no table of its own. */
  async tasks(userId: bigint, now = new Date()) {
    const [rewards, value, cap, refresh, entries, used] = await Promise.all([
      this.settings.at('loyalty.activity_rewards', { at: now }),
      this.settings.at('loyalty.point_value', { at: now }),
      this.settings.at('loyalty.activity_cap', { at: now }),
      this.settings.at('loyalty.data_refresh', { at: now }),
      this.prisma.pointsEntry.findMany({
        where: {
          userId,
          entryType: {
            in: [
              'earn_signup',
              'earn_line_link',
              ...ACTIVITY_ENTRY_TYPES,
              'earn_data_refresh',
              'earn_showcase_consent',
              'earn_first_sample',
            ],
          },
        },
        select: { entryType: true, status: true, points: true, meta: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.capUsed(this.prisma, userId, now),
    ]);
    // D-508: tasks a colleague of a verified company already earned for it.
    const claimed = new Set(
      (this.claims ? await this.claims.claimedTypes(this.prisma, userId) : [])
        .map((c) => taskCodeOf(c.entryType as PointsEntryType, c.provider))
        .filter((c): c is NonNullable<typeof c> => c !== null),
    );
    const pointValue = String(value.value);
    const checklist = buildChecklist({
      rewards: rewards.value,
      pointValue,
      entries,
      capPoints: pointsForBaht(cap.value.bahtPer12m, pointValue),
      capUsedPoints: used,
      lineOaConfigured: Boolean(this.config.get('LINE_MESSAGING_CHANNEL_SECRET')),
      dataRefreshMonths: refresh.value.monthsBetween,
      claimedByCompany: claimed,
      now,
    });
    return { ...checklist, pointValue: D(pointValue).toFixed(2) };
  }

  // --- held rewards (D-477) -----------------------------------------------------------------------------

  private async hold(
    tx: Tx,
    user: User,
    entryType: PointsEntryType,
    points: number,
    value: { value: unknown; versionId: bigint },
    meta: Record<string, unknown>,
    matches: string[],
    opts: EarnOptions = {},
    company: CompanyStamp | null = null,
  ): Promise<PointsEntry> {
    const pointValue = String(value.value);
    const bahtValue = formatMoney(D(points).mul(pointValue));
    const entry = await tx.pointsEntry.create({
      data: {
        userId: user.id,
        entryType,
        points,
        pointValue: D(pointValue).toFixed(6),
        pointValueSettingVersionId: value.versionId,
        bahtValue,
        reviewId: opts.links?.reviewId ?? null,
        orderId: opts.links?.orderId ?? null,
        // No credit date: the hourly credit job never picks it up (ck_points_ledger__pending).
        status: 'pending',
        meta: { ...meta, reason: HELD_REASON, matches },
        ...(company && { companyId: company.companyId, companyTaxId: company.companyTaxId }),
      },
    });
    const flags = matches.map((m) => `duplicate_${m}`).sort();
    await this.approvals.create(tx, {
      policyKey: REWARD_REVIEW_POLICY,
      subject: { type: SUBJECT, id: entry.id, publicId: entry.publicId },
      requester: customerActor(user),
      amount: bahtValue,
      flags,
      // Staff only (approvals.read): the customer never learns which account matched.
      payload: {
        entryId: entry.publicId,
        customerId: user.publicId,
        entryType,
        ...meta,
        points,
        bahtValue,
        flags,
        matchedCustomerIds: await this.matchedCustomers(tx, user.id),
      },
    });
    // The customer's activity shows the reward as waiting ("รอตรวจสอบ"), with no reason.
    await this.loyalty.record(
      tx,
      user.id,
      entry,
      'points.reward_held',
      { entryType, points },
      systemActor('loyalty.activity'),
    );
    return entry;
  }

  private async creditHeld(tx: Tx, entry: PointsEntry, now: Date): Promise<void> {
    const expiry = await this.settings.at('loyalty.points_expiry', { at: now, tx });
    const expiresAt = addMonths(now, expiry.value.monthsPerEarning);
    const credited = await tx.pointsEntry.update({
      where: { id: entry.id },
      data: { status: 'available', availableAt: now, expiresAt },
    });
    await tx.pointsLot.create({
      data: {
        earnEntryId: entry.id,
        userId: entry.userId,
        points: entry.points,
        remaining: entry.points,
        expiresAt,
      },
    });
    await this.loyalty.issued(tx, credited, entry.points, systemActor('loyalty.reward_review'));
  }

  private async rejectHeld(tx: Tx, entry: PointsEntry, outcome: string): Promise<void> {
    const reversed = await tx.pointsEntry.update({ where: { id: entry.id }, data: { status: 'reversed' } });
    // A pending reward never had a liability (P10 only posts on `points.issued`), so nothing is posted.
    await this.loyalty.record(
      tx,
      entry.userId,
      reversed,
      'points.earning_cancelled',
      { points: entry.points, entryType: entry.entryType, review: outcome },
      systemActor('loyalty.reward_review'),
    );
  }

  // --- queries ------------------------------------------------------------------------------------------

  /** Who the event is about, after the rule's filter; null when the event does not earn this reward. */
  private async resolve(
    tx: Tx,
    rule: ActivityRule,
    event: DomainEventEnvelope,
  ): Promise<{ userId: bigint; provider?: RewardProvider } | null> {
    const byPublicId = async (publicId: unknown) =>
      typeof publicId === 'string'
        ? ((await tx.user.findUnique({ where: { publicId }, select: { id: true } }))?.id ?? null)
        : null;
    const actorUser = event.actor.type === 'user' && event.actor.userId ? BigInt(event.actor.userId) : null;
    switch (rule.entryType) {
      case 'earn_identity_link': {
        const provider = IDENTITY_PROVIDERS[event.payload['provider'] as keyof typeof IDENTITY_PROVIDERS];
        const userId = provider ? await byPublicId(event.aggregateId) : null;
        return userId ? { userId, provider } : null;
      }
      case 'earn_line_oa_friend': {
        if (!this.config.get('LINE_MESSAGING_CHANNEL_SECRET')) return null;
        const userId = await byPublicId(event.aggregateId);
        if (!userId) return null;
        if (event.type === 'customer.line_oa_followed') return { userId };
        // Linked LINE after following the OA: the OA account of one of their LINE ids is a friend.
        if (event.payload['provider'] !== 'line') return null;
        const ids = await tx.userIdentity.findMany({
          where: { userId, provider: 'line', unlinkedAt: null },
          select: { providerSubject: true },
        });
        const friend = await tx.lineAccount.count({
          where: { lineUserId: { in: ids.map((i) => i.providerSubject) }, friendStatus: 'followed' },
        });
        return friend > 0 ? { userId } : null;
      }
      case 'earn_brand_kit':
        // The member who created the first brand kit or brand asset of their company (studio / company assets).
        return actorUser ? { userId: actorUser } : null;
      case 'earn_first_design': {
        const design = await tx.designDocument.findUnique({
          where: { publicId: event.aggregateId },
          select: { ownerUserId: true, _count: { select: { versions: true } } },
        });
        // A design counts once it has a saved version (an empty `design.created` does not).
        return design && design._count.versions > 0 ? { userId: design.ownerUserId } : null;
      }
      case 'earn_team_invite': {
        // The inviter earns it when a distinct, phone-verified customer accepts their invitation.
        const company = await tx.company.findUnique({
          where: { publicId: event.aggregateId },
          select: { id: true },
        });
        const joined = await byPublicId(event.payload['userId']);
        if (!company || !joined) return null;
        const member = await tx.companyMember.findUnique({
          where: { companyId_userId: { companyId: company.id, userId: joined } },
          include: { user: { select: { phoneVerifiedAt: true } } },
        });
        if (!member?.invitedById || member.invitedById === joined || !member.user.phoneVerifiedAt)
          return null;
        return { userId: member.invitedById };
      }
      default: {
        const userId = await byPublicId(event.aggregateId);
        return userId ? { userId } : null;
      }
    }
  }

  private async alreadyEarned(
    tx: Tx,
    userId: bigint,
    entryType: PointsEntryType,
    provider: RewardProvider | null,
    opts: EarnOptions = {},
    now = new Date(),
  ): Promise<boolean> {
    switch (entryType) {
      case 'earn_review':
      case 'earn_review_photo':
        // Once per review (ux_points_ledger__review_reward / __review_photo_reward).
        return (
          (await tx.pointsEntry.findFirst({
            where: { entryType, reviewId: opts.links?.reviewId ?? -1n },
            select: { id: true },
          })) !== null
        );
      case 'earn_survey':
        return (
          (await tx.pointsEntry.findFirst({
            where: {
              entryType,
              meta: { path: ['surveyInstanceId'], equals: metaText(opts.meta, 'surveyInstanceId') },
            },
            select: { id: true },
          })) !== null
        );
      case 'earn_data_refresh': {
        // At most once per `monthsBetween` (a rejected held one does not count).
        const refresh = await this.settings.at('loyalty.data_refresh', { at: now, tx });
        return (
          (await tx.pointsEntry.findFirst({
            where: {
              userId,
              entryType,
              status: { not: 'reversed' },
              createdAt: { gt: monthsAfter(now, -refresh.value.monthsBetween) },
            },
            select: { id: true },
          })) !== null
        );
      }
      case 'earn_bonus': {
        // One first-order bonus per account; one win-back per cycle (the worker also keeps 180 days between them).
        const reason = metaText(opts.meta, 'reason');
        const rows = await tx.pointsEntry.findMany({
          where: { userId, entryType, meta: { path: ['reason'], equals: reason } },
          select: { meta: true },
        });
        if (reason !== 'winback') return rows.length > 0;
        return rows.some((r) => (r.meta as { cycle?: unknown } | null)?.cycle === opts.meta?.['cycle']);
      }
      default:
        break;
    }
    const any = await tx.pointsEntry.findFirst({
      where: {
        userId,
        entryType,
        ...(provider && { meta: { path: ['provider'], equals: provider } }),
      },
      select: { id: true },
    });
    if (any) return true;
    // The LINE link reward written before P1 (`earn_line_link`) is the same reward.
    if (entryType === 'earn_identity_link' && provider === 'line')
      return (await tx.pointsEntry.count({ where: { userId, entryType: 'earn_line_link' } })) > 0;
    return false;
  }

  /**
   * D-476: activity + capped bonus points written in the last 365 days (held and pending ones included, reversed ones
   * not). Bonuses count for the `first_order` and `winback` reasons only (D-495: a promotion's bonus points and the
   * order multipliers are order-linked and never counted).
   */
  async capUsed(db: Tx, userId: bigint, now: Date): Promise<number> {
    const r = await db.pointsEntry.aggregate({
      where: {
        userId,
        OR: [
          { entryType: { in: CAPPED_ENTRY_TYPES.filter((t) => t !== 'earn_bonus') } },
          ...CAPPED_BONUS_REASONS.map((reason) => ({
            entryType: 'earn_bonus' as const,
            meta: { path: ['reason'], equals: reason },
          })),
        ],
        status: { in: ['pending', 'available', 'expired'] },
        createdAt: { gt: new Date(now.getTime() - 365 * DAY_MS), lte: now },
      },
      _sum: { points: true },
    });
    return r._sum.points ?? 0;
  }

  /**
   * D-477 (the D-136 matcher): `phone` when the customer's phone is another live account's, or a phone fingerprint is
   * shared with another account; `tax_id` when one of their tax IDs is on another account's live tax profile.
   */
  async duplicateIdentity(tx: Tx, userId: bigint): Promise<string[]> {
    const rows = await tx.$queryRaw<{ kind: string }[]>`
      SELECT 'phone' AS kind
       WHERE EXISTS (
               SELECT 1 FROM users me JOIN users other ON other.phone = me.phone AND other.id <> me.id
                WHERE me.id = ${userId} AND me.phone IS NOT NULL AND other.anonymised_at IS NULL)
          OR EXISTS (
               SELECT 1 FROM identity_fingerprints mine
                 JOIN identity_fingerprints other
                   ON other.kind = mine.kind AND other.value_hash = mine.value_hash AND other.user_id <> mine.user_id
                WHERE mine.user_id = ${userId} AND mine.kind = 'phone')
      UNION ALL
      SELECT 'tax_id' AS kind
       WHERE EXISTS (
               SELECT 1 FROM tax_profiles mine JOIN tax_profiles other
                   ON other.tax_id = mine.tax_id AND other.user_id <> mine.user_id
                WHERE mine.user_id = ${userId} AND mine.deleted_at IS NULL AND other.deleted_at IS NULL)`;
    return rows.map((r) => r.kind);
  }

  /** The other accounts behind a match, for Marketing's review only. */
  private async matchedCustomers(tx: Tx, userId: bigint): Promise<string[]> {
    const rows = await tx.$queryRaw<{ public_id: string }[]>`
      SELECT DISTINCT u.public_id::text AS public_id FROM users u
       WHERE u.id <> ${userId} AND u.anonymised_at IS NULL AND (
             u.phone = (SELECT phone FROM users WHERE id = ${userId})
          OR u.id IN (SELECT other.user_id FROM identity_fingerprints mine JOIN identity_fingerprints other
                        ON other.kind = mine.kind AND other.value_hash = mine.value_hash
                     WHERE mine.user_id = ${userId} AND mine.kind = 'phone')
          OR u.id IN (SELECT other.user_id FROM tax_profiles mine JOIN tax_profiles other ON other.tax_id = mine.tax_id
                     WHERE mine.user_id = ${userId} AND mine.deleted_at IS NULL AND other.deleted_at IS NULL))
       LIMIT 20`;
    return rows.map((r) => r.public_id);
  }
}

const ACTIVITY_ENTRY_TYPES: PointsEntryType[] = ACTIVITY_RULES.map((r) => r.entryType);

function rulesKey(entryType: PointsEntryType) {
  const key = bahtKeyOf(entryType);
  if (!key) throw new Error(`no activity reward rule for ${entryType} (give opts.baht)`);
  return key;
}

/** Engagement entry types (P2) that the checklist does not list but that are still activity rewards. */
export const ENGAGEMENT_ENTRY_TYPES: PointsEntryType[] = ENGAGEMENT_RULES.map((r) => r.entryType);

/** A string meta value of an earning (ids and reasons are strings); '' when absent or not a string. */
function metaText(meta: Record<string, unknown> | undefined, key: string): string {
  const v = meta?.[key];
  return typeof v === 'string' ? v : '';
}
