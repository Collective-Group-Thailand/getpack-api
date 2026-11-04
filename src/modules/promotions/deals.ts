import { MoneyDecimal, type MoneyValue } from '@common/money/money';
import { type CheckoutDraft } from '@modules/checkout/checkout.extensions';

import { addonName } from './benefit-summary';

/**
 * The deals surface (P1.5, PLAN §3.5.2, API-CHANGES-P15.md): what a public deal card says, in words the customer
 * reads — benefit, main conditions, a static "ending soon" label (no countdown, D-481) — and the tab and product-type
 * filters. Pure: amounts are the promotion's stored decimal strings; nothing is priced here.
 */

export type Lang = 'th' | 'en';
export const DEAL_TABS = ['all', 'for_you', 'ending_soon', 'points'] as const;
export type DealTab = (typeof DEAL_TABS)[number];
export const BENEFIT_KINDS = [
  'percent',
  'amount',
  'free_shipping',
  'points_multiplier',
  'tiered',
  'perk',
] as const;
export type BenefitKind = (typeof BENEFIT_KINDS)[number];
export const MY_STATUSES = ['claimable', 'saved', 'used', 'not_eligible'] as const;
export type MyStatus = (typeof MY_STATUSES)[number];
export const NOT_ELIGIBLE_REASONS = [
  'first_order_only',
  'new_customer_only',
  'returning_customer_only',
  // P2 (D-494): the deal is for an audience the caller is not in (never says which attribute).
  'audience',
] as const;
export type NotEligibleReason = (typeof NOT_ELIGIBLE_REASONS)[number];

/** "Ending soon" = less than this many hours left (contract: 72 h, a static label). */
export const ENDING_SOON_HOURS = 72;
const HOUR_MS = 3_600_000;

export interface DealConditionsV1 {
  channels?: string[];
  segments?: string[];
  productTypeCodes?: string[];
  categoryCodes?: string[];
  catalogProductIds?: string[];
  minQuantity?: number;
  minOrderValue?: string;
  firstOrderOnly?: boolean;
  paymentMethods?: string[];
  zoneCodes?: string[];
  /** v2 (D-494). */
  audience?: Record<string, unknown>;
  cartProductTypeCountGte?: number;
}

