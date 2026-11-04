import { bangkokDate } from '@common/time/bangkok';
import { type Tx } from '@database/prisma.service';

/**
 * Promotion audiences (conditions v2, D-494; API-CHANGES-P2.md "Conditions v2"), pure except `loadAudienceFacts`.
 * Every audience key that is present must hold (AND); inside a key any listed value matches (OR).
 */

export const PACKAGING_CATEGORIES = [
  'food',
  'beverage',
  'cosmetics',
  'apparel',
  'electronics',
  'ecommerce',
  'industrial',
  'other',
] as const;
export const AUDIENCE_TIERS = ['member', 'silver', 'gold', 'platinum'] as const;
export const FOR_YOU_REASONS = ['new_customer', 'tier', 'ordered_product_type'] as const;
export type ForYouReason = (typeof FOR_YOU_REASONS)[number];

export interface Audience {
  newCustomer?: boolean;
  tiers?: string[];
  businessTypes?: string[];
  inactiveDaysGte?: number;
  orderedProductTypeCodes?: string[];
}

/** What a customer is, for audiences: computed once per checkout or deals list. */
export interface AudienceFacts {
  /** No paid order yet (the engine's `segment = new`). */
  newCustomer: boolean;
  tier: string;
  /** Packaging-profile categories; null without a packaging profile (never matches `businessTypes`). */
  businessTypes: string[] | null;
  /** Whole Bangkok days since the last paid order; null without one (never matches `inactiveDaysGte`). */
  inactiveDays: number | null;
  /** Product types of the paid orders (the company's when ordering for a company). */
  orderedProductTypeCodes: string[];
}

/** The audience keys a customer fails (empty = matches). */
export function audienceFailures(a: Audience, f: AudienceFacts): (keyof Audience)[] {
  const failed: (keyof Audience)[] = [];
  if (a.newCustomer !== undefined && a.newCustomer !== f.newCustomer) failed.push('newCustomer');
  if (a.tiers?.length && !a.tiers.includes(f.tier)) failed.push('tiers');
  if (a.businessTypes?.length && !(f.businessTypes ?? []).some((b) => a.businessTypes!.includes(b)))
    failed.push('businessTypes');
  if (a.inactiveDaysGte !== undefined && (f.inactiveDays === null || f.inactiveDays < a.inactiveDaysGte))
    failed.push('inactiveDaysGte');
  if (
    a.orderedProductTypeCodes?.length &&
    !f.orderedProductTypeCodes.some((c) => a.orderedProductTypeCodes!.includes(c))
  )
    failed.push('orderedProductTypeCodes');
  return failed;
}

export function matchesAudience(a: Audience | undefined, f: AudienceFacts | null): boolean {
  if (!a || Object.keys(a).length === 0) return true;
  if (!f) return false;
  return audienceFailures(a, f).length === 0;
}

/**
 * Whether a deal is in the caller's "สำหรับคุณ" tab and the reason the card may show. Signed in: deals whose audience
 * the caller matches, and audience-free deals for product types the caller ordered. Signed out: `newCustomer` deals
 * and deals with no audience. A deal matched only on business type or inactivity is listed without a reason — the
 * reason never names an internal attribute (D-494).
 */
export function forYouOf(
  conditions: { audience?: Audience; productTypeCodes?: string[] },
  facts: AudienceFacts | null,
): { forYou: boolean; reason: ForYouReason | null } {
  const a = conditions.audience;
  const has = a !== undefined && Object.keys(a).length > 0;
  if (!facts) {
    if (!has) return { forYou: true, reason: null };
    const onlyNew = a.newCustomer === true && Object.keys(a).length === 1;
    return onlyNew ? { forYou: true, reason: 'new_customer' } : { forYou: false, reason: null };
  }
  if (has) {
    if (!matchesAudience(a, facts)) return { forYou: false, reason: null };
    if (a.orderedProductTypeCodes?.length) return { forYou: true, reason: 'ordered_product_type' };
    if (a.tiers?.length) return { forYou: true, reason: 'tier' };
    if (a.newCustomer === true) return { forYou: true, reason: 'new_customer' };
    return { forYou: true, reason: null };
  }
  const types = conditions.productTypeCodes ?? [];
  if (types.length && types.some((t) => facts.orderedProductTypeCodes.includes(t)))
    return { forYou: true, reason: 'ordered_product_type' };
  return { forYou: false, reason: null };
}

const DAY_MS = 86_400_000;

/** Loads a customer's audience facts (one round of queries; cached by the caller for the request). */
export async function loadAudienceFacts(
  db: Tx,
  userId: bigint,
  at: Date,
  companyId: bigint | null = null,
): Promise<AudienceFacts> {
  const [groups, membership, profile, paid] = await Promise.all([
    db.orderGroup.findMany({
      where: {
        customerUserId: userId,
        status: { notIn: ['cancelled', 'waiting_payment', 'pending_company_approval'] },
      },
      select: { id: true },
      take: 1,
    }),
    db.loyaltyMembership.findUnique({ where: { userId }, select: { tier: true } }),
    db.packagingProfile.findUnique({ where: { userId }, select: { productCategories: true } }),
    db.order.findMany({
      where: {
        paidForProductionAt: { not: null },
        status: { not: 'cancelled' },
        OR: [{ customerUserId: userId }, ...(companyId ? [{ orderGroup: { companyId } }] : [])],
      },
      select: { createdAt: true, productType: { select: { code: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
  ]);
  const last = paid[0]?.createdAt ?? null;
  return {
    newCustomer: groups.length === 0,
    tier: membership?.tier ?? 'member',
    businessTypes: profile ? profile.productCategories : null,
    inactiveDays: last
      ? Math.round(
          (Date.parse(`${bangkokDate(at)}T00:00:00Z`) - Date.parse(`${bangkokDate(last)}T00:00:00Z`)) /
            DAY_MS,
        )
      : null,
    orderedProductTypeCodes: [...new Set(paid.map((o) => o.productType.code))],
  };
}

/** Distinct product types among a cart's product lines (`cartProductTypeCountGte`). */
export function productTypeCount(lines: readonly { lineType: string; productTypeCode: string }[]): number {
  return new Set(lines.filter((l) => l.lineType === 'product').map((l) => l.productTypeCode)).size;
}

/**
 * Words a display text may not carry when they name an audience attribute (publish guard `audience_words`, D-494):
 * no deal says "for customers who stopped ordering" or names a business type.
 */
export const AUDIENCE_WORDS: readonly string[] = [
  'ไม่ได้สั่ง',
  'ห่างหาย',
  'หายไป',
  'ไม่ได้ซื้อ',
  'inactive',
  'lapsed',
  'ประเภทธุรกิจ',
  'business type',
  'ธุรกิจอาหาร',
  'ธุรกิจเครื่องสำอาง',
];
