import { toBangkokIso } from '@common/time/bangkok';

import { type AdminLoyaltyCampaignDto, type LoyaltyCampaignDto } from './campaigns.dto';
import { type DataRefreshView } from './data-refresh.service';
import { type AdminShowcaseConsentDto, type DataRefreshDto, type ShowcaseConsentDto } from './engagement.dto';
import { type CampaignRow } from './lifecycle.service';
import {
  type AdminPointsEntryDto,
  type AdminReviewDto,
  type LoyaltySummaryDto,
  type PointsEntryDto,
  type PublicReviewDto,
  type ReviewDto,
} from './loyalty.dto';
import { type LedgerRow, type LoyaltyService } from './loyalty.service';
import { type StoreCampaign } from './loyalty-campaigns.service';
import { type ReviewRow } from './reviews.service';
import { type ShowcaseConsentRow, type ShowcaseConsentView } from './showcase-consent.service';

export interface SummaryExtras {
  perks: {
    code: string;
    status: string;
    period: string | null;
    redemptionId: string | null;
    couponExpiresAt: Date | null;
  }[];
  nextTierPerks: string[];
  activeMultipliers: {
    source: string;
    multiplier: string;
    name?: string | null;
    endsOn?: string;
    endsAt?: Date;
  }[];
  maxCombinedMultiplier: string;
  anniversaryMonth: number;
  rewardCoupons: number;
}

export function summaryDto(
  s: Awaited<ReturnType<LoyaltyService['summary']>>,
  x: SummaryExtras,
): LoyaltySummaryDto {
  return {
    ...s,
    perks: x.perks.map((p) => ({
      ...p,
      couponExpiresAt: p.couponExpiresAt ? toBangkokIso(p.couponExpiresAt) : null,
    })),
    nextTierPerks: x.nextTierPerks,
    activeMultipliers: x.activeMultipliers.map((m) => ({
      source: m.source,
      multiplier: m.multiplier,
      ...(m.name !== undefined && { name: m.name }),
      ...(m.endsOn && { endsOn: m.endsOn }),
      ...(m.endsAt && { endsAt: toBangkokIso(m.endsAt) }),
    })),
    maxCombinedMultiplier: x.maxCombinedMultiplier,
    anniversaryMonth: x.anniversaryMonth,
    rewardCoupons: x.rewardCoupons,
    expiringSoon: s.expiringSoon.map((e) => ({ points: e.points, expiresAt: toBangkokIso(e.expiresAt) })),
    bonusLots: s.bonusLots.map((l) => ({ ...l, expiresAt: toBangkokIso(l.expiresAt) })),
    currency: 'THB',
  };
}

export function entryDto(e: LedgerRow): PointsEntryDto {
  return {
    id: e.publicId,
    entryType: e.entryType,
    points: e.points,
    bahtValue: e.bahtValue.toFixed(2),
    status: e.status,
    availableAt: e.availableAt ? toBangkokIso(e.availableAt) : null,
    expiresAt: e.expiresAt ? toBangkokIso(e.expiresAt) : null,
    orderId: e.order?.publicId ?? null,
    orderCode: e.order?.orderCode ?? null,
    groupCode: e.orderGroup?.groupCode ?? null,
    reason: e.reason,
    bonusReason: e.entryType === 'earn_bonus' ? (metaOf(e.meta).reason ?? null) : null,
    multipliers:
      e.entryType === 'earn_order'
        ? withP3Factors(metaOf(e.meta).multipliers)
        : e.entryType === 'earn_bonus' && metaOf(e.meta).reason === 'early_pay'
          ? withP3Factors(metaOf(e.meta).multipliers)
          : null,
    reward: rewardOf(e.rewardRedemption ?? e.rewardReversal ?? null),
    createdAt: toBangkokIso(e.createdAt),
  };
}

/** Staff ledger rows: the store row plus the company a one-off reward was claimed for (D-508). */
export function adminEntryDto(e: LedgerRow): AdminPointsEntryDto {
  return {
    ...entryDto(e),
    companyClaim: e.company ? { companyId: e.company.publicId, legalName: e.company.legalName } : null,
  };
}

