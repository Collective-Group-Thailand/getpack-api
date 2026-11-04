import { type Prisma, type PrismaClient } from '../../../src/generated/prisma/client';

type Tx = Prisma.TransactionClient;

/** Reason of the UAT-only version that switches the D-484 quote recovery on (idempotency marker too). */
export const UAT_QUOTE_RECOVERY_REASON = 'UAT rehearsal: quote recovery enabled (D-484, API-CHANGES-P15.md)';

/**
 * P1.5 (API-CHANGES-P15.md "Quote recovery"): `promotions.quote_recovery` is disabled in every environment by the
 * reference seed; the UAT rehearsal adds ONE approved, effective-dated version from now with `enabled: true` and the
 * other values of the version in force. Never over a version someone is deciding (pending), never twice (the reason
 * marks the UAT version), never when the value in force is already enabled.
 */
export async function enableUatQuoteRecovery(tx: Tx): Promise<number> {
  const setting = await tx.setting.findFirst({
    where: { key: 'promotions.quote_recovery', scopeType: 'platform' },
  });
  if (!setting) return 0;
  const pending = await tx.settingVersion.count({
    where: { settingId: setting.id, status: { in: ['draft', 'proposed', 'pending_acceptance'] } },
  });
  if (pending > 0) return 0;
  if (
    await tx.settingVersion.findFirst({ where: { settingId: setting.id, reason: UAT_QUOTE_RECOVERY_REASON } })
  )
    return 0;
  const now = new Date();
  const [last, inForce] = await Promise.all([
    tx.settingVersion.findFirst({ where: { settingId: setting.id }, orderBy: { versionNo: 'desc' } }),
    tx.settingVersion.findFirst({
      where: { settingId: setting.id, status: 'approved', effectiveFrom: { lte: now } },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
    }),
  ]);
  const value = (inForce?.value ?? {}) as Record<string, unknown>;
  if (value['enabled'] === true) return 0;
  await tx.settingVersion.create({
    data: {
      settingId: setting.id,
      versionNo: (last?.versionNo ?? 0) + 1,
      effectiveFrom: now,
      status: 'approved',
      value: { day1: 3, day2: 6, coupon: 'free_shipping', couponValidityDays: 7, ...value, enabled: true },
      reason: UAT_QUOTE_RECOVERY_REASON,
      decidedAt: now,
    },
  });
  return 1;
}

interface Text {
  th: string;
  en: string;
}

export interface UatDeal {
  slug: string;
  /** Internal name, prefixed "UAT · " (the store shows `display.headline`). */
  name: string;
  kind: 'coupon' | 'automatic';
  /** The one shared code of a coupon deal. */
  code?: string;
  priority: number;
  stacking: 'exclusive' | 'stackable' | 'best_of';
  stackGroup?: string;
  startsAt: string;
  endsAt: string | null;
  conditions: Record<string, unknown>;
  benefit: Record<string, unknown>;
  usageLimitPerCustomer?: number;
  display: { headline: Text; subline: Text | null; badge: Text | null; terms: Text; featured: boolean };
}

/**
 * Rehearsal deals in the Stitch copy (stitch/STITCH-NOTES.md: BOX10, ส่งฟรี, ฿300, แต้ม ×2): all **hidden** and active,
 * so Marketing rehearses the publish flow (visibility → public) on UAT. Thai copy carries no factory word, no margin
 * and no "ทันที" (D-481); amounts are rehearsal values, not offers.
 */
