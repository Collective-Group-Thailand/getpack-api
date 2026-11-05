import { systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { addCalendarDays, bangkokDate } from '@common/time/bangkok';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type Prisma } from '@generated/prisma/client';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { ProgrammeBudgetService } from '@modules/loyalty/programme-budget.service';
import { CapacityService, mondayOf } from '@modules/partners/capacity/capacity.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ApprovalsService } from '@platform/approvals/approvals.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { EntitiesService } from '@platform/entities/entities.service';
import { SettingsService } from '@platform/settings/settings.service';

import {
  CapacityBookingsOutlook,
  capacityDealDisplay,
  type CapacityDealSetting,
  type CapacityOutlookProvider,
  DisabledCapacityOutlook,
  qualifies,
} from './capacity-outlook';
import { fundingOf } from './cofunding/cofunding-views';
import { DISPLAY_SCHEMA_VERSION, storedDisplay } from './promotion-display';

export const CAPACITY_DEAL_POLICY = 'capacity_deal_publish';
export const CAPACITY_DEAL_STACK_GROUP = 'capacity_deal';

export const DRAFT_INCLUDE = {
  productType: { select: { code: true, nameTh: true, nameEn: true } },
  promotion: {
    select: {
      publicId: true,
      visibility: true,
      status: true,
      benefit: true,
      createdAt: true,
      cofundingOffers: {
        include: { factory: { select: { legalName: true, tradeName: true } } },
        orderBy: [{ proposedAt: 'asc' }, { id: 'asc' }],
      },
    },
  },
  approvalRequest: { select: { publicId: true, status: true, requesterUserId: true } },
} as const satisfies Prisma.CapacityDealDraftInclude;
export type DraftRow = Prisma.CapacityDealDraftGetPayload<{ include: typeof DRAFT_INCLUDE }>;

/**
 * Capacity-driven deals (D-502): the worker `promotions.capacity_deals` (07:20) drafts, per product type whose free
 * capacity next week reaches `minFreePct`, one hidden automatic promotion (idempotent per product type × week) and tells
 * Marketing (`capacity_deal.drafted`). The draft stays `draft` — no discount applies — until a Marketing user requests
 * publication (`request_publish`, they become the requester) and another approves `capacity_deal_publish`; approval
 * activates it, rejection ends it. Publishing (`visibility` → public / unlisted) is refused before approval
 * (`approval_required`). Free capacity is aggregated per product type only.
 */
@Injectable()
export class CapacityDealsService {
  private readonly logger = new Logger(CapacityDealsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly capacity: CapacityService,
    private readonly approvals: ApprovalsService,
    private readonly events: DomainEvents,
    private readonly entities: EntitiesService,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
    @Optional() private readonly budget?: ProgrammeBudgetService,
  ) {}

  provider(setting: CapacityDealSetting): CapacityOutlookProvider {
    return setting.enabled ? new CapacityBookingsOutlook(this.capacity) : new DisabledCapacityOutlook();
  }

  /** The worker: drafts for the next `horizonWeeks` weeks; ends drafts whose week has passed. */
  async run(now = new Date()): Promise<number> {
    const setting = (await this.settings.at('promotions.capacity_deal', { at: now })).value;
    await this.endPast(now);
    // D-509: nothing is drafted while the capacity-deals surface is off (drafts that exist still end).
    if (this.surfaces && !(await this.surfaces.enabled('capacityDeals'))) {
      this.logger.log('promotions.capacity_deals skipped: surface_off');
      return 0;
    }
    const provider = this.provider(setting);
    if (provider.name === 'disabled') return 0;
    const types = await this.prisma.factoryCapacity.findMany({
      where: { productType: { status: 'active' } },
      distinct: ['productTypeId'],
      select: { productTypeId: true },
    });
    const thisWeek = mondayOf(bangkokDate(now));
    let drafted = 0;
    for (let w = 1; w <= setting.horizonWeeks; w += 1) {
      const weekStart = addCalendarDays(thisWeek, 7 * w);
      for (const { productTypeId } of types) {
        try {
          if (await this.draftOne(productTypeId, weekStart, setting, provider, now)) drafted += 1;
        } catch (error) {
          this.logger.error(
            `capacity deal for type ${productTypeId} ${weekStart}: ${(error as Error).message}`,
          );
        }
      }
    }
    return drafted;
  }