function rewardOf(r: { publicId: string; item: { code: string; name: unknown } } | null) {
  if (!r) return null;
  const name = (r.item.name ?? {}) as { th?: string };
  return { redemptionId: r.publicId, code: r.item.code, name: name.th ?? r.item.code };
}

function metaOf(meta: unknown): { reason?: string; multipliers?: unknown } {
  return meta && typeof meta === 'object' ? meta : {};
}

const photoUrl = (id: string) => `/v1/store/catalog/images/${id}`;
const written = (r: ReviewRow, type?: string) =>
  r.pointsEntries
    .filter((e) => e.status !== 'reversed' && (type === undefined || e.entryType === type))
    .reduce((a, e) => a + e.points, 0);

export function reviewDto(r: ReviewRow): ReviewDto {
  return {
    id: r.publicId,
    orderId: r.order.publicId,
    orderCode: r.order.orderCode,
    rating: r.rating,
    comment: r.comment,
    status: r.status,
    rewardPoints: written(r),
    photoRewardPoints: written(r, 'earn_review_photo'),
    photos: r.photos.map((p) => ({ id: p.file.publicId, url: photoUrl(p.file.publicId) })),
    productTypeCode: r.order.productType.code,
    reply: replyOf(r),
    createdAt: toBangkokIso(r.createdAt),
  };
}

function replyOf(r: ReviewRow) {
  return r.replyBody && r.repliedAt ? { body: r.replyBody, repliedAt: toBangkokIso(r.repliedAt) } : null;
}

/** D-265: first name and the initial of the last name ("สมหญิง ท."); one word stays as it is. */
export function abbreviatedName(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '—';
  if (words.length === 1) return words[0]!;
  return `${words[0]} ${[...words.at(-1)!][0]}.`;
}

export function publicReviewDto(r: ReviewRow): PublicReviewDto {
  return {
    id: r.publicId,
    rating: r.rating,
    comment: r.comment,
    reviewerName: abbreviatedName(r.user.displayName),
    productTypeCode: r.order.productType.code,
    productTypeNameTh: r.order.productType.nameTh,
    productTypeNameEn: r.order.productType.nameEn,
    reply: replyOf(r),
    // D-490: only scrubbed photos, and only of a published review (the list serves published reviews only).
    photos:
      r.status === 'published'
        ? r.photos
            .filter((p) => p.file.metadataStrippedAt !== null)
            .map((p) => ({ id: p.file.publicId, url: photoUrl(p.file.publicId) }))
        : [],
    createdAt: toBangkokIso(r.createdAt),
  };
}

export function adminReviewDto(r: ReviewRow): AdminReviewDto {
  return { ...reviewDto(r), customer: { id: r.user.publicId, displayName: r.user.displayName } };
}

/** `store.loyalty.tasks` (API-CHANGES-P1.md): dates in Bangkok offset. */
export function tasksDto(t: {
  tasks: {
    code: string;
    points: number;
    status: string;
    doneAt: Date | null;
    heldReason: string | null;
    recommended: boolean;
    nextDueAt: Date | null;
  }[];
  earnedPoints: number;
  remainingPoints: number;
  capPoints: number;
  capRemainingPoints: number;
  pointValue: string;
}) {
  return {
    tasks: t.tasks.map((task) => ({
      code: task.code,
      points: task.points,
      status: task.status,
      doneAt: task.doneAt ? toBangkokIso(task.doneAt) : null,
      heldReason: task.heldReason,
      recommended: task.recommended,
      nextDueAt: task.nextDueAt ? toBangkokIso(task.nextDueAt) : null,
    })),
    earnedPoints: t.earnedPoints,
    remainingPoints: t.remainingPoints,
    capPoints: t.capPoints,
    capRemainingPoints: t.capRemainingPoints,
    pointValue: t.pointValue,
  };
}

