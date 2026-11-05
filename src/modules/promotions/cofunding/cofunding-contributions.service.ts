import { systemActor } from '@common/context/actor';
import { formatMoney, MoneyDecimal, type MoneyValue } from '@common/money/money';
import { bangkokDate } from '@common/time/bangkok';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type CofundingContribution, type Prisma } from '@generated/prisma/client';
import { Injectable } from '@nestjs/common';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';

import { accrualOf, capReached, COFUNDING_LINE_TH, countsOrder, nettable } from './cofunding';
import { type TermsSnapshot } from './cofunding-offers.service';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const ACTOR = systemActor('promotions.cofunding');
type ReverseReason = NonNullable<CofundingContribution['reverseReason']>;

export const CONTRIBUTION_INCLUDE = {
  factory: { select: { publicId: true, legalName: true, tradeName: true } },
  offer: { select: { publicId: true } },
  promotion: { select: { publicId: true } },
  order: { select: { orderCode: true } },
  productionJob: { select: { jobNo: true } },
  billingStatementLine: { select: { statement: { select: { bsNumber: true } } } },
} as const satisfies Prisma.CofundingContributionInclude;
export type ContributionRow = Prisma.CofundingContributionGetPayload<{
  include: typeof CONTRIBUTION_INCLUDE;
}>;

/** The goods receipt being netted: its order, factory, PO and the balance payable just created. */
export interface NettingInput {
  orderId: bigint;
  factoryId: bigint;
  goodsReceiptId: bigint;
  grNumber: string;
  payable: { id: bigint; openNetAmount: MoneyValue; whtBaseHire: MoneyValue } | null;
  at: Date;
}

/**
 * D-506 factory co-funding shares, one per order × deal. Accrued when the funding factory accepts the order's
 * production job (`production_job.accepted`, the order placed while its accepted offer counted, under a row lock on the
 * offer and its cap); reversed before netting when the job is reassigned or rejected or the order is cancelled or fully
 * refunded; netted at the goods receipt (inside `delivery.reconciled`, `purchasing.service.ts`) as the billing-statement
 * line "ส่วนร่วมส่วนลด (co-funding)" bounded by that order's payable (P20F); refunded after netting as a
 * `cofunding_refund` payable (P20FR, paid as a balance by P17). A share is never applied to an order the factory did not
 * produce, and routing never reads offers or contributions.
 */
