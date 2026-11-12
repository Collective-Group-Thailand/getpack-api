import { type Actor, systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { assertIfMatch, etagOf } from '@common/etag/etag';
import { MoneyDecimal } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type CofundingOffer, type Prisma } from '@generated/prisma/client';
import { permissionsOf } from '@modules/iam/actor-permissions';
import { PermissionResolver } from '@modules/iam/permission-resolver.service';
import { ScopingService } from '@modules/iam/scoping.service';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { Injectable, Logger } from '@nestjs/common';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { EntitiesService } from '@platform/entities/entities.service';
import { SettingsService } from '@platform/settings/settings.service';

import { offerProblem, partnerNextActions, termsText } from './cofunding';
import { fundingOf } from './cofunding-views';

const DAY_MS = 86_400_000;
const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());

export const OFFER_INCLUDE = {
  factory: { select: { publicId: true, legalName: true, tradeName: true } },
  promotion: { select: { publicId: true, name: true, status: true, startsAt: true, endsAt: true } },
  proposedBy: { select: { publicId: true, displayName: true } },
  answeredBy: { select: { publicId: true, displayName: true } },
  _count: { select: { contributions: { where: { status: { in: ['accrued', 'netted'] } } } } },
} as const satisfies Prisma.CofundingOfferInclude;
export type OfferRow = Prisma.CofundingOfferGetPayload<{ include: typeof OFFER_INCLUDE }>;

/** What the offer snapshots of its deal at proposal (the partner's `deal` block). */
export interface TermsSnapshot {
  dealName: string;
  productTypeCode: string;
  productTypeName: string;
  weekStart: string;
  discountPct: string;
  startsAt: string;
  endsAt: string | null;
}

export const offerEtag = (o: Pick<CofundingOffer, 'publicId' | 'rowVersion'>) =>
  etagOf(o.publicId, o.rowVersion);
export const factoryName = (f: { legalName: string; tradeName: string | null }) =>
  f.tradeName?.trim() || f.legalName;
const invalid = (path: string, code: string, message = code) =>
  new DomainException('validation.failed', { errors: [{ path, code, message }] });

/**
 * D-506 voluntary factory co-funding offers on capacity deals: Marketing proposes to a candidate factory (an active
 * factory with an active capability for the deal's product type), the factory's owner accepts or declines in the
 * partner portal before `respondBy`, Marketing may withdraw; the hourly job expires unanswered offers and ends accepted
 * ones whose window or deal ended. Only accepted offers count. Routing never reads offers. Admin and partner only.
 */
@Injectable()
export class CofundingOffersService {
  private readonly logger = new Logger(CofundingOffersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly entities: EntitiesService,
    private readonly scoping: ScopingService,
    private readonly permissions: PermissionResolver,
    private readonly surfaces: LoyaltySurfacesService,
  ) {}

  // --- admin -----------------------------------------------------------------------------------------------------

  private async deal(db: Tx, promotionPublicId: string) {
    const promotion = await db.promotion.findUnique({
      where: { publicId: promotionPublicId },
      include: { capacityDeal: { include: { productType: true } } },
    });
    if (!promotion) throw new DomainException('http.not_found');
    return promotion;
  }

  private async eligibleDeal(db: Tx, promotionPublicId: string) {
    await this.surfaces.assert(undefined, 'capacityDeals');
    const promotion = await this.deal(db, promotionPublicId);
    if (promotion.origin !== 'capacity_deal' || !promotion.capacityDeal || promotion.status === 'ended')
      throw new DomainException('cofunding.deal_not_eligible');
    return { promotion, draft: promotion.capacityDeal };
  }