  async draftOne(
    productTypeId: bigint,
    weekStart: string,
    setting: CapacityDealSetting,
    provider: CapacityOutlookProvider,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.withTx(async (tx) => {
      const exists = await tx.capacityDealDraft.findUnique({
        where: { productTypeId_weekStart: { productTypeId, weekStart: new Date(weekStart) } },
      });
      if (exists) return false;
      const outlook = await provider.weekOutlook(tx, productTypeId, weekStart);
      if (!qualifies(outlook, setting)) return false;
      const type = await tx.productType.findUniqueOrThrow({ where: { id: productTypeId } });
      const leadTimeAllowed = await this.leadTimeAllowed(tx, productTypeId, weekStart, now);
      const display = capacityDealDisplay({ th: type.nameTh, en: type.nameEn }, setting, leadTimeAllowed);
      const endsAt = new Date(`${addCalendarDays(weekStart, 6)}T23:59:59+07:00`);
      const promotion = await tx.promotion.create({
        data: {
          entityId: await this.entities.defaultEntityId(),
          origin: 'capacity_deal',
          name: `ดีลคิวว่าง — ${type.nameTh} สัปดาห์ ${weekStart}`,
          description: `D-502 capacity deal drafted by promotions.capacity_deals (${provider.name})`,
          kind: 'automatic',
          priority: 80,
          stacking: 'stackable',
          stackGroup: CAPACITY_DEAL_STACK_GROUP,
          startsAt: now,
          endsAt,
          conditions: { productTypeCodes: [type.code] },
          benefit: { type: 'percent', pct: String(setting.discountPct) },
          status: 'draft',
          visibility: 'hidden',
          display: storedDisplay(display) as Prisma.InputJsonValue,
          displaySchemaVersion: DISPLAY_SCHEMA_VERSION,
        },
      });
      const draft = await tx.capacityDealDraft.create({
        data: {
          productTypeId,
          weekStart: new Date(weekStart),
          freePct: outlook!.freePct,
          promotionId: promotion.id,
          provider: provider.name,
        },
      });
      const payload = {
        promotionId: promotion.publicId,
        productTypeCode: type.code,
        productTypeName: type.nameTh,
        weekStart,
        freePct: outlook!.freePct,
        discountPct: String(setting.discountPct),
        link: `/admin/marketing/promotions/${promotion.publicId}`,
      };
      await this.events.record(
        tx,
        {
          type: 'promotion.capacity_deal_drafted',
          aggregateType: 'promotion',
          aggregateId: promotion.publicId,
          payload,
        },
        systemActor('promotions.capacity_deals'),
      );
      // Staff notification (Marketing team).
      await this.events.record(
        tx,
        {
          type: 'capacity_deal.drafted',
          aggregateType: 'promotion',
          aggregateId: promotion.publicId,
          payload,
        },
        systemActor('promotions.capacity_deals'),
      );
      return draft.id > 0n;
    });
  }

  /**
   * The lead-time line is shown only when some producer of the type can start a one-unit job at least
   * `leadTimeDaysSaved` days before the deal's week ends (its standard promise) — otherwise there is nothing to claim.
   */
  private async leadTimeAllowed(
    tx: Tx,
    productTypeId: bigint,
    weekStart: string,
    now: Date,
  ): Promise<boolean> {
    const setting = (await this.settings.at('promotions.capacity_deal', { at: now, tx })).value;
    if (setting.leadTimeDaysSaved <= 0) return false;
    const factories = await tx.factoryCapacity.findMany({
      where: { productTypeId },
      select: { factoryId: true },
    });
    const latest = addCalendarDays(weekStart, 6 - setting.leadTimeDaysSaved);
    for (const { factoryId } of factories) {
      const next = await this.capacity.nextAvailable(factoryId, productTypeId, 1, now, tx).catch(() => null);
      if (next?.available && next.earliestDate <= latest) return true;
    }
    return false;
  }

  /** `admin.promotions.action` `request_publish`: opens `capacity_deal_publish` with the person as requester. */
  async requestPublish(tx: Tx, actor: UserActor, promotionId: bigint): Promise<void> {
    const draft = await tx.capacityDealDraft.findUnique({
      where: { promotionId },
      include: DRAFT_INCLUDE,
    });
    if (!draft)
      throw new DomainException('promotions.invalid_transition', { params: { action: 'request_publish' } });
    if (draft.approvalRequest && ['pending', 'approved'].includes(draft.approvalRequest.status))
      throw new DomainException('approval.already_pending');
    const promotion = await tx.promotion.findUniqueOrThrow({ where: { id: promotionId } });
    const request = await this.approvals.create(tx, {
      policyKey: CAPACITY_DEAL_POLICY,
      subject: { type: 'promotion', id: promotion.id, publicId: promotion.publicId },
      requester: actor,
      payload: {
        promotionId: promotion.publicId,
        name: promotion.name,
        productTypeCode: draft.productType.code,
        productTypeName: draft.productType.nameTh,
        weekStart: draft.weekStart.toISOString().slice(0, 10),
        freePct: draft.freePct.toFixed(2),
        benefit: promotion.benefit,
        display: promotion.display,
        // D-506: who funds the discount at request time (an offer accepted later counts too: it only lowers getpack's cost).
        funding: fundingOf(draft.promotion.cofundingOffers),
      },
    });
    await tx.capacityDealDraft.update({ where: { id: draft.id }, data: { approvalRequestId: request.id } });
  }