/** ฿1,500 / ฿1,234.50 — whole baht without decimals. */
export function baht(amount: string): string {
  const d = new MoneyDecimal(amount);
  const fixed = d.isInteger() ? d.toFixed(0) : d.toFixed(2);
  const [whole, frac] = fixed.split('.');
  return `฿${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
}

export function grouped(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export interface DealBenefit {
  kind: BenefitKind;
  value: string | null;
  maxDiscount: string | null;
  summary: string;
}

/** The benefit of a promotion (v1 schema) as the card shows it. */
export function dealBenefit(benefit: unknown, lang: Lang): DealBenefit {
  const b = (benefit ?? {}) as Record<string, unknown>;
  const cap = typeof b['maxAmount'] === 'string' ? b['maxAmount'] : null;
  const capText = cap ? (lang === 'th' ? ` สูงสุด ${baht(cap)}` : `, up to ${baht(cap)}`) : '';
  const maxDiscount = cap ? new MoneyDecimal(cap).toFixed(2) : null;
  switch (b['type']) {
    case 'percent': {
      const pct = String(b['pct']);
      return {
        kind: 'percent',
        value: pct,
        maxDiscount,
        summary: (lang === 'th' ? `ลด ${pct}%` : `${pct}% off`) + capText,
      };
    }
    case 'fixed': {
      const amount = new MoneyDecimal(String(b['amount'])).toFixed(2);
      return {
        kind: 'amount',
        value: amount,
        maxDiscount: null,
        summary: lang === 'th' ? `ลด ${baht(amount)}` : `${baht(amount)} off`,
      };
    }
    case 'free_shipping':
      return {
        kind: 'free_shipping',
        value: null,
        maxDiscount,
        summary: (lang === 'th' ? 'ส่งฟรี' : 'Free shipping') + capText,
      };
    // --- benefit v2 (D-497): money kinds show their cap, perks their value; never a factory or capacity word.
    case 'free_sample':
      return {
        kind: 'perk',
        value: null,
        maxDiscount,
        summary: (lang === 'th' ? 'ตัวอย่างฟรี' : 'Free sample') + capText,
      };
    case 'free_rush': {
      const n = String(b['daysSaved']);
      return {
        kind: 'perk',
        value: n,
        maxDiscount: null,
        summary: lang === 'th' ? 'ผลิตด่วนฟรี (ตามคิว)' : 'Free rush production (subject to schedule)',
      };
    }
    case 'free_addon': {
      const name = addonName(String(b['addonCode']));
      return {
        kind: 'perk',
        value: String(b['addonCode']),
        maxDiscount,
        summary:
          (lang === 'th' ? `อัปเกรดงานพิมพ์ฟรี: ${name.th}` : `Free print upgrade: ${name.en}`) + capText,
      };
    }
    case 'revision_round': {
      const n = String(b['rounds']);
      return {
        kind: 'perk',
        value: n,
        maxDiscount: null,
        summary: lang === 'th' ? `แก้แบบเพิ่มฟรี ${n} รอบ` : `${n} extra free revision round(s)`,
      };
    }
    case 'points_multiplier': {
      const m = String(b['multiplier']);
      return {
        kind: 'points_multiplier',
        value: m,
        maxDiscount: null,
        summary: lang === 'th' ? `แต้ม x${m}` : `${m}× points`,
      };
    }
    case 'tiered': {
      const tiers = ((b['tiers'] as { min: string; pct?: string; amount?: string }[] | undefined) ?? [])
        .slice()
        .sort((x, y) => new MoneyDecimal(x.min).cmp(new MoneyDecimal(y.min)));
      const byQty = b['basis'] === 'quantity';
      const part = (t: { min: string; pct?: string; amount?: string }) => {
        const threshold = byQty ? grouped(Number(t.min)) + (lang === 'th' ? ' ชิ้น' : ' pcs') : baht(t.min);
        const off = t.pct ? `${t.pct}%` : baht(t.amount ?? '0');
        return lang === 'th' ? `${threshold}+ ลด ${off}` : `${threshold}+: ${off} off`;
      };
      const top = tiers[tiers.length - 1];
      return {
        kind: 'tiered',
        value: top ? (top.pct ?? new MoneyDecimal(top.amount ?? '0').toFixed(2)) : null,
        maxDiscount,
        summary: tiers.map(part).join(lang === 'th' ? ', ' : '; ') + capText,
      };
    }
    case 'unit_price_override': {
      const price = String(b['unitPrice']);
      return {
        kind: 'perk',
        value: price,
        maxDiscount: null,
        summary: lang === 'th' ? `ราคาพิเศษ ${baht(price)}/ชิ้น` : `Special price ${baht(price)} per piece`,
      };
    }
    case 'free_design':
      return {
        kind: 'perk',
        value: null,
        maxDiscount: null,
        summary: lang === 'th' ? 'ออกแบบฟรี' : 'Free design',
      };
    case 'free_mockup':
      return {
        kind: 'perk',
        value: null,
        maxDiscount: null,
        summary: lang === 'th' ? 'ตัวอย่างฟรี' : 'Free mock-up',
      };
    case 'free_revision_rounds': {
      const n = String(b['rounds']);
      return {
        kind: 'perk',
        value: n,
        maxDiscount: null,
        summary: lang === 'th' ? `แก้แบบฟรี ${n} รอบ` : `${n} free revision rounds`,
      };
    }
    case 'bonus_points': {
      const n = String(b['points']);
      return {
        kind: 'perk',
        value: n,
        maxDiscount: null,
        summary: lang === 'th' ? `รับแต้มพิเศษ ${n} แต้ม` : `${n} bonus points`,
      };
    }
    default:
      return { kind: 'perk', value: null, maxDiscount: null, summary: '—' };
  }
}

export interface DealCondition {
  label: string;
  value: string;
}

/**
 * The main conditions in words. Product-type names come from the catalogue (passed in); zones and payment methods
 * are summarised, never listed by code. Nothing here names how or where an order is produced (GLOBAL-RULES §1).
 */
export function dealConditions(
  conditions: unknown,
  stacking: string,
  lang: Lang,
  productTypeNames: ReadonlyMap<string, { th: string; en: string }>,
): DealCondition[] {
  const c = (conditions ?? {}) as DealConditionsV1;
  const th = lang === 'th';
  const out: DealCondition[] = [];
  if (c.productTypeCodes?.length) {
    const names = c.productTypeCodes.map((code) => {
      const n = productTypeNames.get(code);
      return n ? (th ? n.th : n.en) : code;
    });
    out.push({ label: th ? 'สินค้า' : 'Products', value: names.join(th ? ', ' : ', ') });
  }
  if (c.minQuantity)
    out.push({
      label: th ? 'ขั้นต่ำ' : 'Minimum',
      value: `${grouped(c.minQuantity)} ${th ? 'ชิ้น' : 'pcs'}`,
    });
  if (c.minOrderValue)
    out.push({ label: th ? 'ยอดสั่งซื้อขั้นต่ำ' : 'Minimum order', value: baht(c.minOrderValue) });
  if (c.cartProductTypeCountGte)
    out.push({
      label: th ? 'ชุดสินค้า' : 'Bundle',
      value: th
        ? `สั่งสินค้า ${c.cartProductTypeCountGte} ประเภทขึ้นไปในตะกร้าเดียว`
        : `${c.cartProductTypeCountGte}+ product types in one cart`,
    });
  // D-494: an audience shows only as "selected customers" — never which attribute.
  if (c.audience && Object.keys(c.audience).length > 0 && !c.firstOrderOnly)
    out.push({
      label: th ? 'สำหรับ' : 'For',
      value:
        c.audience['newCustomer'] === true && Object.keys(c.audience).length === 1
          ? th
            ? 'ลูกค้าใหม่'
            : 'New customers'
          : th
            ? 'ลูกค้าที่ได้รับสิทธิ์'
            : 'Selected customers',
    });
  if (c.firstOrderOnly)
    out.push({ label: th ? 'สำหรับ' : 'For', value: th ? 'คำสั่งซื้อแรก' : 'Your first order' });
  else if (c.segments?.length === 1 && c.segments[0] === 'new')
    out.push({ label: th ? 'สำหรับ' : 'For', value: th ? 'ลูกค้าใหม่' : 'New customers' });
  else if (c.segments?.length === 1 && c.segments[0] === 'returning')
    out.push({ label: th ? 'สำหรับ' : 'For', value: th ? 'ลูกค้าที่เคยสั่งซื้อ' : 'Returning customers' });
  if (c.paymentMethods?.length)
    out.push({ label: th ? 'ชำระเงิน' : 'Payment', value: th ? 'เฉพาะบางช่องทาง' : 'Selected methods only' });
  if (c.zoneCodes?.length)
    out.push({
      label: th ? 'พื้นที่จัดส่ง' : 'Delivery area',
      value: th ? 'เฉพาะบางพื้นที่' : 'Selected areas only',
    });
  out.push({
    label: th ? 'ใช้ร่วมกับ' : 'Combine',
    value:
      stacking === 'exclusive'
        ? th
          ? 'ใช้ร่วมกับโปรอื่นไม่ได้'
          : 'Not with other offers'
        : th
          ? 'ใช้ร่วมกับโปรอื่นได้'
          : 'With other offers',
  });
  return out;
}

/** Less than `ENDING_SOON_HOURS` left (a static label). */
export function endingSoon(endsAt: Date | null, now: Date): boolean {
  return endsAt !== null && endsAt.getTime() - now.getTime() < ENDING_SOON_HOURS * HOUR_MS;
}

/** The earliest end of a promotion and of its campaign. */
export function effectiveEnd(p: {
  endsAt: Date | null;
  campaign?: { endsAt: Date | null } | null;
}): Date | null {
  const ends = [p.endsAt, p.campaign?.endsAt ?? null].filter((d): d is Date => d !== null);
  return ends.length ? new Date(Math.min(...ends.map((d) => d.getTime()))) : null;
}

/**
 * Whether a promotion concerns a product type (PDP badge): no product condition (every product), the type listed,
 * or its category listed. A promotion for named catalogue products only is left out (it cannot be told from the type).
 */
export function matchesProductType(
  conditions: unknown,
  productTypeCode: string,
  categoryCode: string | null,
): boolean {
  const c = (conditions ?? {}) as DealConditionsV1;
  if (c.catalogProductIds?.length) return false;
  if (c.productTypeCodes?.length && !c.productTypeCodes.includes(productTypeCode)) return false;
  if (c.categoryCodes?.length && (categoryCode === null || !c.categoryCodes.includes(categoryCode)))
    return false;
  return true;
}

/** Items of a tab: `for_you` the deals for the caller (P2, D-494); `points` is empty until P3. */
export function inTab<T extends { endingSoon: boolean; forYou: boolean }>(
  items: readonly T[],
  tab: DealTab,
): T[] {
  // P3 (D-498): the points tab is the reward catalogue, built by the caller; deal cards never appear in it.
  if (tab === 'points') return [];
  if (tab === 'ending_soon') return items.filter((i) => i.endingSoon);
  if (tab === 'for_you') return items.filter((i) => i.forYou);
  return [...items];
}

export function tabCounts(
  items: readonly { endingSoon: boolean; forYou: boolean }[],
  rewardCount = 0,
): Record<DealTab, number> {
  return {
    all: items.length,
    for_you: items.filter((i) => i.forYou).length,
    ending_soon: items.filter((i) => i.endingSoon).length,
    points: rewardCount,
  };
}

/**
 * The signed-in customer's status for a deal: `used` once they reached the per-customer limit (or the single code
 * they hold is used up), `not_eligible` when a customer condition excludes them, `saved` when the code is in their
 * wallet, `claimable` when a code can be saved; null for an automatic deal they may simply order with.
 */
export function myStatusOf(input: {
  hasCode: boolean;
  saved: boolean;
  usedCount: number;
  usageLimitPerCustomer: number | null;
  conditions: unknown;
  customer: { orderGroups: number; returning: boolean };
  /** P2: false when the deal's audience excludes the caller (D-494). */
  audienceMatch?: boolean;
}): { status: MyStatus | null; reason: NotEligibleReason | null } {
  const c = (input.conditions ?? {}) as DealConditionsV1;
  if (input.usageLimitPerCustomer !== null && input.usedCount >= input.usageLimitPerCustomer)
    return { status: 'used', reason: null };
  if (input.audienceMatch === false) return { status: 'not_eligible', reason: 'audience' };
  if (c.firstOrderOnly && input.customer.orderGroups > 0)
    return { status: 'not_eligible', reason: 'first_order_only' };
  if (c.segments?.length && !c.segments.includes('b2b')) {
    const segment = input.customer.returning ? 'returning' : 'new';
    if (!c.segments.includes(segment))
      return {
        status: 'not_eligible',
        reason: segment === 'returning' ? 'new_customer_only' : 'returning_customer_only',
      };
  }
  if (input.saved) return { status: 'saved', reason: null };
  return input.hasCode ? { status: 'claimable', reason: null } : { status: null, reason: null };
}

/** Engine rejection reasons (promotion-engine `failedCondition`, checkout limits) as applicable-codes reasons. */
export const NOT_YET_REASONS: Record<string, string> = {
  quantity: 'min_quantity',
  order_value: 'min_order_value',
  product: 'product_type',
  first_order: 'first_order_only',
  segment: 'segment',
  channel: 'channel',
  zone: 'zone',
  payment_method: 'payment_method',
  not_combinable: 'not_combinable',
  usage_limit: 'used_up',
  customer_limit: 'used_up',
  too_many_codes: 'too_many_codes',
  // P2 (D-494).
  audience: 'audience',
  product_type_count: 'product_type_count',
  cart_empty: 'cart_empty',
  cart_unavailable: 'cart_unavailable',
  capped: 'capped',
  // P3 (D-497; `rush_unavailable` is the contract's `capacity`, renamed — D-440 forbids the word on the store).
  no_sample_line: 'no_sample_line',
  addon_not_selected: 'addon_not_selected',
  rush_unavailable: 'rush_unavailable',
  no_design_service: 'no_design_service',
  points_cap: 'points_cap',
};

/** The customer's words for why a held code does not apply yet (and what would make it apply). */
export function notYetText(
  reason: string,
  lang: Lang,
  gap: { quantity?: number; amount?: string; productTypes?: number } = {},
): string {
  const th = lang === 'th';
  switch (reason) {
    case 'product_type_count': {
      const n = gap.productTypes ?? 1;
      return th
        ? `เพิ่มสินค้าอีก ${n} ประเภทเพื่อรับส่วนลดชุด`
        : `Add ${n} more product type(s) for the bundle discount`;
    }
    case 'audience':
      return th ? 'โค้ดนี้สำหรับลูกค้าบางกลุ่ม' : 'This code is for selected customers';
    // P3 (D-497): reward and perk coupons; the words never promise a date or name where an order is made.
    case 'no_sample_line':
      return th ? 'ใช้กับคำสั่งซื้อตัวอย่างเท่านั้น' : 'For sample orders only';
    case 'addon_not_selected':
      return th ? 'เลือกงานเคลือบหรือตกแต่งที่ร่วมรายการก่อน' : 'Select the finish this code covers first';
    case 'rush_unavailable':
      return th ? 'ยังใช้ไม่ได้ในขณะนี้ ลองใหม่ภายหลัง' : 'Not available right now; try again later';
    case 'no_design_service':
      return th ? 'ใช้กับคำสั่งซื้อที่จ้างออกแบบ' : 'For orders with a design service';
    case 'points_cap':
      return th
        ? 'ส่วนลดจากแต้มรวมกันเกิน 20% ของยอดสั่งซื้อ'
        : 'Points discounts together exceed 20% of the order';
    case 'min_quantity':
      return gap.quantity
        ? th
          ? `สั่งเพิ่มอีก ${grouped(gap.quantity)} ชิ้น`
          : `Add ${grouped(gap.quantity)} more pieces`
        : th
          ? 'ยังไม่ถึงจำนวนขั้นต่ำ'
          : 'Below the minimum quantity';
    case 'min_order_value':
      return gap.amount
        ? th
          ? `สั่งเพิ่มอีก ${baht(gap.amount)}`
          : `Add ${baht(gap.amount)} more`
        : th
          ? 'ยังไม่ถึงยอดสั่งซื้อขั้นต่ำ'
          : 'Below the minimum order';
    case 'product_type':
      return th ? 'ใช้กับสินค้าอื่นในตะกร้านี้' : 'For other products than those in this cart';
    case 'first_order_only':
      return th ? 'ใช้ได้กับคำสั่งซื้อแรกเท่านั้น' : 'For a first order only';
    case 'not_combinable':
      return th ? 'ใช้ร่วมกับโค้ดที่เลือกไว้ไม่ได้' : 'Cannot be combined with the codes selected';
    case 'too_many_codes':
      return th ? 'ตะกร้าใส่โค้ดครบจำนวนแล้ว' : 'This cart already has the most codes allowed';
    case 'cart_empty':
      return th ? 'เพิ่มสินค้าลงตะกร้าก่อน' : 'Add something to your cart first';
    case 'cart_unavailable':
      return th ? 'ตรวจสอบสินค้าในตะกร้าก่อน' : 'Check the items in your cart first';
    case 'used_up':
      return th ? 'ใช้สิทธิ์ครบแล้ว' : 'Already used';
    case 'capped':
      return th ? 'ส่วนลดของโค้ดนี้ใช้กับตะกร้านี้ไม่ได้' : 'This code gives no discount on this cart';
    default:
      return th ? 'ยังใช้กับตะกร้านี้ไม่ได้' : 'Not usable with this cart yet';
  }
}

/** Two held codes cannot both apply (promotion-engine stacking rules). */
export function conflicts(
  a: { stacking: string; stackGroup: string | null },
  b: { stacking: string; stackGroup: string | null },
): boolean {
  if (a.stacking === 'exclusive' || b.stacking === 'exclusive') return true;
  if (a.stacking === 'best_of' && b.stacking === 'best_of') return true;
  return (
    a.stacking === 'stackable' &&
    b.stacking === 'stackable' &&
    a.stackGroup !== null &&
    a.stackGroup === b.stackGroup
  );
}

/** What the checkout preview did with one probed code: the discount it gave, or why it did not apply. */
export function probeOutcome(
  draft: Pick<CheckoutDraft, 'notices' | 'orders'>,
  promotionPublicId: string,
  code: string,
): { applied: true; amount: MoneyValue } | { applied: false; reason: string } {
  const mine = (n: { params?: Record<string, unknown> }) =>
    n.params?.['promotionId'] === promotionPublicId &&
    typeof n.params?.['code'] === 'string' &&
    n.params['code'].toLowerCase() === code.toLowerCase();
  const applied = draft.notices.find((n) => n.code === 'promotion.applied' && mine(n));
  if (applied) {
    const amount = draft.orders
      .flatMap((o) => o.discounts)
      .filter((d) => d.meta?.['promotionId'] === promotionPublicId)
      .reduce((a, d) => a.add(d.amount), new MoneyDecimal(0));
    return { applied: true, amount };
  }
  const rejected = draft.notices.find((n) => n.code === 'promotion.rejected' && mine(n));
  if (rejected) {
    const reason = rejected.params?.['reason'];
    return { applied: false, reason: typeof reason === 'string' ? reason : 'not_applicable' };
  }
  const capped = draft.notices.find((n) => n.code === 'promotion.capped' && mine(n));
  return { applied: false, reason: capped ? 'capped' : 'not_applicable' };
}