  /** `admin.cofundingOffers.candidates`: no capacity, utilisation or price figure. */
  async candidates(promotionPublicId: string, q: { page: number; perPage: number }) {
    const { draft, promotion } = await this.eligibleDeal(this.prisma, promotionPublicId);
    const where = {
      productTypeId: draft.productTypeId,
      status: 'active',
      factory: { status: 'active' },
    } as const satisfies Prisma.FactoryCapabilityWhereInput;
    const [rows, total, live] = await Promise.all([
      this.prisma.factoryCapability.findMany({
        where,
        distinct: ['factoryId'],
        include: { factory: { select: { id: true, publicId: true, legalName: true, tradeName: true } } },
        orderBy: [{ factoryId: 'asc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.factoryCapability
        .findMany({ where, distinct: ['factoryId'], select: { factoryId: true } })
        .then((r) => r.length),
      this.prisma.cofundingOffer.findMany({
        where: { promotionId: promotion.id, status: { in: ['proposed', 'accepted'] } },
        select: { factoryId: true },
      }),
    ]);
    const liveIds = new Set(live.map((l) => l.factoryId));
    return {
      data: rows.map((r) => ({
        factoryId: r.factory.publicId,
        name: factoryName(r.factory),
        hasLiveOffer: liveIds.has(r.factory.id),
      })),
      meta: { page: q.page, perPage: q.perPage, total },
    };
  }

  async list(promotionPublicId: string, q: { status?: string; page: number; perPage: number }) {
    const promotion = await this.deal(this.prisma, promotionPublicId);
    const where: Prisma.CofundingOfferWhereInput = {
      promotionId: promotion.id,
      ...(q.status && { status: q.status as CofundingOffer['status'] }),
    };
    return Promise.all([
      this.prisma.cofundingOffer.findMany({
        where,
        include: OFFER_INCLUDE,
        orderBy: [{ proposedAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.cofundingOffer.count({ where }),
    ]);
  }

  /** `admin.cofundingOffers.create`. */
  async create(
    actor: UserActor,
    promotionPublicId: string,
    input: {
      factoryId: string;
      mode: 'pct_of_discount' | 'fixed_per_order';
      sharePct?: string | null;
      fixedAmount?: string | null;
      capAmount: string;
      validFrom: string;
      validTo: string;
      respondBy?: string | null;
      note?: string | null;
    },
    now = new Date(),
  ): Promise<OfferRow> {
    const setting = (await this.settings.at('promotions.cofunding', { at: now })).value;
    if (!setting.enabled) throw new DomainException('cofunding.disabled');
    return this.prisma.withTx(async (tx) => {
      const { promotion, draft } = await this.eligibleDeal(tx, promotionPublicId);
      const factory = await tx.factory.findUnique({ where: { publicId: input.factoryId } });
      const candidate =
        factory &&
        factory.status === 'active' &&
        (await tx.factoryCapability.count({
          where: { factoryId: factory.id, productTypeId: draft.productTypeId, status: 'active' },
        })) > 0;
      if (!factory || !candidate) throw invalid('factoryId', 'not_a_candidate');
      const validFrom = new Date(input.validFrom);
      const validTo = new Date(input.validTo);
      const respondBy = input.respondBy
        ? new Date(input.respondBy)
        : new Date(Math.min(now.getTime() + setting.offerResponseDays * DAY_MS, validTo.getTime()));
      const problem = offerProblem(
        {
          mode: input.mode,
          sharePct: input.sharePct ?? null,
          fixedAmount: input.fixedAmount ?? null,
          capAmount: input.capAmount,
          validFrom,
          validTo,
          respondBy,
        },
        { startsAt: promotion.startsAt, endsAt: promotion.endsAt },
        setting,
        now,
      );
      if (problem) throw invalid(problem.path, problem.code);
      const live = await tx.cofundingOffer.count({
        where: { promotionId: promotion.id, factoryId: factory.id, status: { in: ['proposed', 'accepted'] } },
      });
      if (live > 0) throw new DomainException('cofunding.offer_exists');
      const snapshot: TermsSnapshot = {
        dealName: promotion.name,
        productTypeCode: draft.productType.code,
        productTypeName: draft.productType.nameTh,
        weekStart: draft.weekStart.toISOString().slice(0, 10),
        discountPct: String((promotion.benefit as { pct?: string }).pct ?? ''),
        startsAt: promotion.startsAt.toISOString(),
        endsAt: promotion.endsAt?.toISOString() ?? null,
      };
      const offer = await tx.cofundingOffer.create({
        data: {
          entityId: await this.entities.defaultEntityId(),
          promotionId: promotion.id,
          factoryId: factory.id,
          mode: input.mode,
          sharePct: input.mode === 'pct_of_discount' ? D(input.sharePct!).toFixed(2) : null,
          fixedAmount: input.mode === 'fixed_per_order' ? D(input.fixedAmount!).toFixed(2) : null,
          capAmount: D(input.capAmount).toFixed(2),
          validFrom,
          validTo,
          respondBy,
          note: input.note?.trim() || null,
          proposedById: actor.userId,
          proposedAt: now,
          termsSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        },
      });
      await this.record(
        tx,
        'cofunding.offer_proposed',
        offer,
        factory.publicId,
        {
          productTypeName: snapshot.productTypeName,
          weekStart: snapshot.weekStart,
          dealName: snapshot.dealName,
          termsText: termsText(offer),
          respondBy: respondBy.toISOString(),
          recipientRoles: ['factory_owner'],
          link: `/cofunding/${offer.publicId}`,
        },
        actor,
      );
      return this.row(tx, offer.publicId);
    });
  }

  /** `admin.cofundingOffers.withdraw`: shares already accrued stay and follow their orders. */
  async withdraw(actor: UserActor, offerPublicId: string, ifMatch: string | undefined, reason: string) {
    return this.prisma.withTx(async (tx) => {
      const offer = await this.row(tx, offerPublicId);
      assertIfMatch(ifMatch, offerEtag(offer));
      if (!['proposed', 'accepted'].includes(offer.status))
        throw new DomainException('cofunding.invalid_transition', {
          params: { from: offer.status, action: 'withdraw' },
        });
      const updated = await tx.cofundingOffer.update({
        where: { id: offer.id },
        data: {
          status: 'withdrawn',
          withdrawnById: actor.userId,
          withdrawnAt: new Date(),
          withdrawReason: reason,
          rowVersion: { increment: 1 },
        },
      });
      await this.record(
        tx,
        'cofunding.offer_withdrawn',
        updated,
        offer.factory.publicId,
        {
          dealName: (offer.termsSnapshot as unknown as TermsSnapshot).dealName,
          reason,
          recipientRoles: ['factory_owner'],
          link: `/cofunding/${offer.publicId}`,
        },
        actor,
      );
      return this.row(tx, offerPublicId);
    });
  }

  // --- partner ---------------------------------------------------------------------------------------------------

  private async partnerOffer(db: Tx, actor: Actor, offerPublicId: string) {
    const offer = await db.cofundingOffer.findUnique({
      where: { publicId: offerPublicId },
      include: OFFER_INCLUDE,
    });
    if (!offer) throw new DomainException('http.not_found');
    await this.scoping.assertInScope(actor, 'factory', offer.factoryId);
    return offer;
  }

  async canDecide(actor: Actor): Promise<boolean> {
    return (await permissionsOf(this.permissions, actor)).has('factory_cofunding.decide');
  }

  async listForPartner(
    actor: Actor,
    q: { factoryId?: string; status?: string; page: number; perPage: number },
  ) {
    const where: Prisma.CofundingOfferWhereInput = {
      ...(await this.scoping.where(actor, 'factory', 'factoryId')),
      ...(q.factoryId && { factory: { publicId: q.factoryId } }),
      ...(q.status && { status: q.status as CofundingOffer['status'] }),
    };
    return Promise.all([
      this.prisma.cofundingOffer.findMany({
        where,
        include: OFFER_INCLUDE,
        orderBy: [{ proposedAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.cofundingOffer.count({ where }),
    ]);
  }

  async getForPartner(actor: Actor, offerPublicId: string) {
    const offer = await this.partnerOffer(this.prisma, actor, offerPublicId);
    const orders = await this.prisma.cofundingContribution.findMany({
      where: { offerId: offer.id },
      orderBy: [{ accruedAt: 'desc' }, { id: 'desc' }],
      take: 50,
      include: {
        order: { select: { orderCode: true } },
        productionJob: { select: { jobNo: true } },
        billingStatementLine: { select: { statement: { select: { bsNumber: true } } } },
      },
    });
    return { offer, orders };
  }

  /** `partner.cofundingOffers.accept` / `decline`. */
  async answer(actor: UserActor, offerPublicId: string, answer: 'accept' | 'decline', reason?: string) {
    if (!(await this.canDecide(actor))) throw new DomainException('auth.forbidden');
    return this.prisma.withTx(async (tx) => {
      const offer = await this.partnerOffer(tx, actor, offerPublicId);
      const now = new Date();
      if (offer.status !== 'proposed')
        throw new DomainException('cofunding.invalid_transition', {
          params: { from: offer.status, action: answer },
        });
      if (now > offer.respondBy) throw new DomainException('cofunding.response_closed');
      const updated = await tx.cofundingOffer.update({
        where: { id: offer.id },
        data: {
          status: answer === 'accept' ? 'accepted' : 'declined',
          answeredById: actor.userId,
          answeredAt: now,
          ...(answer === 'decline' && { declineReason: reason ?? '' }),
          rowVersion: { increment: 1 },
        },
      });
      const snapshot = offer.termsSnapshot as unknown as TermsSnapshot;
      await this.record(
        tx,
        answer === 'accept' ? 'cofunding.offer_accepted' : 'cofunding.offer_declined',
        updated,
        offer.factory.publicId,
        { dealName: snapshot.dealName, ...(reason && { reason }) },
        actor,
      );
      // Staff notification (the proposer's team, Marketing): one row for both answers.
      await this.record(
        tx,
        'cofunding.offer_answered',
        updated,
        offer.factory.publicId,
        {
          dealName: snapshot.dealName,
          answer: answer === 'accept' ? 'ตอบรับ' : 'ปฏิเสธ',
          answerEn: answer === 'accept' ? 'accepted' : 'declined',
          factoryName: factoryName(offer.factory),
          promotionId: offer.promotion.publicId,
          link: `/admin/marketing/promotions/${offer.promotion.publicId}`,
        },
        actor,
      );
      return this.partnerOffer(tx, actor, offerPublicId);
    });
  }

  nextActions(offer: Pick<CofundingOffer, 'status' | 'respondBy'>, canDecide: boolean, now = new Date()) {
    return partnerNextActions(offer, now, canDecide);
  }

  // --- job -------------------------------------------------------------------------------------------------------

  /** Hourly `:35`: unanswered offers past `respondBy` / `validTo` expire; accepted ones past their window end. */
  async expireAndEnd(now = new Date()): Promise<number> {
    const due = await this.prisma.cofundingOffer.findMany({
      where: {
        OR: [
          { status: 'proposed', OR: [{ respondBy: { lt: now } }, { validTo: { lt: now } }] },
          {
            status: 'accepted',
            OR: [{ validTo: { lt: now } }, { promotion: { status: 'ended' } }],
          },
        ],
      },
      include: { factory: { select: { publicId: true } }, promotion: { select: { publicId: true } } },
      take: 500,
    });
    let moved = 0;
    for (const offer of due) {
      try {
        await this.prisma.withTx(async (tx) => {
          const expired = offer.status === 'proposed';
          const { count } = await tx.cofundingOffer.updateMany({
            where: { id: offer.id, status: offer.status },
            data: {
              status: expired ? 'expired' : 'ended',
              ...(!expired && { endedAt: now }),
              rowVersion: { increment: 1 },
            },
          });
          if (count === 0) return;
          await this.record(
            tx,
            expired ? 'cofunding.offer_expired' : 'cofunding.offer_ended',
            offer,
            offer.factory.publicId,
            {
              dealName: (offer.termsSnapshot as unknown as TermsSnapshot).dealName,
              promotionId: offer.promotion.publicId,
              link: `/admin/marketing/promotions/${offer.promotion.publicId}`,
            },
            systemActor('promotions.cofunding_offers'),
          );
          moved += 1;
        });
      } catch (error) {
        this.logger.error(`co-funding offer ${offer.publicId}: ${(error as Error).message}`);
      }
    }
    return moved;
  }

  // --- the funding block (D-506) ---------------------------------------------------------------------------------

  /** `funding` of a capacity deal (see `fundingOf`). */
  async funding(db: Tx, promotionId: bigint) {
    const offers = await db.cofundingOffer.findMany({
      where: { promotionId },
      include: { factory: { select: { legalName: true, tradeName: true } } },
      orderBy: [{ proposedAt: 'asc' }, { id: 'asc' }],
    });
    return fundingOf(offers);
  }

  // --- helpers ---------------------------------------------------------------------------------------------------

  row(db: Tx, offerPublicId: string): Promise<OfferRow> {
    return db.cofundingOffer
      .findUnique({ where: { publicId: offerPublicId }, include: OFFER_INCLUDE })
      .then((r) => {
        if (!r) throw new DomainException('http.not_found');
        return r;
      });
  }

  private record(
    tx: Tx,
    type: string,
    offer: Pick<CofundingOffer, 'publicId' | 'entityId'>,
    factoryPublicId: string,
    extra: Record<string, unknown>,
    actor: Actor,
  ) {
    return this.events.record(
      tx,
      {
        type,
        aggregateType: 'cofunding_offer',
        aggregateId: offer.publicId,
        entityId: offer.entityId,
        payload: { offerId: offer.publicId, factoryId: factoryPublicId, ...extra },
      },
      actor,
    );
  }
}