export const UAT_DEALS: readonly UatDeal[] = [
  {
    slug: 'box10-corrugated',
    name: 'UAT · BOX10 กล่องลูกฟูก ลด 10%',
    kind: 'coupon',
    code: 'BOX10',
    priority: 100,
    stacking: 'stackable',
    stackGroup: 'product',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-12-31T23:59:59+07:00',
    conditions: { productTypeCodes: ['corrugated'], minQuantity: 1000 },
    benefit: { type: 'percent', pct: '10', maxAmount: '1500.00' },
    usageLimitPerCustomer: 1,
    display: {
      headline: { th: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%', en: '10% off 1,000+ corrugated boxes' },
      subline: { th: 'ใช้กับกล่องลูกฟูกทุกแบบในตะกร้า', en: 'On every corrugated box in your cart' },
      badge: { th: 'ดีลเด่น', en: 'Featured' },
      terms: {
        th: 'ลดสูงสุด ฿1,500 ต่อคำสั่งซื้อ ใช้ได้ 1 ครั้งต่อบัญชี ราคาสินค้ารวม VAT แล้ว',
        en: 'Up to ฿1,500 per order, once per account; prices include VAT',
      },
      featured: true,
    },
  },
  {
    slug: 'free-shipping-5000',
    name: 'UAT · SHIP5K ส่งฟรีเมื่อสั่งครบ ฿5,000',
    kind: 'coupon',
    code: 'SHIP5K',
    priority: 110,
    stacking: 'stackable',
    stackGroup: 'shipping',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-12-31T23:59:59+07:00',
    conditions: { minOrderValue: '5000.00' },
    benefit: { type: 'free_shipping' },
    display: {
      headline: { th: 'ส่งฟรีเมื่อสั่งครบ ฿5,000', en: 'Free shipping on orders from ฿5,000' },
      subline: {
        th: 'จัดส่งทั่วประเทศตามพื้นที่บริการของ getpack',
        en: "Nationwide, within getpack's delivery areas",
      },
      badge: null,
      terms: {
        th: 'ยอดสินค้ารวม VAT ตั้งแต่ ฿5,000 ขึ้นไป ใช้ร่วมกับโค้ดส่วนลดสินค้าได้',
        en: 'Goods from ฿5,000 incl. VAT; combines with product discount codes',
      },
      featured: false,
    },
  },
  {
    slug: 'label8',
    name: 'UAT · LABEL8 สติ๊กเกอร์และฉลาก ลด 8%',
    kind: 'coupon',
    code: 'LABEL8',
    priority: 120,
    stacking: 'stackable',
    stackGroup: 'product',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-11-30T23:59:59+07:00',
    conditions: { productTypeCodes: ['label_sticker'] },
    benefit: { type: 'percent', pct: '8', maxAmount: '800.00' },
    usageLimitPerCustomer: 1,
    display: {
      headline: { th: 'สติ๊กเกอร์และฉลาก ลด 8%', en: '8% off labels and stickers' },
      subline: null,
      badge: null,
      terms: {
        th: 'ลดสูงสุด ฿800 ใช้ได้ 1 ครั้งต่อบัญชี ใช้ร่วมกับ BOX10 ไม่ได้',
        en: 'Up to ฿800, once per account; not with BOX10',
      },
      featured: false,
    },
  },
  {
    slug: 'welcome-300',
    name: 'UAT · WELCOME300 ลูกค้าใหม่ ลด ฿300',
    kind: 'coupon',
    code: 'WELCOME300',
    priority: 90,
    stacking: 'best_of',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: null,
    conditions: { firstOrderOnly: true, minOrderValue: '3000.00' },
    benefit: { type: 'fixed', amount: '300.00' },
    usageLimitPerCustomer: 1,
    display: {
      headline: { th: 'สั่งครั้งแรก ลด ฿300', en: '฿300 off your first order' },
      subline: { th: 'เมื่อสั่งครบ ฿3,000', en: 'On orders from ฿3,000' },
      badge: null,
      terms: {
        th: 'สำหรับคำสั่งซื้อแรกของบัญชี ยอดสินค้ารวม VAT ตั้งแต่ ฿3,000',
        en: "Your account's first order; goods from ฿3,000 incl. VAT",
      },
      featured: false,
    },
  },
  {
    slug: 'points-x2-folding',
    name: 'UAT · แต้ม ×2 กล่องกระดาษแข็ง',
    kind: 'automatic',
    priority: 130,
    stacking: 'stackable',
    stackGroup: 'points',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-12-31T23:59:59+07:00',
    conditions: { productTypeCodes: ['folding_carton'] },
    benefit: { type: 'points_multiplier', multiplier: '2' },
    display: {
      headline: { th: 'กล่องกระดาษแข็ง รับแต้ม ×2', en: 'Double points on folding cartons' },
      subline: { th: 'ไม่ต้องใช้โค้ด', en: 'No code needed' },
      badge: null,
      terms: {
        th: 'แต้มเพิ่มเป็นสองเท่าเมื่อชำระเงินครบ ตามเงื่อนไขโปรแกรมสะสมแต้มของ getpack',
        en: "Points double once the order is paid, under getpack's points terms",
      },
      featured: false,
    },
  },
  {
    slug: 'pouch-volume',
    name: 'UAT · ซองบรรจุภัณฑ์ ยิ่งสั่งยิ่งลด',
    kind: 'automatic',
    priority: 140,
    stacking: 'best_of',
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-12-31T23:59:59+07:00',
    conditions: { productTypeCodes: ['flexible_pouch'], minQuantity: 2000 },
    benefit: {
      type: 'tiered',
      basis: 'quantity',
      tiers: [
        { min: '2000', pct: '5' },
        { min: '5000', pct: '8' },
      ],
      maxAmount: '2000.00',
    },
    display: {
      headline: { th: 'ซองบรรจุภัณฑ์ ยิ่งสั่งยิ่งลด สูงสุด 8%', en: 'Pouches: up to 8% off by volume' },
      subline: {
        th: '2,000 ซองขึ้นไป ลด 5% · 5,000 ซองขึ้นไป ลด 8%',
        en: '2,000+ pouches 5% · 5,000+ pouches 8%',
      },
      badge: null,
      terms: {
        th: 'ลดสูงสุด ฿2,000 ต่อคำสั่งซื้อ ไม่ต้องใช้โค้ด ราคาสินค้ารวม VAT แล้ว',
        en: 'Up to ฿2,000 per order, no code needed; prices include VAT',
      },
      featured: false,
    },
  },
];

const ensureDate = (iso: string | null) => (iso ? new Date(iso) : null);

/**
 * Creates the missing UAT deals (hidden, active, each coupon deal with its one shared code). Idempotent by slug among
 * the "UAT · " promotions and by code; never changes a deal that exists (Marketing may be rehearsing on it).
 */
export async function seedUatDealPromotions(tx: Tx): Promise<number> {
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!entity) return 0;
  let created = 0;
  for (const deal of UAT_DEALS) {
    if (await tx.promotion.findFirst({ where: { slug: deal.slug, name: { startsWith: 'UAT · ' } } }))
      continue;
    if (
      deal.code &&
      (await tx.couponCode.findFirst({ where: { code: { equals: deal.code, mode: 'insensitive' } } }))
    )
      continue;
    const promotion = await tx.promotion.create({
      data: {
        entityId: entity.id,
        name: deal.name,
        description: 'UAT rehearsal deal (fake data, P1.5)',
        kind: deal.kind,
        priority: deal.priority,
        stacking: deal.stacking,
        stackGroup: deal.stackGroup ?? null,
        startsAt: new Date(deal.startsAt),
        endsAt: ensureDate(deal.endsAt),
        conditions: deal.conditions as Prisma.InputJsonValue,
        benefit: deal.benefit as Prisma.InputJsonValue,
        usageLimitPerCustomer: deal.usageLimitPerCustomer ?? null,
        status: 'active',
        visibility: 'hidden',
        display: deal.display as unknown as Prisma.InputJsonValue,
        displaySchemaVersion: 1,
        slug: deal.slug,
      },
    });
    if (deal.code) {
      const batch = await tx.couponBatch.create({
        data: { promotionId: promotion.id, kind: 'single', count: 1 },
      });
      await tx.couponCode.create({
        data: { promotionId: promotion.id, batchId: batch.id, code: deal.code, usageLimit: null },
      });
    }
    created += 1;
  }
  return created;
}

/** The deals-surface rehearsal layer (P1.5). */
export async function seedUatDeals(prisma: PrismaClient): Promise<Record<string, number>> {
  return prisma.$transaction(async (tx) => {
    const report: Record<string, number> = {};
    const recovery = await enableUatQuoteRecovery(tx);
    if (recovery) report['uat_quote_recovery_enabled'] = recovery;
    const deals = await seedUatDealPromotions(tx);
    if (deals) report['uat_deals'] = deals;
    return report;
  });
}
