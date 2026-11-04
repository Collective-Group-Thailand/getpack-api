import { toBangkokIso } from '@common/time/bangkok';
import { benefitSummary } from '@modules/promotions/benefit-summary';

import {
  type AdminRedemptionDto,
  type AdminRewardItemDto,
  type RewardItemDto,
  type RewardRedemptionDto,
} from './rewards.dto';
import { type RedemptionRow, type RewardItemRow, type StoreRewardItem } from './rewards.service';

const text = (v: unknown, lang: 'th' | 'en'): string => {
  const o = (v ?? {}) as { th?: string | null; en?: string | null };
  return (lang === 'en' ? o.en : o.th) ?? o.th ?? '';
};

export function rewardItemDto(i: StoreRewardItem): RewardItemDto {
  return { ...i, nextAvailableAt: i.nextAvailableAt ? toBangkokIso(i.nextAvailableAt) : null };
}

export function redemptionDto(
  r: RedemptionRow,
  lang: 'th' | 'en',
  balanceAfter: number | null = null,
): RewardRedemptionDto {
  return {
    id: r.publicId,
    item: { code: r.item.code, name: text(r.item.name, lang), kind: r.item.kind },
    source: r.source,
    pointsSpent: r.pointsSpent,
    balanceAfter,
    status: r.status,
    coupon: { code: r.couponCode.code, expiresAt: toBangkokIso(r.expiresAt) },
    cancellableUntil: r.cancellableUntil ? toBangkokIso(r.cancellableUntil) : null,
    usedOrderCode: r.usedOrder?.orderCode ?? null,
    perkPeriod: r.perkPeriod,
    createdAt: toBangkokIso(r.createdAt),
  };
}

export function adminRedemptionDto(r: RedemptionRow): AdminRedemptionDto {
  return {
    ...redemptionDto(r, 'th'),
    customer: { id: r.user.publicId, displayName: r.user.displayName },
    cancelledAt: r.cancelledAt ? toBangkokIso(r.cancelledAt) : null,
    cancelReason: r.cancelReason,
    bahtValue: r.bahtValue.toFixed(2),
  };
}

export function adminRewardItemDto(i: RewardItemRow, redemptions30d = 0): AdminRewardItemDto {
  const name = (i.name ?? {}) as { th: string; en?: string | null };
  const description = (i.description ?? {}) as { th?: string | null; en?: string | null };
  return {
    id: i.publicId,
    code: i.code,
    kind: i.kind,
    name: { th: name.th, en: name.en ?? null },
    description: { th: description.th ?? null, en: description.en ?? null },
    costPoints: i.costPoints,
    value: i.value as Record<string, unknown>,
    valueTextTh: benefitSummary(i.value).th,
    constraints: (i.constraints ?? {}) as AdminRewardItemDto['constraints'],
    tierRequired: i.tierRequired,
    validityDays: i.validityDays,
    activeFrom: toBangkokIso(i.activeFrom),
    activeTo: i.activeTo ? toBangkokIso(i.activeTo) : null,
    status: i.status,
    sortOrder: i.sortOrder,
    promotionId: i.promotion.publicId,
    redemptions30d,
    updatedAt: toBangkokIso(i.updatedAt),
  };
}