  /**
   * A person edited the draft's display: the open request no longer matches what would be published — it is withdrawn
   * (when that person asked for it) or set aside, and a new one opens with the editor as requester (who then cannot
   * approve it).
   */
  async displayEdited(tx: Tx, actor: UserActor, promotionId: bigint): Promise<void> {
    const draft = await tx.capacityDealDraft.findUnique({ where: { promotionId }, include: DRAFT_INCLUDE });
    if (!draft?.approvalRequest || draft.approvalRequest.status !== 'pending') return;
    if (draft.approvalRequest.requesterUserId === actor.userId)
      await this.approvals.withdrawInTx(tx, actor, draft.approvalRequest.publicId, 'display edited');
    await tx.capacityDealDraft.update({ where: { id: draft.id }, data: { approvalRequestId: null } });
    await this.requestPublish(tx, actor, promotionId);
  }

  /** Whether the promotion is a capacity deal not yet approved (the publish guard's `approval_required`). */
  async approvalMissing(db: Tx, promotionId: bigint): Promise<boolean> {
    const draft = await db.capacityDealDraft.findUnique({
      where: { promotionId },
      include: { approvalRequest: { select: { status: true } } },
    });
    return !!draft && draft.approvalRequest?.status !== 'approved';
  }

  @OnDomainEvent(['approval.approved', 'approval.rejected'], {
    consumer: 'promotions.capacity_deal_approval',
  })
  async onApprovalOutcome(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    if (event.payload['policyKey'] !== CAPACITY_DEAL_POLICY) return;
    const request = await tx.approvalRequest.findUnique({ where: { publicId: event.aggregateId } });
    if (!request) return;
    // Only the request the draft points at decides it (a set-aside one after a display edit does not).
    const draft = await tx.capacityDealDraft.findFirst({ where: { approvalRequestId: request.id } });
    if (!draft) return;
    const approved = event.type === 'approval.approved';
    // D-507: approved while this month's budget is used up — the approval stands, the draft stays `draft` until
    // Marketing activates it once the budget allows (`admin.promotions.action activate`).
    if (approved && this.budget && (await this.budget.exhausted(new Date(), tx))) {
      const promotion = await tx.promotion.findUniqueOrThrow({ where: { id: draft.promotionId } });
      if (promotion.status !== 'draft') return;
      await this.events.record(
        tx,
        {
          type: 'promotion.activation_deferred',
          aggregateType: 'promotion',
          aggregateId: promotion.publicId,
          payload: {
            promotionId: promotion.publicId,
            reason: 'budget_exhausted',
            approvalId: request.publicId,
          },
        },
        systemActor('promotions.capacity_deal_approval'),
      );
      return;
    }
    await tx.promotion.updateMany({
      where: { id: draft.promotionId, status: 'draft' },
      data: { status: approved ? 'active' : 'ended', rowVersion: { increment: 1 } },
    });
  }

  /** Drafts whose week is over end (never published ones included). */
  async endPast(now: Date): Promise<number> {
    const past = await this.prisma.capacityDealDraft.findMany({
      where: { weekStart: { lt: new Date(addCalendarDays(mondayOf(bangkokDate(now)), -6)) } },
      select: { promotionId: true },
    });
    if (past.length === 0) return 0;
    const { count } = await this.prisma.promotion.updateMany({
      where: { id: { in: past.map((p) => p.promotionId) }, status: { in: ['draft', 'active', 'paused'] } },
      data: { status: 'ended', rowVersion: { increment: 1 } },
    });
    return count;
  }

  list(q: { page: number; perPage: number }) {
    return Promise.all([
      this.prisma.capacityDealDraft.findMany({
        include: DRAFT_INCLUDE,
        orderBy: [{ weekStart: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.capacityDealDraft.count(),
    ]);
  }
}
