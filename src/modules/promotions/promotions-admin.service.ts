import { randomBytes, randomUUID } from 'node:crypto';

import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { assertIfMatch, etagOf } from '@common/etag/etag';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { bangkokDate, toBangkokIso } from '@common/time/bangkok';
import { AppConfig } from '@config/app-config';
import { PrismaService, type Tx } from '@database/prisma.service';
import {
  type Campaign,
  type CampaignStatus,
  type CouponKind,
  Prisma,
  type Promotion,
  type PromotionStatus,
} from '@generated/prisma/client';
import { OBJECT_STORAGE, type ObjectStorage } from '@integrations/s3/object-storage.port';
import { FINISH_KINDS } from '@modules/catalog/materials/materials.dto';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { ProgrammeBudgetService } from '@modules/loyalty/programme-budget.service';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { AuditService } from '@platform/audit/audit.service';
import { csvCell } from '@platform/audit/audit-query.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { EntitiesService } from '@platform/entities/entities.service';
import { SettingsService } from '@platform/settings/settings.service';
import { Ajv } from 'ajv';

import { agentPerformance, linkCookieDays } from './agent-performance';
import { type Audience, AUDIENCE_TIERS } from './audience';
import { BundlePricingService } from './bundle-pricing.service';
import { CapacityDealsService } from './capacity-deals.service';
import {
  BUDGET_EXHAUSTED_ERROR,
  discretionary,
  DISPLAY_SCHEMA_VERSION,
  displayErrors,
  publishErrors,
  readDisplay,
  storedDisplay,
} from './promotion-display';
import { assertBenefitVersion, assertPromotionShape, AUDIENCE_SCHEMA } from './promotion-schemas';

export const campaignEtag = (c: Campaign) => etagOf(c.publicId, c.rowVersion);
export const promotionEtag = (p: Promotion) => etagOf(p.publicId, p.rowVersion);

export const PROMOTION_INCLUDE = {
  campaign: true,
  heroImage: { select: { publicId: true } },
  capacityDeal: {
    include: {
      productType: { select: { code: true } },
      approvalRequest: { select: { publicId: true, status: true } },
    },
  },
  // D-506: the co-funding offers of a capacity deal (the `funding` block; empty for every other promotion).
  cofundingOffers: {
    include: { factory: { select: { legalName: true, tradeName: true } } },
    orderBy: [{ proposedAt: 'asc' }, { id: 'asc' }],
  },
} as const satisfies Prisma.PromotionInclude;
export type PromotionRow = Prisma.PromotionGetPayload<{ include: typeof PROMOTION_INCLUDE }>;

export interface CampaignInput {
  code: string;
  name: string;
  startsAt: string;
  endsAt?: string | null;
  budgetAmount?: string | null;
  goals?: Record<string, unknown>;
}

export interface PromotionInput {
  name: string;
  description?: string | null;
  campaignId?: string | null;
  kind: 'coupon' | 'automatic';
  priority: number;
  stacking: 'exclusive' | 'stackable' | 'best_of';
  stackGroup?: string | null;
  startsAt: string;
  endsAt?: string | null;
  conditions: Record<string, unknown>;
  /** D-494: 1 or 2; inferred from the keys when absent. */
  conditionsSchemaVersion?: 1 | 2;
  benefit: Record<string, unknown>;
  /** D-497: 1 or 2; inferred from the benefit when absent. */
  benefitSchemaVersion?: 1 | 2;
  usageLimitTotal?: number | null;
  usageLimitPerCustomer?: number | null;
  budgetAmount?: string | null;
}

/** P1.5 deals surface fields of `admin.promotions.update` (API-CHANGES-P15.md "Admin"). */
export interface PromotionDisplayInput {
  visibility?: 'public' | 'unlisted' | 'hidden';
  /** `{ headline, subline, badge, terms: {th, en}, featured, slug }`; keys given replace the stored ones. */
  display?: Record<string, unknown>;
}

export interface CouponInput {
  kind: CouponKind;
  /** `single`: the code; `bulk_unique`: `count` codes with `prefix`; `per_customer`: one per customer. */
  code?: string;
  count?: number;
  prefix?: string;
  customerIds?: string[];
  usageLimit?: number | null;
}

const CAMPAIGN_ACTIONS: Record<
  string,
  { from: CampaignStatus[]; to: (c: Campaign, now: Date) => CampaignStatus }
> = {
  activate: {
    from: ['draft', 'paused', 'scheduled'],
    to: (c, now) => (c.startsAt > now ? 'scheduled' : 'active'),
  },
  pause: { from: ['active', 'scheduled'], to: () => 'paused' },
  end: { from: ['draft', 'scheduled', 'active', 'paused', 'exhausted'], to: () => 'ended' },
};
const PROMOTION_ACTIONS: Record<string, { from: PromotionStatus[]; to: PromotionStatus }> = {
  activate: { from: ['draft', 'paused'], to: 'active' },
  pause: { from: ['active'], to: 'paused' },
  end: { from: ['draft', 'active', 'paused'], to: 'ended' },
};

const EXPORT_URL_TTL_SECONDS = 5 * 60;

function invalid(path: string, message: string): never {
  throw new DomainException('validation.failed', { errors: [{ path, code: 'invalid', message }] });
}

/** Unambiguous code alphabet (no 0/O, 1/I). */
function randomCode(prefix: string, length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return prefix + [...randomBytes(length)].map((b) => alphabet[b % alphabet.length]).join('');
}

/**
 * Marketing's promotions admin (D-053, D-154): campaigns with THB budgets, promotions with validated
 * conditions and benefits, coupon codes (single, bulk-unique, per-customer) and a redemption report.
 * Every change is audited as an activity and published as an event.
 */