const isoOrNull = (d: Date | null) => (d ? toBangkokIso(d) : null);

export function dataRefreshDto(v: DataRefreshView): DataRefreshDto {
  return { ...v, lastConfirmedAt: isoOrNull(v.lastConfirmedAt), nextDueAt: isoOrNull(v.nextDueAt) };
}

export function showcaseDto(v: ShowcaseConsentView): ShowcaseConsentDto {
  return { ...v, requestedAt: isoOrNull(v.requestedAt), decidedAt: isoOrNull(v.decidedAt) };
}

export function adminShowcaseDto(r: ShowcaseConsentRow): AdminShowcaseConsentDto {
  return {
    id: r.publicId,
    customer: { id: r.user.publicId, displayName: r.user.displayName },
    companyName: r.company?.legalName ?? null,
    status: r.status,
    scope: r.scope,
    doNotUse: r.status === 'withdrawn',
    consentTextVersion: r.consentTextVersion,
    decidedAt: isoOrNull(r.decidedAt),
    withdrawnAt: isoOrNull(r.withdrawnAt),
  };
}

export function campaignDto(c: CampaignRow, lang: 'th' | 'en'): LoyaltyCampaignDto {
  const type = c.reorderReminder?.productType ?? null;
  return {
    id: c.publicId,
    kind: c.kind,
    multiplier: c.multiplier.toFixed(2),
    startsAt: toBangkokIso(c.startsAt),
    endsAt: toBangkokIso(c.endsAt),
    productTypeCode: type?.code ?? null,
    productTypeName: type ? (lang === 'en' ? type.nameEn : type.nameTh) : null,
    reorderOfOrderId: c.reorderReminder?.lastOrder.publicId ?? null,
    reorderOfOrderCode: c.reorderReminder?.lastOrder.orderCode ?? null,
    name: c.name,
    productTypeCodes: c.productTypeCodes.length ? c.productTypeCodes : null,
  };
}

/** A store campaign (D-499): admin rules and the virtual anniversary month carry no reorder fields. */
export function storeCampaignDto(c: StoreCampaign, lang: 'th' | 'en'): LoyaltyCampaignDto {
  if (c.row) return campaignDto(c.row, lang);
  return {
    id: c.id,
    kind: c.kind,
    multiplier: c.multiplier,
    startsAt: toBangkokIso(c.startsAt),
    endsAt: toBangkokIso(c.endsAt),
    productTypeCode: null,
    productTypeName: null,
    reorderOfOrderId: null,
    reorderOfOrderCode: null,
    name: c.name,
    productTypeCodes: c.productTypeCodes,
  };
}

export function adminCampaignDto(c: CampaignRow): AdminLoyaltyCampaignDto {
  return {
    id: c.publicId,
    kind: c.kind,
    status: c.status,
    multiplier: c.multiplier.toFixed(2),
    customer: c.user ? { id: c.user.publicId, displayName: c.user.displayName } : null,
    productTypeCode: c.reorderReminder?.productType.code ?? null,
    startsAt: toBangkokIso(c.startsAt),
    endsAt: toBangkokIso(c.endsAt),
    convertedOrderCode: c.reorderReminder?.convertedOrder?.orderCode ?? null,
    reason: c.reason,
    name: c.name,
    productTypeCodes: c.productTypeCodes.length ? c.productTypeCodes : null,
    audience: (c.audience as Record<string, unknown> | null) ?? null,
    createdBy: c.createdBy ? { id: c.createdBy.publicId, displayName: c.createdBy.displayName } : null,
  };
}

/** Entries written before P3 carry no campaign / anniversary / early-pay factor: they were 1. */
function withP3Factors(m: unknown): PointsEntryDto['multipliers'] {
  if (!m || typeof m !== 'object') return null;
  return {
    campaign: '1.00',
    anniversary: '1.00',
    earlyPay: '1.00',
    budgetCapped: false,
    ...m,
  } as PointsEntryDto['multipliers'];
}