@Injectable()
export class CofundingContributionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEvents,
  ) {}

  // --- accrue ----------------------------------------------------------------------------------------------------

  @OnDomainEvent('production_job.accepted', { consumer: 'promotions.cofunding_accrue' })
  async onJobAccepted(event: DomainEventEnvelope, tx: Tx): Promise<number> {
    const job = await tx.productionJob.findUnique({
      where: { publicId: event.aggregateId },
      include: { order: true },
    });
    if (!job || job.order.status === 'cancelled' || job.order.cancelledAt) return 0;
    const at = new Date(event.occurredAt);
    const discounts = await tx.orderDiscount.findMany({
      where: { orderId: job.orderId, promotion: { origin: 'capacity_deal' } },
      select: { promotionId: true, orderLineId: true, amount: true, cappedAmount: true },
    });
    const promotionIds = [
      ...new Set(discounts.map((d) => d.promotionId).filter((p): p is bigint => p !== null)),
    ];
    let accrued = 0;
    for (const promotionId of promotionIds) {
      // One accepted offer per deal × factory (partial unique of live offers); lock it for the cap.
      const [locked] = await tx.$queryRaw<{ id: bigint }[]>`
        SELECT id FROM cofunding_offers
         WHERE promotion_id = ${promotionId} AND factory_id = ${job.factoryId} AND status = 'accepted'
         FOR UPDATE`;
      if (!locked) continue;
      const offer = await tx.cofundingOffer.findUniqueOrThrow({
        where: { id: locked.id },
        include: { factory: { select: { publicId: true } }, promotion: { select: { publicId: true } } },
      });
      if (!countsOrder(offer, job.order.createdAt)) continue;
      const live = await tx.cofundingContribution.count({
        where: { orderId: job.orderId, promotionId, status: { in: ['accrued', 'netted'] } },
      });
      if (live > 0) continue;
      // The deal's discount on the lines this job produces (all of the order's deal discount without a line).
      const mine = discounts.filter(
        (d) =>
          d.promotionId === promotionId &&
          (job.orderLineId === null || d.orderLineId === null || d.orderLineId === job.orderLineId),
      );
      const discount = mine.reduce((a, d) => a.add(D(d.amount).sub(d.cappedAmount.toString())), D(0));
      const share = accrualOf(offer, discount, offer.accruedAmount);
      if (!share) continue;
      const contribution = await tx.cofundingContribution.create({
        data: {
          entityId: offer.entityId,
          offerId: offer.id,
          promotionId,
          factoryId: job.factoryId,
          orderId: job.orderId,
          productionJobId: job.id,
          discountAmount: share.discount,
          shareAmount: share.share,
          capped: share.capped,
          accruedAt: at,
        },
      });
      const accruedNow = D(offer.accruedAmount).add(share.share);
      const reached = capReached(offer.capAmount, accruedNow);
      await tx.cofundingOffer.update({
        where: { id: offer.id },
        data: {
          accruedAmount: formatMoney(accruedNow),
          ...(reached && !offer.capReachedAt && { capReachedAt: at }),
          rowVersion: { increment: 1 },
        },
      });
      await this.record(tx, 'cofunding.contribution_accrued', contribution, {
        offerId: offer.publicId,
        orderCode: job.order.orderCode,
        shareAmount: share.share,
        capped: share.capped,
      });
      if (reached && !offer.capReachedAt) {
        const snapshot = offer.termsSnapshot as unknown as TermsSnapshot;
        await this.events.record(
          tx,
          {
            type: 'cofunding.cap_reached',
            aggregateType: 'cofunding_offer',
            aggregateId: offer.publicId,
            entityId: offer.entityId,
            payload: {
              offerId: offer.publicId,
              factoryId: offer.factory.publicId,
              dealName: snapshot.dealName,
              promotionId: offer.promotion.publicId,
              capAmount: offer.capAmount.toFixed(2),
              recipientRoles: ['factory_owner'],
              link: `/cofunding/${offer.publicId}`,
            },
          },
          ACTOR,
        );
      }
      accrued += 1;
    }
    return accrued;
  }

  // --- reverse / refund ------------------------------------------------------------------------------------------

  @OnDomainEvent(['production_job.reassigned', 'production_job.rejected'], {
    consumer: 'promotions.cofunding_job_withdrawn',
  })
  async onJobWithdrawn(event: DomainEventEnvelope, tx: Tx): Promise<number> {
    const jobPublicId =
      event.type === 'production_job.reassigned'
        ? (event.payload as { fromJobId?: string }).fromJobId
        : event.aggregateId;
    if (!jobPublicId) return 0;
    const job = await tx.productionJob.findUnique({ where: { publicId: jobPublicId }, select: { id: true } });
    if (!job) return 0;
    const reason: ReverseReason =
      event.type === 'production_job.reassigned' ? 'job_reassigned' : 'job_rejected';
    const rows = await tx.cofundingContribution.findMany({
      where: { productionJobId: job.id, status: 'accrued' },
    });
    for (const c of rows) await this.reverse(tx, c, reason, new Date(event.occurredAt));
    return rows.length;
  }

  @OnDomainEvent('order.cancelled', { consumer: 'promotions.cofunding_order_cancelled' })
  async onOrderCancelled(event: DomainEventEnvelope, tx: Tx): Promise<number> {
    const order = await tx.order.findUnique({ where: { publicId: event.aggregateId }, select: { id: true } });
    if (!order) return 0;
    return this.unwind(tx, order.id, 'order_cancelled', new Date(event.occurredAt));
  }

  @OnDomainEvent('refund.succeeded', { consumer: 'promotions.cofunding_refund' })
  async onRefund(event: DomainEventEnvelope, tx: Tx): Promise<number> {
    const refund = await tx.refund.findUnique({
      where: { publicId: event.aggregateId },
      include: { payment: true },
    });
    if (!refund) return 0;
    const orders = refund.orderId
      ? await tx.order.findMany({ where: { id: refund.orderId } })
      : refund.payment.orderGroupId
        ? await tx.order.findMany({ where: { orderGroupId: refund.payment.orderGroupId } })
        : [];
    let n = 0;
    for (const order of orders) {
      if (await this.fullyRefunded(tx, order))
        n += await this.unwind(tx, order.id, 'order_refunded', new Date(event.occurredAt));
    }
    return n;
  }

  /** Every refund of the order (its own, plus its share of group refunds by gross) covers its gross. */
  async fullyRefunded(
    tx: Tx,
    order: { id: bigint; orderGroupId: bigint; grossAmount: { toString(): string } },
  ) {
    const [siblings, refunds] = await Promise.all([
      tx.order.findMany({ where: { orderGroupId: order.orderGroupId }, select: { grossAmount: true } }),
      tx.refund.findMany({
        where: {
          status: 'succeeded',
          OR: [{ orderId: order.id }, { orderId: null, payment: { orderGroupId: order.orderGroupId } }],
        },
        select: { orderId: true, amount: true },
      }),
    ]);
    const groupGross = siblings.reduce((a, o) => a.add(o.grossAmount.toString()), D(0));
    const gross = D(order.grossAmount);
    const refunded = refunds.reduce(
      (a, r) =>
        a.add(
          r.orderId === order.id
            ? D(r.amount)
            : groupGross.gt(0)
              ? D(r.amount).mul(gross).div(groupGross)
              : D(0),
        ),
      D(0),
    );
    return gross.gt(0) && refunded.gte(gross);
  }

  /** Before netting a share is reversed; after netting it is refunded through a payable. */
  private async unwind(tx: Tx, orderId: bigint, reason: ReverseReason, at: Date): Promise<number> {
    const rows = await tx.cofundingContribution.findMany({
      where: { orderId, status: { in: ['accrued', 'netted'] } },
    });
    for (const c of rows) {
      if (c.status === 'accrued') await this.reverse(tx, c, reason, at);
      else await this.refund(tx, c, at);
    }
    return rows.length;
  }

  private async reverse(tx: Tx, c: CofundingContribution, reason: ReverseReason, at: Date): Promise<void> {
    const { count } = await tx.cofundingContribution.updateMany({
      where: { id: c.id, status: 'accrued' },
      data: { status: 'reversed', reversedAt: at, reverseReason: reason },
    });
    if (count === 0) return;
    await this.releaseCap(tx, c.offerId, c.shareAmount);
    await this.record(tx, 'cofunding.contribution_reversed', c, {
      reason,
      shareAmount: c.shareAmount.toFixed(2),
    });
  }

  /** P20FR: the netted share comes back as a `cofunding_refund` payable, eligible now, VAT 0, WHT bases 0. */
  private async refund(tx: Tx, c: CofundingContribution, at: Date): Promise<void> {
    const facts = await this.facts(tx, c);
    const payable = await tx.payableItem.create({
      data: {
        entityId: c.entityId,
        vendorId: facts.vendorId,
        source: 'cofunding_refund',
        orderId: c.orderId,
        goodsReceiptId: c.goodsReceiptId,
        cofundingContributionId: c.id,
        netAmount: c.shareAmount.toFixed(2),
        vatAmount: '0.00',
        openNetAmount: c.shareAmount.toFixed(2),
        openVatAmount: '0.00',
        eligibleAt: at,
        status: 'eligible',
      },
    });
    const { count } = await tx.cofundingContribution.updateMany({
      where: { id: c.id, status: 'netted' },
      data: { status: 'refunded', refundedAt: at, refundPayableItemId: payable.id },
    });
    if (count === 0) throw new Error(`co-funding contribution ${c.publicId} moved meanwhile`);
    await this.record(tx, 'cofunding.contribution_refunded', c, {
      ...facts.payload,
      shareAmount: c.shareAmount.toFixed(2),
      refundedOn: bangkokDate(at),
      payableItemId: payable.publicId,
    });
  }

  // --- net at the goods receipt ----------------------------------------------------------------------------------

  /**
   * Called by `purchasing.service.ts` inside `delivery.reconciled`, after the balance payable and before the billing
   * statement: each accrued share of the order whose factory is the receipt's is cut to the payable's open net
   * (`capped`), reduces the payable's open net and its hire-of-work WHT base, and returns the statement lines to add
   * (net −share, VAT 0). The contributions are linked to their lines by `linkLines` once the statement exists.
   */
  async netForGoodsReceipt(tx: Tx, input: NettingInput) {
    const rows = await tx.cofundingContribution.findMany({
      where: { orderId: input.orderId, factoryId: input.factoryId, status: 'accrued' },
      include: { promotion: { select: { name: true } } },
      orderBy: { id: 'asc' },
    });
    const out: { contributionId: bigint; description: string; share: MoneyValue }[] = [];
    let open = input.payable ? D(input.payable.openNetAmount) : D(0);
    let hire = input.payable ? D(input.payable.whtBaseHire) : D(0);
    for (const c of rows) {
      const cut = nettable(c.shareAmount, open);
      if (!cut.share.gt(0)) {
        // Nothing left to net it from: getpack funds it (never carried to another payable).
        await this.reverse(tx, c, 'no_payable', input.at);
        continue;
      }
      open = open.sub(cut.share);
      hire = MoneyDecimal.max(hire.sub(cut.share), 0);
      if (cut.capped) await this.releaseCap(tx, c.offerId, D(c.shareAmount).sub(cut.share));
      await tx.cofundingContribution.update({
        where: { id: c.id },
        data: { shareAmount: cut.share.toFixed(2), capped: c.capped || cut.capped },
      });
      out.push({
        contributionId: c.id,
        description: `${COFUNDING_LINE_TH} — ${c.promotion.name}`,
        share: cut.share,
      });
    }
    if (input.payable && out.length > 0)
      await tx.payableItem.update({
        where: { id: input.payable.id },
        data: {
          openNetAmount: formatMoney(open),
          whtBaseHire: formatMoney(hire),
          rowVersion: { increment: 1 },
        },
      });
    return out;
  }

  /** After the statement is created (its co-funding lines name their contribution): each share `netted`, then P20F. */
  async linkLines(tx: Tx, input: NettingInput, statementId: bigint): Promise<void> {
    const lines = await tx.billingStatementLine.findMany({
      where: { statementId, cofundingContributionId: { not: null } },
      select: { id: true, cofundingContributionId: true },
    });
    for (const l of lines) {
      const c = await tx.cofundingContribution.update({
        where: { id: l.cofundingContributionId! },
        data: {
          status: 'netted',
          nettedAt: input.at,
          goodsReceiptId: input.goodsReceiptId,
          billingStatementLineId: l.id,
        },
      });
      const facts = await this.facts(tx, c);
      await this.record(tx, 'cofunding.contribution_netted', c, {
        ...facts.payload,
        shareAmount: c.shareAmount.toFixed(2),
        nettedOn: bangkokDate(input.at),
        grNumber: input.grNumber,
      });
    }
  }

  // --- reads -----------------------------------------------------------------------------------------------------

  async list(q: {
    promotionId?: string;
    offerId?: string;
    factoryId?: string;
    status?: string;
    from?: string;
    to?: string;
    page: number;
    perPage: number;
  }) {
    const where: Prisma.CofundingContributionWhereInput = {
      ...(q.promotionId && { promotion: { publicId: q.promotionId } }),
      ...(q.offerId && { offer: { publicId: q.offerId } }),
      ...(q.factoryId && { factory: { publicId: q.factoryId } }),
      ...(q.status && { status: q.status as CofundingContribution['status'] }),
      ...((q.from || q.to) && {
        accruedAt: {
          ...(q.from && { gte: new Date(`${q.from}T00:00:00+07:00`) }),
          ...(q.to && { lt: new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86_400_000) }),
        },
      }),
    };
    return Promise.all([
      this.prisma.cofundingContribution.findMany({
        where,
        include: CONTRIBUTION_INCLUDE,
        orderBy: [{ accruedAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.cofundingContribution.count({ where }),
    ]);
  }

  // --- helpers ---------------------------------------------------------------------------------------------------

  private async releaseCap(tx: Tx, offerId: bigint, amount: { toString(): string }) {
    await tx.$executeRaw`
      UPDATE cofunding_offers SET accrued_amount = GREATEST(accrued_amount - ${D(amount).toFixed(2)}::numeric, 0),
             row_version = row_version + 1, updated_at = now()
       WHERE id = ${offerId}`;
  }

  /** The posting facts of a share (P20F / P20FR dims). */
  private async facts(tx: Tx, c: CofundingContribution) {
    const [order, factory, promotion] = await Promise.all([
      tx.order.findUniqueOrThrow({
        where: { id: c.orderId },
        select: { publicId: true, orderCode: true, productType: { select: { publicId: true } } },
      }),
      tx.factory.findUniqueOrThrow({
        where: { id: c.factoryId },
        select: { publicId: true, vendorId: true, vendor: { select: { publicId: true } } },
      }),
      tx.promotion.findUniqueOrThrow({ where: { id: c.promotionId }, select: { publicId: true } }),
    ]);
    return {
      vendorId: factory.vendorId,
      payload: {
        contributionId: c.publicId,
        orderId: order.publicId,
        orderCode: order.orderCode,
        productTypeId: order.productType.publicId,
        vendorId: factory.vendor.publicId,
        factoryId: factory.publicId,
        promotionId: promotion.publicId,
      },
    };
  }

  private record(tx: Tx, type: string, c: CofundingContribution, payload: Record<string, unknown>) {
    return this.events.record(
      tx,
      {
        type,
        aggregateType: 'cofunding_contribution',
        aggregateId: c.publicId,
        entityId: c.entityId,
        payload: { contributionId: c.publicId, ...payload },
      },
      ACTOR,
    );
  }
}