@Injectable()
export class PromotionsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly entities: EntitiesService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly bundles: BundlePricingService,
    private readonly capacityDeals: CapacityDealsService,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
    @Optional() private readonly budget?: ProgrammeBudgetService,
  ) {}

  /** D-507: whether this month's budget is used up (never for a system promotion). */
  private async budgetExhausted(tx: Tx, p: { origin: string; systemKey: string | null; kind: string }) {
    return !!this.budget && discretionary(p) && (await this.budget.exhausted(new Date(), tx));
  }

  // --- campaigns ----------------------------------------------------------------------------------------

  listCampaigns(where: Prisma.CampaignWhereInput, page: number, perPage: number) {
    return Promise.all([
      this.prisma.campaign.findMany({
        where,
        orderBy: { startsAt: 'desc' },
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.campaign.count({ where }),
    ]);
  }

  async campaign(publicId: string, db: Tx = this.prisma): Promise<Campaign> {
    const row = await db.campaign.findUnique({ where: { publicId } });
    if (!row) throw new DomainException('http.not_found');
    return row;
  }

  async createCampaign(actor: UserActor, input: CampaignInput): Promise<Campaign> {
    this.window(input.startsAt, input.endsAt ?? null);
    const alert = await this.settings.at('campaigns.budget_alert_pct');
    return this.prisma.withTx(async (tx) => {
      if (await tx.campaign.findUnique({ where: { code: input.code } }))
        throw new DomainException('promotions.code_taken', { params: { code: input.code } });
      const row = await tx.campaign.create({
        data: {
          entityId: await this.entities.defaultEntityId(),
          code: input.code,
          name: input.name,
          startsAt: new Date(input.startsAt),
          endsAt: input.endsAt ? new Date(input.endsAt) : null,
          budgetAmount: input.budgetAmount ?? null,
          alertThresholdPct: String(alert.value),
          goals: (input.goals ?? {}) as Prisma.InputJsonValue,
          ownerUserId: actor.userId,
          createdById: actor.userId,
        },
      });
      await this.record(
        tx,
        'campaign',
        row.publicId,
        'campaign.created',
        { code: row.code, budgetAmount: input.budgetAmount ?? null },
        actor,
      );
      return row;
    });
  }

  async updateCampaign(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    input: Partial<Omit<CampaignInput, 'code'>>,
  ): Promise<Campaign> {
    return this.prisma.withTx(async (tx) => {
      const current = await this.campaign(publicId, tx);
      assertIfMatch(ifMatch, campaignEtag(current));
      if (current.status === 'ended') throw new DomainException('promotions.ended');
      const startsAt = input.startsAt ?? current.startsAt.toISOString();
      const endsAt = input.endsAt === undefined ? (current.endsAt?.toISOString() ?? null) : input.endsAt;
      this.window(startsAt, endsAt);
      if (
        input.budgetAmount !== undefined &&
        input.budgetAmount !== null &&
        new MoneyDecimal(input.budgetAmount).lt(current.spentAmount.toString())
      )
        invalid('budgetAmount', `must cover what is already spent (${current.spentAmount.toFixed(2)})`);
      const row = await tx.campaign.update({
        where: { id: current.id },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          startsAt: new Date(startsAt),
          endsAt: endsAt ? new Date(endsAt) : null,
          ...(input.budgetAmount !== undefined && { budgetAmount: input.budgetAmount }),
          ...(input.goals !== undefined && { goals: input.goals as Prisma.InputJsonValue }),
          // A raised budget reopens an exhausted campaign (D-154).
          ...(current.status === 'exhausted' &&
            input.budgetAmount !== undefined && { status: 'active', alertedAt: null }),
          rowVersion: { increment: 1 },
        },
      });
      await this.record(
        tx,
        'campaign',
        row.publicId,
        'campaign.updated',
        { fields: Object.keys(input) },
        actor,
      );
      return row;
    });
  }

  async campaignAction(
    actor: UserActor,
    publicId: string,
    action: string,
    ifMatch: string | undefined,
    reason?: string,
  ): Promise<Campaign> {
    const rule = CAMPAIGN_ACTIONS[action];
    if (!rule) throw new DomainException('http.not_found');
    return this.prisma.withTx(async (tx) => {
      const current = await this.campaign(publicId, tx);
      assertIfMatch(ifMatch, campaignEtag(current), { required: false });
      if (!rule.from.includes(current.status))
        throw new DomainException('promotions.invalid_transition', {
          params: { from: current.status, action },
        });
      const to = rule.to(current, new Date());
      const row = await tx.campaign.update({
        where: { id: current.id },
        data: { status: to, rowVersion: { increment: 1 } },
      });
      await this.record(
        tx,
        'campaign',
        row.publicId,
        `campaign.${to}`,
        { from: current.status, ...(reason && { reason }) },
        actor,
      );
      return row;
    });
  }

  /** The staff view's extras of campaigns: who created them, how many promotions they hold. */
  async campaignExtras(ids: bigint[]) {
    const rows = await this.prisma.campaign.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        createdBy: { select: { publicId: true, displayName: true } },
        _count: { select: { promotions: true } },
      },
    });
    return new Map(rows.map((r) => [r.id, { owner: r.createdBy, promotionsCount: r._count.promotions }]));
  }

  // --- promotions ---------------------------------------------------------------------------------------

  listPromotions(where: Prisma.PromotionWhereInput, page: number, perPage: number) {
    return Promise.all([
      this.prisma.promotion.findMany({
        where,
        include: PROMOTION_INCLUDE,
        orderBy: [{ status: 'asc' }, { priority: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.promotion.count({ where }),
    ]);
  }

  async promotion(publicId: string, db: Tx = this.prisma): Promise<PromotionRow> {
    const row = await db.promotion.findUnique({ where: { publicId }, include: PROMOTION_INCLUDE });
    if (!row) throw new DomainException('http.not_found');
    return row;
  }

  async createPromotion(actor: UserActor, input: PromotionInput): Promise<PromotionRow> {
    // D-494: v2 when the conditions use an audience or a product-type count; the bundle pair rule with the stack group.
    const benefitVersion = assertBenefitVersion(input.benefit, input.benefitSchemaVersion);
    const conditionsVersion = assertPromotionShape(input.conditions, input.benefit, {
      version: input.conditionsSchemaVersion,
      stackGroup: input.stackGroup ?? null,
      benefitVersion,
    });
    await assertKnownAddon(this.prisma, input.benefit);
    this.window(input.startsAt, input.endsAt ?? null);
    return this.prisma.withTx(async (tx) => {
      const campaign = input.campaignId ? await this.campaign(input.campaignId, tx) : null;
      const row = await tx.promotion.create({
        data: {
          entityId: await this.entities.defaultEntityId(),
          campaignId: campaign?.id ?? null,
          name: input.name,
          description: input.description ?? null,
          kind: input.kind,
          priority: input.priority,
          stacking: input.stacking,
          stackGroup: input.stackGroup ?? null,
          startsAt: new Date(input.startsAt),
          endsAt: input.endsAt ? new Date(input.endsAt) : null,
          conditions: input.conditions as Prisma.InputJsonValue,
          conditionsSchemaVersion: conditionsVersion,
          benefit: input.benefit as Prisma.InputJsonValue,
          benefitSchemaVersion: benefitVersion,
          usageLimitTotal: input.usageLimitTotal ?? null,
          usageLimitPerCustomer: input.usageLimitPerCustomer ?? null,
          budgetAmount: input.budgetAmount ?? null,
          createdById: actor.userId,
        },
      });
      await this.record(
        tx,
        'promotion',
        row.publicId,
        'promotion.created',
        { kind: row.kind, campaignId: campaign?.publicId ?? null },
        actor,
      );
      return this.promotion(row.publicId, tx);
    });
  }

  /** Edits a promotion that has not ended; orders already placed keep their redemption snapshot. */
  async updatePromotion(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    input: Partial<Omit<PromotionInput, 'kind' | 'campaignId'>> & PromotionDisplayInput,
  ): Promise<PromotionRow> {
    return this.prisma.withTx(async (tx) => {
      const current = await this.promotion(publicId, tx);
      assertIfMatch(ifMatch, promotionEtag(current));
      const conditions = input.conditions ?? (current.conditions as Record<string, unknown>);
      const surface = await this.surfaceChange(tx, current, input, conditions);
      if (current.kind === 'referral') throw new DomainException('promotions.system_managed');
      if (current.status === 'ended') throw new DomainException('promotions.ended');
      const benefit = input.benefit ?? (current.benefit as Record<string, unknown>);
      const displayNow = readDisplay(surface ? surface.display : current.display);
      const benefitVersion = assertBenefitVersion(
        benefit,
        input.benefitSchemaVersion ??
          (input.benefit === undefined ? (current.benefitSchemaVersion as 1 | 2) : undefined),
      );
      const conditionsVersion = assertPromotionShape(conditions, benefit, {
        version: input.conditionsSchemaVersion,
        stackGroup: input.stackGroup !== undefined ? input.stackGroup : current.stackGroup,
        display: { listing: displayNow.listing, bundle: displayNow.bundle },
        benefitVersion,
      });
      if (input.benefit !== undefined) await assertKnownAddon(tx, benefit);
      const startsAt = input.startsAt ?? current.startsAt.toISOString();
      const endsAt = input.endsAt === undefined ? (current.endsAt?.toISOString() ?? null) : input.endsAt;
      this.window(startsAt, endsAt);
      await tx.promotion.update({
        where: { id: current.id },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.priority !== undefined && { priority: input.priority }),
          ...(input.stacking !== undefined && { stacking: input.stacking }),
          ...(input.stackGroup !== undefined && { stackGroup: input.stackGroup }),
          ...(input.usageLimitTotal !== undefined && { usageLimitTotal: input.usageLimitTotal }),
          ...(input.usageLimitPerCustomer !== undefined && {
            usageLimitPerCustomer: input.usageLimitPerCustomer,
          }),
          ...(input.budgetAmount !== undefined && { budgetAmount: input.budgetAmount }),
          startsAt: new Date(startsAt),
          endsAt: endsAt ? new Date(endsAt) : null,
          conditions: conditions as Prisma.InputJsonValue,
          conditionsSchemaVersion: conditionsVersion,
          benefit: benefit as Prisma.InputJsonValue,
          benefitSchemaVersion: benefitVersion,
          ...(surface && {
            visibility: surface.visibility,
            display: surface.display as Prisma.InputJsonValue,
            displaySchemaVersion: DISPLAY_SCHEMA_VERSION,
            slug: surface.slug,
          }),
          updatedById: actor.userId,
          rowVersion: { increment: 1 },
        },
      });
      await this.record(
        tx,
        'promotion',
        current.publicId,
        'promotion.updated',
        { fields: Object.keys(input) },
        actor,
      );
      if (surface && surface.visibility !== current.visibility)
        await this.visibilityChanged(tx, actor, current, surface.visibility);
      // D-502: a person's display edit of a capacity deal restarts its approval with that person as requester.
      if (current.origin === 'capacity_deal' && input.display !== undefined)
        await this.capacityDeals.displayEdited(tx, actor, current.id);
      return this.promotion(current.publicId, tx);
    });
  }

  async promotionAction(
    actor: UserActor,
    publicId: string,
    action: string,
    ifMatch: string | undefined,
    reason?: string,
  ) {
    // D-502: a capacity deal is sent to Marketing approval by a person (who then cannot approve it).
    if (action === 'request_publish')
      return this.prisma.withTx(async (tx) => {
        const current = await this.promotion(publicId, tx);
        if (current.origin !== 'capacity_deal')
          throw new DomainException('promotions.invalid_transition', {
            params: { from: current.status, action },
          });
        // D-509: no capacity-deal publication while the surface is off.
        if (this.surfaces) await this.surfaces.assert(undefined, 'capacityDeals');
        await this.capacityDeals.requestPublish(tx, actor, current.id);
        await this.record(tx, 'promotion', current.publicId, 'promotion.publish_requested', {}, actor);
        return this.promotion(current.publicId, tx);
      });
    const rule = PROMOTION_ACTIONS[action];
    if (!rule) throw new DomainException('http.not_found');
    return this.prisma.withTx(async (tx) => {
      const current = await this.promotion(publicId, tx);
      assertIfMatch(ifMatch, promotionEtag(current), { required: false });
      if (current.kind === 'referral') throw new DomainException('promotions.system_managed');
      if (action === 'activate' && current.origin === 'capacity_deal' && this.surfaces)
        await this.surfaces.assert(undefined, 'capacityDeals');
      // D-507: no new discretionary activation while this month's programme budget is used up.
      if (action === 'activate' && (await this.budgetExhausted(tx, current)))
        throw new DomainException('promotions.not_publishable', { errors: [{ ...BUDGET_EXHAUSTED_ERROR }] });
      // D-502: an unapproved capacity deal never goes live (activation would apply its discount at checkout).
      if (action === 'activate' && (await this.capacityDeals.approvalMissing(tx, current.id)))
        throw new DomainException('promotions.not_publishable', {
          errors: [
            {
              path: 'status',
              code: 'approval_required',
              message: 'capacity_deal_publish must be approved first',
            },
          ],
        });
      if (!rule.from.includes(current.status))
        throw new DomainException('promotions.invalid_transition', {
          params: { from: current.status, action },
        });
      if (
        action === 'activate' &&
        current.kind === 'coupon' &&
        (await tx.couponCode.count({ where: { promotionId: current.id } })) === 0
      )
        throw new DomainException('promotions.no_codes');
      // A public / unlisted promotion becomes visible when activated: it must pass the publish guard (P1.5).
      if (action === 'activate' && current.visibility !== 'hidden') {
        const display = readDisplay(current.display);
        const errors = publishErrors({
          visibility: current.visibility,
          status: 'active',
          kind: current.kind,
          systemKey: current.systemKey,
          origin: current.origin,
          slug: current.slug,
          display,
          conditions: current.conditions,
          // D-494: every bundle preset must price today (re-checked on activate).
          unpriceableBundleItems: display.bundle ? await this.bundles.unpriceable(display.bundle.items) : [],
        });
        if (errors.length) throw new DomainException('promotions.not_publishable', { errors });
      }
      await tx.promotion.update({
        where: { id: current.id },
        data: { status: rule.to, updatedById: actor.userId, rowVersion: { increment: 1 } },
      });
      await this.record(
        tx,
        'promotion',
        current.publicId,
        `promotion.${rule.to}`,
        { from: current.status, ...(reason && { reason }) },
        actor,
      );
      return this.promotion(current.publicId, tx);
    });
  }

  // --- coupon codes ------------------------------------------------------------------------------------

  async generateCoupons(actor: UserActor, promotionPublicId: string, input: CouponInput) {
    return this.prisma.withTx(async (tx) => {
      const promotion = await this.promotion(promotionPublicId, tx);
      if (promotion.kind !== 'coupon') throw new DomainException('promotions.not_a_coupon');
      if (promotion.status === 'ended') throw new DomainException('promotions.ended');
      const rows: { code: string; assignedUserId: bigint | null }[] = [];
      if (input.kind === 'single') {
        if (!input.code) invalid('code', 'a single coupon needs its code');
        rows.push({ code: input.code, assignedUserId: null });
      } else if (input.kind === 'bulk_unique') {
        const count = input.count ?? 0;
        if (count < 1 || count > 10_000) invalid('count', 'between 1 and 10,000');
        const prefix = (input.prefix ?? '').toUpperCase();
        const seen = new Set<string>();
        while (seen.size < count) seen.add(randomCode(prefix));
        for (const code of seen) rows.push({ code, assignedUserId: null });
      } else {
        const ids = input.customerIds ?? [];
        if (ids.length === 0 || ids.length > 5_000) invalid('customerIds', 'between 1 and 5,000 customers');
        const users = await tx.user.findMany({
          where: { publicId: { in: ids }, kind: 'customer' },
          select: { id: true },
        });
        if (users.length !== new Set(ids).size) invalid('customerIds', 'unknown customer');
        const prefix = (input.prefix ?? '').toUpperCase();
        for (const u of users) rows.push({ code: randomCode(prefix), assignedUserId: u.id });
      }
      const clash = await tx.couponCode.findFirst({
        where: { code: { in: rows.map((r) => r.code), mode: 'insensitive' } },
      });
      if (clash) throw new DomainException('promotions.code_taken', { params: { code: clash.code } });
      const batch = await tx.couponBatch.create({
        data: {
          promotionId: promotion.id,
          kind: input.kind,
          count: rows.length,
          prefix: input.prefix ? input.prefix.toUpperCase() : null,
          createdById: actor.userId,
        },
      });
      await tx.couponCode.createMany({
        data: rows.map((r) => ({
          promotionId: promotion.id,
          batchId: batch.id,
          code: r.code,
          assignedUserId: r.assignedUserId,
          usageLimit: input.kind === 'single' ? (input.usageLimit ?? null) : (input.usageLimit ?? 1),
        })),
      });
      await this.record(
        tx,
        'promotion',
        promotion.publicId,
        'promotion.coupons_generated',
        { kind: input.kind, count: rows.length },
        actor,
      );
      return {
        batchId: batch.publicId,
        count: rows.length,
        kind: batch.kind,
        prefix: batch.prefix,
        usageLimit: input.kind === 'single' ? (input.usageLimit ?? null) : (input.usageLimit ?? 1),
        generatedAt: toBangkokIso(batch.generatedAt),
        generatedBy: {
          id: actor.publicId,
          displayName: (await tx.user.findUniqueOrThrow({ where: { id: actor.userId } })).displayName,
        },
      };
    });
  }

  coupons(
    promotionId: bigint,
    page: number,
    perPage: number,
    filters: { batchId?: string; status?: 'active' | 'used_up' | 'disabled' } = {},
  ) {
    const where: Prisma.CouponCodeWhereInput = {
      promotionId,
      ...(filters.batchId && { batch: { publicId: filters.batchId } }),
      ...(filters.status && { status: filters.status }),
    };
    return Promise.all([
      this.prisma.couponCode.findMany({
        where,
        include: { assignedUser: true, batch: { select: { publicId: true } } },
        orderBy: { id: 'asc' },
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.couponCode.count({ where }),
    ]);
  }

  async setCouponStatus(
    actor: UserActor,
    promotionPublicId: string,
    couponPublicId: string,
    disabled: boolean,
    reason?: string,
  ) {
    return this.prisma.withTx(async (tx) => {
      const promotion = await this.promotion(promotionPublicId, tx);
      const code = await tx.couponCode.findFirst({
        where: { publicId: couponPublicId, promotionId: promotion.id },
      });
      if (!code) throw new DomainException('http.not_found');
      const row = await tx.couponCode.update({
        where: { id: code.id },
        data: {
          status: disabled
            ? 'disabled'
            : code.usageLimit !== null && code.usedCount >= code.usageLimit
              ? 'used_up'
              : 'active',
        },
      });
      await this.record(
        tx,
        'promotion',
        promotion.publicId,
        disabled ? 'promotion.coupon_disabled' : 'promotion.coupon_enabled',
        { code: row.code, ...(reason && { reason }) },
        actor,
      );
      return row;
    });
  }

  /**
   * CSV of a promotion's codes (optionally one batch) for Marketing to distribute, as a transient file
   * behind a 5-minute signed URL. Codes are bearer values: the export is audited (`export.generated`).
   */
  async exportCoupons(actor: UserActor, promotionPublicId: string, batchPublicId?: string) {
    const promotion = await this.promotion(promotionPublicId);
    if (promotion.kind !== 'coupon') throw new DomainException('promotions.not_a_coupon');
    const batch = batchPublicId
      ? await this.prisma.couponBatch.findFirst({
          where: { publicId: batchPublicId, promotionId: promotion.id },
        })
      : null;
    if (batchPublicId && !batch) throw new DomainException('http.not_found');
    const codes = await this.prisma.couponCode.findMany({
      where: { promotionId: promotion.id, ...(batch && { batchId: batch.id }) },
      include: { assignedUser: { select: { publicId: true } } },
      orderBy: { id: 'asc' },
    });
    const lines = codes.map((c) =>
      [c.code, c.status, c.usageLimit ?? '', c.usedCount, c.assignedUser?.publicId ?? '']
        .map(csvCell)
        .join(','),
    );
    const csv = ['code,status,usage_limit,used_count,assigned_customer_id', ...lines].join('\r\n') + '\r\n';
    const body = Buffer.from(`\uFEFF${csv}`, 'utf8');
    const now = new Date();
    const file = await this.prisma.fileObject.create({
      data: {
        bucket: this.config.get('S3_BUCKET'),
        storageKey: `pending/${randomUUID()}`,
        originalName: `coupons-${now.toISOString().slice(0, 10)}.csv`,
        mimeType: 'text/csv',
        sizeBytes: BigInt(body.length),
        uploadStatus: 'uploaded',
        // Generated by the system from its own data: nothing to scan.
        scanStatus: 'clean',
        scannedAt: now,
        retentionClass: 'transient',
        ownerUserId: actor.userId,
        createdById: actor.userId,
      },
    });
    const storageKey = `transient/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${file.publicId}`;
    await this.storage.put(storageKey, body, 'text/csv; charset=utf-8');
    await this.prisma.fileObject.update({ where: { id: file.id }, data: { storageKey } });
    await this.audit.recordStandalone({
      category: 'export',
      action: 'export.generated',
      actor,
      resourceType: 'promotion',
      resourcePublicId: promotion.publicId,
      data: { codes: codes.length, batchId: batch?.publicId ?? null, fileId: file.publicId },
    });
    const url = await this.storage.presignGet(storageKey, {
      expiresInSeconds: EXPORT_URL_TTL_SECONDS,
      fileName: file.originalName,
      contentType: 'text/csv',
    });
    return {
      fileId: file.publicId,
      url,
      codes: codes.length,
      expiresAt: new Date(now.getTime() + EXPORT_URL_TTL_SECONDS * 1000),
    };
  }

  /** Usage per promotion: reserved and applied redemptions, discounts given and capped (D-053). */
  async usage(promotionIds: bigint[]) {
    const [rows, engagement] = await Promise.all([
      this.prisma.promotionRedemption.groupBy({
        by: ['promotionId'],
        where: { promotionId: { in: promotionIds }, status: { in: ['reserved', 'applied'] } },
        _count: { _all: true },
        _sum: { amount: true, cappedAmount: true },
      }),
      this.engagement(promotionIds),
    ]);
    return new Map(
      promotionIds.map((id) => {
        const r = rows.find((x) => x.promotionId === id);
        return [
          id,
          {
            redemptions: r?._count._all ?? 0,
            discountAmount: formatMoney(new MoneyDecimal((r?._sum.amount ?? 0).toString())),
            cappedAmount: formatMoney(new MoneyDecimal((r?._sum.cappedAmount ?? 0).toString())),
            views: engagement.get(id)?.views ?? 0,
            saves: engagement.get(id)?.saves ?? 0,
          },
        ];
      }),
    );
  }

  /**
   * Rewrites the evaluation order (D-053): the promotions in the order given get priorities 10, 20, …; one
   * transaction, one event per promotion whose priority changed. Referral promotions are system-managed.
   */
  async reorder(actor: UserActor, promotionPublicIds: string[]): Promise<number> {
    const ids = [...new Set(promotionPublicIds)];
    return this.prisma.withTx(async (tx) => {
      const rows = await tx.promotion.findMany({ where: { publicId: { in: ids } } });
      if (rows.length !== ids.length) throw new DomainException('http.not_found');
      if (rows.some((r) => r.kind === 'referral')) throw new DomainException('promotions.system_managed');
      let updated = 0;
      for (const [index, id] of ids.entries()) {
        const row = rows.find((r) => r.publicId === id)!;
        const priority = (index + 1) * 10;
        if (row.priority === priority) continue;
        await tx.promotion.update({
          where: { id: row.id },
          data: { priority, updatedById: actor.userId, rowVersion: { increment: 1 } },
        });
        await this.record(
          tx,
          'promotion',
          row.publicId,
          'promotion.priority_changed',
          { from: row.priority, to: priority },
          actor,
        );
        updated += 1;
      }
      return updated;
    });
  }

  /** The coupon batches of a promotion, newest first, with the per-code usage limit they were made with. */
  async batches(promotionId: bigint) {
    const batches = await this.prisma.couponBatch.findMany({
      where: { promotionId },
      include: { createdBy: { select: { publicId: true, displayName: true } } },
      orderBy: { generatedAt: 'desc' },
    });
    const limits = await this.prisma.couponCode.findMany({
      where: { batchId: { in: batches.map((b) => b.id) } },
      distinct: ['batchId'],
      select: { batchId: true, usageLimit: true },
    });
    return batches.map((b) => ({
      ...b,
      usageLimit: limits.find((l) => l.batchId === b.id)?.usageLimit ?? null,
    }));
  }

  // --- deals surface (P1.5) ----------------------------------------------------------------------------------

  /**
   * The visibility / display / slug a PATCH asks for, validated: display shape and lengths, a slug free among the
   * promotions that are not hidden, and the publish guard whenever the result is customer-visible. Undefined when the
   * PATCH touches none of them.
   */
  private async surfaceChange(
    tx: Tx,
    current: PromotionRow,
    input: PromotionDisplayInput,
    conditions: unknown,
  ): Promise<
    | { visibility: PromotionRow['visibility']; display: Record<string, unknown>; slug: string | null }
    | undefined
  > {
    if (input.visibility === undefined && input.display === undefined) return undefined;
    if (input.display !== undefined) {
      const errors = displayErrors(input.display);
      if (errors.length) throw new DomainException('validation.failed', { errors });
    }
    const patch = input.display ?? {};
    const base = { ...((current.display ?? {}) as Record<string, unknown>) };
    for (const key of ['headline', 'subline', 'badge', 'terms', 'featured', 'listing', 'bundle'])
      if (key in patch) base[key] = patch[key];
    const display = storedDisplay(base);
    const slug = 'slug' in patch ? ((patch['slug'] as string | null | undefined) ?? null) : current.slug;
    const visibility = input.visibility ?? current.visibility;
    const read = readDisplay(display);
    const errors = publishErrors({
      visibility,
      status: current.status,
      kind: current.kind,
      systemKey: current.systemKey,
      origin: current.origin,
      approvalMissing: visibility !== 'hidden' && (await this.capacityDeals.approvalMissing(tx, current.id)),
      // D-507: making a discretionary promotion visible is a new activation for the budget guard.
      budgetExhausted:
        visibility !== 'hidden' &&
        visibility !== current.visibility &&
        (await this.budgetExhausted(tx, current)),
      slug,
      display: read,
      conditions,
      unpriceableBundleItems:
        visibility !== 'hidden' && current.status === 'active' && read.bundle
          ? await this.bundles.unpriceable(read.bundle.items)
          : [],
    });
    if (errors.length) throw new DomainException('promotions.not_publishable', { errors });
    if (slug && visibility !== 'hidden') {
      const clash = await tx.promotion.findFirst({
        where: { slug, visibility: { not: 'hidden' }, id: { not: current.id } },
        select: { id: true },
      });
      if (clash) throw new DomainException('promotions.slug_taken', { params: { slug } });
    }
    return { visibility, display, slug };
  }

  /** Every visibility change: audit row (config) + `promotion.visibility_changed` event and activity. */
  private async visibilityChanged(
    tx: Tx,
    actor: UserActor,
    current: PromotionRow,
    to: PromotionRow['visibility'],
  ) {
    await this.audit.record(tx, {
      category: 'config',
      action: 'promotion.visibility_changed',
      resourceType: 'promotion',
      resourcePublicId: current.publicId,
      data: { from: current.visibility, to, status: current.status },
      actor,
    });
    await this.record(
      tx,
      'promotion',
      current.publicId,
      'promotion.visibility_changed',
      { from: current.visibility, to },
      actor,
    );
  }

  /**
   * The deal's hero image (P1.5): a file uploaded through the files pipeline (`store.files` presign / complete,
   * purpose `image`), served publicly by `/v1/store/catalog/images/{id}` only while the deal is shown and its scan is
   * clean. Null removes it.
   */
  async setHeroImage(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    filePublicId: string | null,
  ): Promise<PromotionRow> {
    return this.prisma.withTx(async (tx) => {
      const current = await this.promotion(publicId, tx);
      assertIfMatch(ifMatch, promotionEtag(current), { required: false });
      if (current.kind === 'referral' || current.systemKey)
        throw new DomainException('promotions.system_managed');
      if (current.status === 'ended') throw new DomainException('promotions.ended');
      let fileId: bigint | null = null;
      if (filePublicId !== null) {
        const file = await tx.fileObject.findFirst({
          where: { publicId: filePublicId },
          select: { id: true, uploadStatus: true, scanStatus: true, mimeType: true, purpose: true },
        });
        if (
          !file ||
          file.uploadStatus !== 'uploaded' ||
          file.scanStatus === 'infected' ||
          !file.mimeType.startsWith('image/') ||
          (file.purpose !== null && file.purpose !== 'image')
        )
          throw new DomainException('validation.failed', {
            errors: [
              { path: 'fileId', code: 'fileReady', message: 'an uploaded image (purpose image) is required' },
            ],
          });
        fileId = file.id;
      }
      await tx.promotion.update({
        where: { id: current.id },
        data: { heroImageFileId: fileId, updatedById: actor.userId, rowVersion: { increment: 1 } },
      });
      await this.record(
        tx,
        'promotion',
        current.publicId,
        'promotion.updated',
        { fields: ['heroImage'], fileId: filePublicId },
        actor,
      );
      return this.promotion(current.publicId, tx);
    });
  }

  /** Deal views and wallet saves per promotion (report columns). */
  async engagement(promotionIds: bigint[], period: { from?: Date; to?: Date } = {}) {
    if (promotionIds.length === 0) return new Map<bigint, { views: number; saves: number }>();
    const from = period.from ? bangkokDate(period.from) : null;
    const to = period.to ? bangkokDate(period.to) : null;
    const [views, saves] = await Promise.all([
      this.prisma.promotionDailyStat.groupBy({
        by: ['promotionId'],
        where: {
          promotionId: { in: promotionIds },
          ...((from || to) && {
            day: {
              ...(from && { gte: new Date(`${from}T00:00:00Z`) }),
              ...(to && { lte: new Date(`${to}T00:00:00Z`) }),
            },
          }),
        },
        _sum: { views: true },
      }),
      this.prisma.customerSavedCoupon.findMany({
        where: {
          couponCode: { promotionId: { in: promotionIds } },
          ...((period.from || period.to) && {
            savedAt: { ...(period.from && { gte: period.from }), ...(period.to && { lt: period.to }) },
          }),
        },
        select: { couponCode: { select: { promotionId: true } } },
      }),
    ]);
    const out = new Map<bigint, { views: number; saves: number }>(
      promotionIds.map((id) => [id, { views: 0, saves: 0 }]),
    );
    for (const v of views) out.get(v.promotionId)!.views = v._sum.views ?? 0;
    for (const s of saves) out.get(s.couponCode.promotionId)!.saves += 1;
    return out;
  }

  /**
   * `?ref=` attributions per agent code on the promotions in scope (report column `refAgents`): visitors and visits
   * (P1.5) and, P2 (D-495), sign-ups, customers, paid order groups, their gross, and the promotion's redemptions and
   * discount on them (`agent-performance.ts`).
   */
  async refAgents(promotionWhere: Prisma.PromotionWhereInput, period: { from?: Date; to?: Date } = {}) {
    const ids = (await this.prisma.promotion.findMany({ where: promotionWhere, select: { id: true } })).map(
      (p) => p.id,
    );
    const rows = await agentPerformance(this.prisma, {
      promotionIds: ids,
      ...period,
      byPromotion: false,
      cookieDays: await linkCookieDays(this.prisma),
    });
    return rows.map(({ promotionId: _promotionId, ...row }) => row);
  }

  /** `admin.promotions.agentPerformance`: one row per agent × promotion in the period (D-495). */
  async agentPerformanceList(filter: {
    from?: Date;
    to?: Date;
    agentCode?: string;
    promotionPublicId?: string;
    page: number;
    perPage: number;
  }) {
    const promotions = await this.prisma.promotion.findMany({
      where: filter.promotionPublicId ? { publicId: filter.promotionPublicId } : {},
      select: { id: true, publicId: true, name: true },
    });
    if (filter.promotionPublicId && promotions.length === 0) throw new DomainException('http.not_found');
    const rows = await agentPerformance(this.prisma, {
      promotionIds: promotions.map((p) => p.id),
      from: filter.from,
      to: filter.to,
      agentCode: filter.agentCode,
      byPromotion: true,
      cookieDays: await linkCookieDays(this.prisma),
    });
    const agents = await this.prisma.salesAgent.findMany({
      where: { code: { in: [...new Set(rows.map((r) => r.agentCode))] } },
      select: { code: true, legalName: true },
    });
    const byId = new Map(promotions.map((p) => [p.id, p]));
    const names = new Map(agents.map((a) => [a.code, a.legalName]));
    const items = rows.map((r) => ({
      ...r,
      promotionId: byId.get(r.promotionId!)!.publicId,
      promotionName: byId.get(r.promotionId!)!.name,
      agentName: names.get(r.agentCode) ?? null,
    }));
    return {
      rows: items.slice((filter.page - 1) * filter.perPage, filter.page * filter.perPage),
      total: items.length,
    };
  }

  // --- audience estimate (D-494) -------------------------------------------------------------------------

  /**
   * `admin.promotions.estimateAudience`: how many active customers an audience matches now (the editor's unsaved
   * audience, or the promotion's saved one), rounded to tens; below 10 → null (k-anonymity, as `admin.analytics.*`).
   */
  async estimateAudience(publicId: string, audienceJson?: string, now = new Date()) {
    const row = await this.promotion(publicId);
    let audience: Audience | undefined;
    if (audienceJson !== undefined) {
      try {
        audience = JSON.parse(audienceJson) as Audience;
      } catch {
        invalid('audience', 'must be JSON');
      }
      const errors = audienceShapeErrors(audience);
      if (errors.length) throw new DomainException('validation.failed', { errors });
    } else audience = (row.conditions as { audience?: Audience } | null)?.audience;
    if (!audience || Object.keys(audience).length === 0) return { customers: null, rounded: true };
    const n = await this.countAudience(audience, now);
    return { customers: n < 10 ? null : Math.round(n / 10) * 10, rounded: true };
  }

  private async countAudience(a: Audience, now: Date): Promise<number> {
    const DAY = 86_400_000;
    const parts: Prisma.Sql[] = [];
    const paid = Prisma.sql`o.paid_for_production_at IS NOT NULL AND o.status <> 'cancelled'`;
    if (a.newCustomer !== undefined)
      parts.push(
        Prisma.sql`${a.newCustomer ? Prisma.sql`NOT` : Prisma.empty} EXISTS (SELECT 1 FROM order_groups g
          WHERE g.customer_user_id = u.id
            AND g.status NOT IN ('cancelled', 'waiting_payment', 'pending_company_approval'))`,
      );
    if (a.tiers?.length)
      parts.push(
        Prisma.sql`COALESCE((SELECT m.tier::text FROM loyalty_memberships m WHERE m.user_id = u.id), 'member')
          IN (${Prisma.join(a.tiers.filter((t) => (AUDIENCE_TIERS as readonly string[]).includes(t)))})`,
      );
    if (a.businessTypes?.length)
      parts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM packaging_profiles p WHERE p.user_id = u.id
          AND p.product_categories && ${a.businessTypes}::text[])`,
      );
    if (a.inactiveDaysGte !== undefined)
      parts.push(
        Prisma.sql`(SELECT max(o.created_at) FROM orders o WHERE o.customer_user_id = u.id AND ${paid})
          <= ${new Date(now.getTime() - a.inactiveDaysGte * DAY)}`,
      );
    if (a.orderedProductTypeCodes?.length)
      parts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM orders o JOIN product_types pt ON pt.id = o.product_type_id
          WHERE o.customer_user_id = u.id AND ${paid} AND pt.code IN (${Prisma.join(a.orderedProductTypeCodes)}))`,
      );
    const [row] = await this.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM users u
       WHERE u.kind = 'customer' AND u.status = 'active' AND u.anonymised_at IS NULL
         AND ${Prisma.join(parts, ' AND ')}`;
    return Number(row?.n ?? 0);
  }

  // --- report (D-053 "reports") ------------------------------------------------------------------------

  async report(
    where: Prisma.PromotionRedemptionWhereInput,
    scope: { promotionWhere: Prisma.PromotionWhereInput; from?: Date; to?: Date } = { promotionWhere: {} },
  ) {
    const period = { from: scope.from, to: scope.to };
    const promotionIds = (
      await this.prisma.promotion.findMany({ where: scope.promotionWhere, select: { id: true } })
    ).map((p) => p.id);
    const [engagement, refAgents] = await Promise.all([
      this.engagement(promotionIds, period),
      this.refAgents(scope.promotionWhere, period),
    ]);
    const deals = {
      views: [...engagement.values()].reduce((a, e) => a + e.views, 0),
      saves: [...engagement.values()].reduce((a, e) => a + e.saves, 0),
      refAgents,
    };
    const redemptions = await this.prisma.promotionRedemption.findMany({
      where: { ...where, status: { in: ['reserved', 'applied'] } },
      include: { orderGroup: true },
    });
    const sum = (f: (r: (typeof redemptions)[number]) => string) =>
      formatMoney(redemptions.reduce((a, r) => a.add(f(r)), new MoneyDecimal(0)));
    const groups = new Map(redemptions.map((r) => [r.orderGroupId, r.orderGroup]));
    const applied = redemptions.filter((r) => r.status === 'applied');
    return {
      redemptions: redemptions.length,
      appliedRedemptions: applied.length,
      discountAmount: sum((r) => r.amount.toFixed(2)),
      cappedAmount: sum((r) => r.cappedAmount.toFixed(2)),
      orderGroups: groups.size,
      grossAmount: formatMoney(
        [...groups.values()].reduce((a, g) => a.add(g.grossAmount.toString()), new MoneyDecimal(0)),
      ),
      customers: new Set(redemptions.map((r) => r.customerUserId.toString())).size,
      uses: redemptions.length,
      ...deals,
    };
  }

  // --- helpers ------------------------------------------------------------------------------------------

  private window(startsAt: string, endsAt: string | null) {
    if (endsAt && new Date(endsAt) <= new Date(startsAt)) invalid('endsAt', 'must be after startsAt');
  }

  private async record(
    tx: Tx,
    aggregateType: 'campaign' | 'promotion',
    publicId: string,
    type: string,
    data: Record<string, unknown>,
    actor: Actor,
  ) {
    const key = aggregateType === 'campaign' ? 'campaignId' : 'promotionId';
    const event = await this.events.record(
      tx,
      { type, aggregateType, aggregateId: publicId, payload: { [key]: publicId, ...data } },
      actor,
    );
    await this.activity.record(tx, {
      aggregateType,
      aggregatePublicId: publicId,
      action: type,
      messageKey: `activity.${type}`,
      messageParams: data,
      visibility: ['internal'],
      domainEventId: event.id,
      actor,
    });
  }
}

const validateAudience = new Ajv({ allErrors: true, strict: false }).compile(AUDIENCE_SCHEMA);

/** Shape errors of an unsaved audience (the editor's live estimate). */
export function audienceShapeErrors(audience: unknown): { path: string; code: string; message: string }[] {
  if (validateAudience(audience)) return [];
  return (validateAudience.errors ?? []).map((e) => ({
    path: `audience${e.instancePath.replace(/\//g, '.')}`,
    code: e.keyword,
    message: e.message ?? 'invalid',
  }));
}

/**
 * D-497: a `free_addon` names a finish option that exists (a finish code or finish kind of the catalogue), else 422
 * `benefit.addonCode` · `unknown_addon`.
 */
export async function assertKnownAddon(db: Tx, benefit: unknown): Promise<void> {
  const b = (benefit ?? {}) as { type?: string; addonCode?: string };
  if (b.type !== 'free_addon' || !b.addonCode) return;
  const kinds = (FINISH_KINDS as readonly string[]).includes(b.addonCode)
    ? [{ finishKind: b.addonCode as (typeof FINISH_KINDS)[number] }]
    : [];
  const found = await db.finish.count({ where: { OR: [{ code: b.addonCode }, ...kinds] } });
  if (found === 0)
    throw new DomainException('validation.failed', {
      errors: [
        { path: 'benefit.addonCode', code: 'unknown_addon', message: 'no finish option has this code' },
      ],
    });
}
