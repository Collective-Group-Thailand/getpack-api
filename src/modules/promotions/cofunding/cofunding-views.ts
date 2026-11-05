import { MoneyDecimal } from '@common/money/money';
import { toBangkokIso } from '@common/time/bangkok';

import { capReached, termsText } from './cofunding';
import {
  type CapacityDealFundingDto,
  type CofundingContributionDto,
  type CofundingOfferDto,
  type CofundingOfferPartnerDto,
  type CofundingOrderDto,
} from './cofunding.dto';
import { type ContributionRow } from './cofunding-contributions.service';
import { factoryName, type OfferRow, type TermsSnapshot } from './cofunding-offers.service';

const iso = (d: Date | null) => (d ? toBangkokIso(d) : null);

/** An offer as the funding block reads it. */
export interface FundingOfferRow {
  publicId: string;
  status: string;
  mode: 'pct_of_discount' | 'fixed_per_order';
  sharePct: { toString(): string } | null;
  fixedAmount: { toString(): string } | null;
  capAmount: { toFixed(dp: number): string; toString(): string };
  accruedAmount: { toFixed(dp: number): string; toString(): string };
  factory: { legalName: string; tradeName: string | null };
}

/**
 * D-506 `funding` of a capacity deal (`admin.capacityDeals.list`, `admin.promotions.get`, the `capacity_deal_publish`
 * payload): getpack funds 100 % by default; each offer with its status; the factory share to date sums what accrued on
 * offers that were accepted (an offer withdrawn or ended keeps what it accrued).
 */
export function fundingOf(offers: readonly FundingOfferRow[]): CapacityDealFundingDto {
  return {
    defaultFunder: 'getpack',
    offers: offers.map((o) => ({
      offerId: o.publicId,
      factoryName: factoryName(o.factory),
      status: o.status,
      termsText: termsText(o),
      capAmount: o.capAmount.toFixed(2),
      accruedAmount: o.accruedAmount.toFixed(2),
    })),
    acceptedCount: offers.filter((o) => o.status === 'accepted').length,
    factoryShareToDate: offers
      .reduce((a, o) => a.add(o.accruedAmount.toString()), new MoneyDecimal(0))
      .toFixed(2),
  };
}

function base(o: OfferRow) {
  const cap = new MoneyDecimal(o.capAmount.toString());
  const accrued = new MoneyDecimal(o.accruedAmount.toString());
  return {
    id: o.publicId,
    promotionId: o.promotion.publicId,
    factory: { id: o.factory.publicId, name: factoryName(o.factory) },
    mode: o.mode,
    sharePct: o.sharePct?.toFixed(2) ?? null,
    fixedAmount: o.fixedAmount?.toFixed(2) ?? null,
    capAmount: cap.toFixed(2),
    termsText: termsText(o),
    validFrom: toBangkokIso(o.validFrom),
    validTo: toBangkokIso(o.validTo),
    respondBy: toBangkokIso(o.respondBy),
    status: o.status,
    accruedAmount: accrued.toFixed(2),
    capRemaining: MoneyDecimal.max(cap.sub(accrued), 0).toFixed(2),
    capReached: capReached(cap, accrued),
    ordersCount: o._count.contributions,
    note: o.note,
    proposedAt: toBangkokIso(o.proposedAt),
    answeredAt: iso(o.answeredAt),
    declineReason: o.declineReason,
    withdrawReason: o.withdrawReason,
  };
}

/** Admin (Marketing / Finance) view. */
export function offerDto(o: OfferRow): CofundingOfferDto {
  return {
    ...base(o),
    proposedBy: { id: o.proposedBy.publicId, displayName: o.proposedBy.displayName },
    answeredBy: o.answeredBy ? { id: o.answeredBy.publicId, displayName: o.answeredBy.displayName } : null,
    withdrawnAt: iso(o.withdrawnAt),
    rowVersion: o.rowVersion,
  };
}

/** Partner view: no staff names, no other factory, no capacity figure or margin. */
export function partnerOfferDto(o: OfferRow, nextActions: string[]): CofundingOfferPartnerDto {
  const s = o.termsSnapshot as unknown as TermsSnapshot;
  return {
    ...base(o),
    deal: {
      name: s.dealName,
      productTypeCode: s.productTypeCode,
      productTypeName: s.productTypeName,
      weekStart: s.weekStart,
      discountPct: s.discountPct,
      startsAt: toBangkokIso(new Date(s.startsAt)),
      endsAt: s.endsAt ? toBangkokIso(new Date(s.endsAt)) : null,
      status: o.promotion.status,
    },
    nextActions,
  };
}

export function partnerOrderDto(c: {
  order: { orderCode: string };
  productionJob: { jobNo: string };
  billingStatementLine: { statement: { bsNumber: string } } | null;
  discountAmount: { toFixed(dp: number): string };
  shareAmount: { toFixed(dp: number): string };
  status: string;
  capped: boolean;
}): CofundingOrderDto {
  return {
    orderCode: c.order.orderCode,
    jobNumber: c.productionJob.jobNo,
    discountAmount: c.discountAmount.toFixed(2),
    shareAmount: c.shareAmount.toFixed(2),
    status: c.status,
    billingStatementNumber: c.billingStatementLine?.statement.bsNumber ?? null,
    capped: c.capped,
  };
}

export function contributionDto(c: ContributionRow): CofundingContributionDto {
  return {
    id: c.publicId,
    offerId: c.offer.publicId,
    promotionId: c.promotion.publicId,
    factory: { id: c.factory.publicId, name: factoryName(c.factory) },
    orderCode: c.order.orderCode,
    jobNumber: c.productionJob.jobNo,
    discountAmount: c.discountAmount.toFixed(2),
    shareAmount: c.shareAmount.toFixed(2),
    capped: c.capped,
    status: c.status,
    accruedAt: toBangkokIso(c.accruedAt),
    nettedAt: iso(c.nettedAt),
    billingStatementNumber: c.billingStatementLine?.statement.bsNumber ?? null,
    reversedAt: iso(c.reversedAt),
    reverseReason: c.reverseReason,
    refundedAt: iso(c.refundedAt),
  };
}
