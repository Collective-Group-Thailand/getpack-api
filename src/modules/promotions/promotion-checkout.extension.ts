import { formatMoney, MoneyDecimal, type MoneyValue } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import { type Prisma } from '@generated/prisma/client';
import {
  type CheckoutDraft,
  type CheckoutExtension,
  CheckoutExtensions,
  type PlacedGroup,
} from '@modules/checkout/checkout.extensions';
import { discountLine } from '@modules/checkout/order-pricing';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { CapacityService } from '@modules/partners/capacity/capacity.service';
import { QuoteEngineService } from '@modules/pricing/quotes/quote-engine.service';
import { Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { BusinessCalendarService } from '@platform/calendar/business-calendar.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';

import { loadAudienceFacts } from './audience';
import { IdentityFingerprints } from './identity-fingerprints.service';
import {
  type CartLine,
  type CartOrder,
  evaluatePromotions,
  type PromotionBenefit,
  type PromotionCandidate,
  type PromotionConditions,
  type PromotionContext,
} from './promotion-engine';
import { type AppliedPromotion, PromotionRedemptions } from './promotion-redemptions.service';
import { ReferralsService } from './referrals.service';

const D = (v: { toString(): string } | string) => new MoneyDecimal(v.toString());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** D-498: the system promotions behind reward-catalogue coupons (`reward.<code>`). */
export const REWARD_SYSTEM_KEY_PREFIX = 'reward.';
const isReward = (row: { systemKey: string | null }) =>
  row.systemKey?.startsWith(REWARD_SYSTEM_KEY_PREFIX) === true;
/** Scheme of the customer rate cards; its zones are the ones promotions name (D-053 "shipping zone"). */
const CUSTOMER_ZONE_SCHEME = 'customer_default';

const PROMOTION_WITH = { campaign: true } as const satisfies Prisma.PromotionInclude;
type PromotionRow = Prisma.PromotionGetPayload<{ include: typeof PROMOTION_WITH }>;

interface Candidate {
  row: PromotionRow;
  couponCodeId: bigint | null;
  code: string | null;
}

interface PromotionState {
  applied: AppliedPromotion[];
}

/**
 * `CheckoutDraft.state` key of the coupon ids `store.cart.applicableCodes` evaluates as if they were on the cart
 * (P1.5): the same candidates, code checks, usage limits and engine as manual entry, so the saving shown equals the
 * discount the code gives once entered. Set only by `CheckoutService.price(…, { probeCouponCodeIds })`.
 */
export const PROMOTION_PROBE_STATE = 'promotions.probe';
/** `CheckoutDraft.state` key of the D-494 audience facts (loaded once per checkout). */
export const AUDIENCE_STATE = 'promotions.audience';

/** Promotions live at `at`: active, inside their window, and inside an active campaign's window. */
/** The D-500 standing perk (Gold and above): free shipping on every order, a hidden automatic system promotion. */
export const TIER_FREE_SHIPPING = 'tier.free_shipping';

export function livePromotionWhere(at: Date): Prisma.PromotionWhereInput {
  return {
    status: 'active',
    startsAt: { lte: at },
    AND: [
      { OR: [{ endsAt: null }, { endsAt: { gt: at } }] },
      {
        OR: [
          { campaignId: null },
          {
            campaign: {
              status: 'active',
              startsAt: { lte: at },
              OR: [{ endsAt: null }, { endsAt: { gt: at } }],
            },
          },
        ],
      },
    ],
  };
}

/**
 * Checkout extension `promotions` (order 100, D-053): evaluates the cart's coupon codes and the live
 * automatic promotions with the pure engine, writes the discount per line (VAT and withholding follow),
 * and at placement reserves each redemption under row-locked counters and budgets.
 */
@Injectable()
export class PromotionCheckout implements CheckoutExtension, OnModuleInit {
  readonly key = 'promotions';
  readonly order = 100;
  private readonly logger = new Logger(PromotionCheckout.name);

  constructor(
    private readonly extensions: CheckoutExtensions,
    private readonly settings: SettingsService,
    private readonly identity: IdentityFingerprints,
    private readonly redemptions: PromotionRedemptions,
    private readonly referrals: ReferralsService,
    private readonly capacity: CapacityService,
    private readonly calendars: BusinessCalendarService,
    private readonly quoteEngine: QuoteEngineService,
    private readonly events: DomainEvents,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
  ) {}

  onModuleInit(): void {
    this.extensions.register(this);
  }

  async adjust(draft: CheckoutDraft, db: Tx): Promise<void> {
    const at = draft.at;
    const candidates = await this.candidates(draft, db);
    if (candidates.length === 0) return;

    const usable: Candidate[] = [];
    for (const c of candidates) {
      const reason = await this.limitReason(db, c, draft.customerUserId);
      if (reason)
        draft.notices.push({
          code: 'promotion.rejected',
          params: { promotionId: c.row.publicId, code: c.code, reason },
        });
      else usable.push(c);
    }
    if (usable.length === 0) return;

    const floor = await this.settings.at('pricing.margin_floor_pct', { at });
    const benefits = usable.map((c) => c.row.benefit as PromotionBenefit);
    const addonCodes = [...new Set(benefits.flatMap((b) => (b.type === 'free_addon' ? [b.addonCode] : [])))];
    const lines = await this.cartLines(draft, db, addonCodes);
    const orders: CartOrder[] = draft.orders.map((o, i) => ({
      order: i,
      buyCostNet: o.buyCostNet ? formatMoney(o.buyCostNet) : null,
    }));
    const ctx = await this.context(draft, db, String(floor.value));
    // D-497: how much earlier each order could ship, only when a free rush is on the cart.
    if (benefits.some((b) => b.type === 'free_rush')) ctx.rushDaysAvailable = await this.rushDays(draft, db);
    // D-494: audience facts once per checkout (cached on the draft), only when a candidate has an audience.
    if (usable.some((c) => (c.row.conditions as PromotionConditions | null)?.audience)) {
      const cached = draft.state[AUDIENCE_STATE] as Awaited<ReturnType<typeof loadAudienceFacts>> | undefined;
      ctx.audience = cached ?? (await loadAudienceFacts(db, draft.customerUserId, draft.at));
      draft.state[AUDIENCE_STATE] = ctx.audience;
    }
    const byId = new Map(usable.map((c) => [c.row.publicId, c]));
    const result = evaluatePromotions(
      usable.map((c) => this.candidateOf(c)),
      lines,
      orders,
      ctx,
    );

    for (const r of result.rejected) {
      const c = byId.get(r.promotionId)!;
      if (c.code)
        draft.notices.push({
          code: 'promotion.rejected',
          params: { promotionId: r.promotionId, code: c.code, reason: r.reason },
        });
    }
    // D-498 / D-133: reward coupons count toward the 20 % points cap; one over it is not applied (`points_cap`).
    const limits = (await this.settings.at('loyalty.redemption_limits', { at })).value;
    const pctCap = D(draft.totals.grossAmount).mul(limits.maxPctOfOrder).div(100);
    let rewardUsed = D(0);
    // D-500: tier-perk coupons share the reward promotions but spent no points: a normal promotion (4910), no cap.
    const rewardCoupons = usable
      .filter((c) => isReward(c.row) && c.couponCodeId !== null)
      .map((c) => c.couponCodeId!);
    const perkCoupons = new Set(
      rewardCoupons.length
        ? (
            await db.rewardRedemption.findMany({
              where: { couponCodeId: { in: rewardCoupons }, source: 'tier_perk' },
              select: { couponCodeId: true },
            })
          ).map((r) => r.couponCodeId)
        : [],
    );
    const paidWithPoints = (c: Candidate) =>
      isReward(c.row) && !(c.couponCodeId !== null && perkCoupons.has(c.couponCodeId));
    const applied: AppliedPromotion[] = [];
    for (const promotionId of result.applied) {
      const c = byId.get(promotionId)!;
      const mine = result.discounts.filter((d) => d.promotionId === promotionId);
      if (paidWithPoints(c)) {
        const gross = mine.reduce((a, d) => a.add(d.amount), D(0));
        if (rewardUsed.add(gross).gt(pctCap)) {
          if (c.code)
            draft.notices.push({
              code: 'promotion.rejected',
              params: { promotionId, code: c.code, reason: 'points_cap' },
            });
          continue;
        }
        rewardUsed = rewardUsed.add(gross);
      }
      let amount = D(0);
      let capped = D(0);
      for (const d of mine) {
        capped = capped.add(d.cappedAmount);
        if (D(d.amount).lte(0)) continue;
        amount = amount.add(d.amount);
        const order = draft.orders[d.order]!;
        order.lines[d.line] = discountLine(order.lines[d.line]!, d.amount);
        order.discounts.push({
          lineIndex: d.line,
          // D-498: a reward-catalogue coupon was paid for with points (P09 → 4930).
          source: paidWithPoints(c)
            ? 'points_reward'
            : c.row.kind === 'coupon'
              ? 'coupon'
              : c.row.kind === 'referral'
                ? 'referral'
                : 'automatic_promotion',
          amount: d.amount,
          pct:
            c.row.benefit && (c.row.benefit as { type?: string }).type === 'percent'
              ? D((c.row.benefit as { pct: string }).pct).toFixed(4)
              : null,
          cappedAmount: d.cappedAmount,
          capReason: d.capReason,
          promotionId: c.row.id,
          couponCodeId: c.couponCodeId,
          campaignId: c.row.campaignId,
          meta: { promotionId: c.row.publicId, code: c.code },
        });
      }
      const perks = result.perks.filter((p) => p.promotionId === promotionId);
      if (amount.lte(0) && perks.length === 0) {
        if (capped.gt(0))
          draft.notices.push({
            code: 'promotion.capped',
            params: {
              promotionId,
              code: c.code,
              cappedAmount: formatMoney(capped),
              reason: mine[0]?.capReason ?? null,
            },
          });
        continue;
      }
      // D-497: a free rush takes `daysSaved` working days off the order's promise (the calendar allowed it).
      for (const perk of perks.filter((p) => p.type === 'free_rush' && p.order !== undefined)) {
        const order = draft.orders[perk.order!]!;
        if (order.earliestShipDate)
          order.earliestShipDate = await this.rushDate(order.earliestShipDate, Number(perk.value));
      }
      draft.notices.push({
        code: 'promotion.applied',
        params: { promotionId, name: c.row.name, code: c.code, amount: formatMoney(amount) },
      });
      if (capped.gt(0))
        draft.notices.push({
          code: 'promotion.capped',
          params: {
            promotionId,
            code: c.code,
            cappedAmount: formatMoney(capped),
            reason: mine.find((d) => d.capReason)?.capReason ?? null,
          },
        });
      applied.push({
        promotionId: c.row.id,
        promotionPublicId: c.row.publicId,
        couponCodeId: c.couponCodeId,
        campaignId: c.row.campaignId,
        usageLimitTotal: c.row.usageLimitTotal,
        usageLimitPerCustomer: c.row.usageLimitPerCustomer,
        amount: formatMoney(amount),
        cappedAmount: formatMoney(capped),
        snapshot: {
          name: c.row.name,
          kind: c.row.kind,
          code: c.code,
          conditions: c.row.conditions,
          conditionsSchemaVersion: c.row.conditionsSchemaVersion,
          benefit: c.row.benefit,
          benefitSchemaVersion: c.row.benefitSchemaVersion,
          campaignId: c.row.campaign?.publicId ?? null,
          perks,
          // D-497 perks the order keeps: the order public ids are known only at placement (`placed`).
          reward: paidWithPoints(c),
          marginFloorPct: String(floor.value),
          marginFloorVersionId: String(floor.versionId),
        },
      });
    }
    if (result.requiredPaymentMethods.length > 0 && applied.length > 0)
      draft.notices.push({
        code: 'promotion.payment_method_required',
        params: { methods: result.requiredPaymentMethods },
      });
    draft.state[this.key] = { applied } satisfies PromotionState;
  }

  async placed(tx: Tx, draft: CheckoutDraft, placed: PlacedGroup): Promise<void> {
    await this.recordFingerprints(tx, draft);
    await this.referrals.markFirstOrder(tx, draft.customerUserId, placed.groupId);
    const state = draft.state[this.key] as PromotionState | undefined;
    if (!state?.applied.length) return;
    await this.redemptions.reserve(tx, draft, placed, state.applied);
    await this.keepPerks(tx, draft, placed, state.applied);
    await this.useRewardCoupons(tx, draft, placed, state.applied);
  }

  /** D-497: free rush → the order's priority flag; revision rounds are read by design services from the snapshot. */
  private async keepPerks(
    tx: Tx,
    draft: CheckoutDraft,
    placed: PlacedGroup,
    applied: readonly AppliedPromotion[],
  ): Promise<void> {
    for (const a of applied) {
      const perks = ((a.snapshot as { perks?: { type: string; value: unknown; order?: number }[] }).perks ??
        []) as { type: string; value: unknown; order?: number }[];
      // The order each perk belongs to, by public id, for the subscribers (design services reads revision rounds).
      if (perks.some((p) => p.order !== undefined)) {
        const withOrders = perks.map((p) =>
          p.order === undefined ? p : { ...p, orderId: placed.orders[p.order]?.publicId ?? null },
        );
        await tx.promotionRedemption.updateMany({
          where: { orderGroupId: placed.groupId, promotionId: a.promotionId },
          data: { snapshot: { ...a.snapshot, perks: withOrders } as Prisma.InputJsonValue },
        });
      }
      for (const perk of perks) {
        if (perk.type !== 'free_rush' || perk.order === undefined) continue;
        const order = placed.orders[perk.order];
        if (!order) continue;
        await tx.order.update({
          where: { id: order.id },
          data: { priorityProduction: true, priorityReason: 'free_rush' },
        });
        await this.events.record(
          tx,
          {
            type: 'order.priority_production_set',
            aggregateType: 'order',
            aggregateId: order.publicId,
            payload: { orderId: order.publicId, reason: 'free_rush', daysSaved: perk.value },
          },
          draft.actor,
        );
      }
    }
  }

  /** D-498: a reward coupon used on the order — its redemption becomes `used` (`reward.coupon_used`). */
  private async useRewardCoupons(
    tx: Tx,
    draft: CheckoutDraft,
    placed: PlacedGroup,
    applied: readonly AppliedPromotion[],
  ): Promise<void> {
    const couponIds = applied.map((a) => a.couponCodeId).filter((id): id is bigint => id !== null);
    if (couponIds.length === 0) return;
    const rows = await tx.rewardRedemption.findMany({
      where: { couponCodeId: { in: couponIds }, status: 'issued' },
      include: { user: { select: { publicId: true } } },
    });
    const firstOrder = placed.orders[0];
    for (const r of rows) {
      const discounted = placed.orders.find((o) =>
        o.draft.discounts.some((d) => d.couponCodeId === r.couponCodeId),
      );
      const order = discounted ?? firstOrder;
      await tx.rewardRedemption.update({
        where: { id: r.id },
        data: { status: 'used', usedAt: draft.at, usedOrderId: order?.id ?? null },
      });
      await this.events.record(
        tx,
        {
          type: 'reward.coupon_used',
          aggregateType: 'user',
          aggregateId: r.user.publicId,
          payload: {
            userId: r.user.publicId,
            redemptionId: r.publicId,
            orderId: order?.publicId ?? null,
            groupId: placed.groupPublicId,
          },
        },
        draft.actor,
      );
    }
  }

  /**
   * D-497: per order, the working days the order could ship earlier than its standard promise — the days between the
   * first day production can start (`CapacityService.nextAvailable`) and the promise, less one production day; 0 when
   * the order has no promise or no producer yet, or capacity is not configured. Never more than 5 (the schema bound).
   */
  private async rushDays(draft: CheckoutDraft, db: Tx): Promise<Record<number, number>> {
    const calendar = await this.calendars.calendar();
    const out: Record<number, number> = {};
    for (const [i, o] of draft.orders.entries()) {
      if (!o.selectedFactoryId || !o.earliestShipDate) continue;
      try {
        const next = await this.capacity.nextAvailable(o.selectedFactoryId, o.productTypeId, 1, draft.at, db);
        if (!next.available) continue;
        const promise = o.earliestShipDate.toISOString().slice(0, 10);
        let days = 0;
        let day = next.earliestDate;
        while (day < promise && days < 6) {
          day = calendar.nextWorkingDay(day);
          if (day <= promise) days += 1;
        }
        out[i] = Math.max(0, Math.min(5, days - 1));
      } catch (error) {
        this.logger.warn(`free rush availability not known for order ${i}: ${(error as Error).message}`);
      }
    }
    return out;
  }

  /** The promise `days` working days earlier (national calendar). */
  private async rushDate(promise: Date, days: number): Promise<Date> {
    const calendar = await this.calendars.calendar();
    let day = promise.toISOString().slice(0, 10);
    let left = days;
    while (left > 0) {
      const prev = new Date(new Date(`${day}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
      day = prev;
      if (calendar.isWorkingDay(day)) left -= 1;
    }
    return new Date(`${day}T00:00:00Z`);
  }

  /**
   * D-497 `free_addon`: for each product line whose configuration selects one of `codes` (a finish code or kind), the
   * line net the addon adds — the line net less the quote engine's price of the same configuration without it
   * (product amount, VAT removed). Unpriceable configurations give no addon (the code stays `addon_not_selected`).
   */
  private async addonDeltas(
    draft: CheckoutDraft,
    db: Tx,
    codes: readonly string[],
  ): Promise<Map<number, Record<string, string>>> {
    const out = new Map<number, Record<string, string>>();
    if (codes.length === 0) return out;
    for (const [i, o] of draft.orders.entries()) {
      try {
        const quote = await db.quote.findUnique({
          where: { id: o.quoteId },
          select: { input: true, productType: { select: { calculatorKey: true } } },
        });
        const key = quote?.productType.calculatorKey;
        if (!quote || !key) continue;
        const refs = finishRefs(quote.input);
        if (refs.length === 0) continue;
        const finishes = await db.finish.findMany({
          where: { publicId: { in: refs } },
          select: { publicId: true, code: true, finishKind: true },
        });
        const product = o.lines.find((l) => l.lineType === 'product');
        if (!product) continue;
        for (const code of codes) {
          const hit = finishes.filter((f) => f.code === code || f.finishKind === code).map((f) => f.publicId);
          if (hit.length === 0) continue;
          const view = await this.quoteEngine.price(key, withoutFinishes(quote.input, new Set(hit)), {
            channel: draft.channel,
            at: draft.at,
            log: false,
          });
          const step = view.steps.find((x) => x.quantity === o.quantity && x.instant && x.productAmount);
          if (!step) continue;
          const without = D(step.productAmount!).mul(100).div(D(100).add(product.vatRatePct));
          const delta = D(product.netAmount).sub(without).toDecimalPlaces(2, MoneyDecimal.ROUND_DOWN);
          if (delta.lte(0)) continue;
          out.set(i, { ...(out.get(i) ?? {}), [code]: formatMoney(delta) });
        }
      } catch (error) {
        this.logger.warn(`addon not priced for order ${i}: ${(error as Error).message}`);
      }
    }
    return out;
  }

  // --- helpers ------------------------------------------------------------------------------------------

  private async candidates(draft: CheckoutDraft, db: Tx): Promise<Candidate[]> {
    const live = livePromotionWhere(draft.at);
    // D-509: no `tier.free_shipping` while the tier-perks surface is off for the customer (or out of the cohort).
    const perksOpen = this.surfaces
      ? await this.surfaces.openFor(draft.customerUserId, 'tierPerks', db)
      : true;
    const automatic = await db.promotion.findMany({
      where: {
        ...live,
        kind: 'automatic',
        ...(!perksOpen && { NOT: { systemKey: TIER_FREE_SHIPPING } }),
      },
      include: PROMOTION_WITH,
    });
    const out: Candidate[] = automatic.map((row) => ({ row, couponCodeId: null, code: null }));
    const codes = await db.cartCode.findMany({
      where: { cartId: draft.cartId, status: 'validated', couponCodeId: { not: null } },
      include: { couponCode: { include: { promotion: { include: PROMOTION_WITH } } } },
      orderBy: { id: 'asc' },
    });
    // D-136: a referred new customer gets the referee discount on the first order (system promotion,
    // values from `referral.rules`).
    const attribution = await db.referralAttribution.findUnique({
      where: { refereeUserId: draft.customerUserId },
    });
    if (attribution?.status === 'pending' && attribution.firstOrderGroupId === null) {
      const referral = await db.promotion.findFirst({
        where: { kind: 'referral', status: 'active' },
        include: PROMOTION_WITH,
      });
      if (referral) {
        const rules = (await this.settings.at('referral.rules', { at: draft.at })).value;
        out.push({
          row: {
            ...referral,
            conditions: { firstOrderOnly: true },
            benefit: {
              type: 'percent',
              pct: rules.refereeDiscountPct,
              maxAmount: rules.refereeDiscountMaxBaht,
            },
          },
          couponCodeId: null,
          code: null,
        });
      }
    }
    // P1.5 `store.cart.applicableCodes`: codes the customer holds, evaluated as if entered on the cart (never saved).
    const probe = (draft.state[PROMOTION_PROBE_STATE] as bigint[] | undefined) ?? [];
    if (probe.length) {
      const known = new Set(codes.map((cc) => cc.couponCodeId));
      const extra = await db.couponCode.findMany({
        where: { id: { in: probe.filter((id) => !known.has(id)) } },
        include: { promotion: { include: PROMOTION_WITH } },
        orderBy: { id: 'asc' },
      });
      for (const coupon of extra)
        codes.push({
          code: coupon.code,
          couponCodeId: coupon.id,
          couponCode: coupon,
        } as (typeof codes)[number]);
    }
    const seen = new Set<bigint>();
    for (const cc of codes) {
      const coupon = cc.couponCode!;
      const reason = couponReason(coupon, draft.customerUserId, draft.at);
      if (reason) {
        draft.notices.push({
          code: 'promotion.rejected',
          params: { promotionId: coupon.promotion.publicId, code: cc.code, reason },
        });
        continue;
      }
      // One code per promotion counts.
      if (seen.has(coupon.promotionId)) continue;
      seen.add(coupon.promotionId);
      out.push({ row: coupon.promotion, couponCodeId: coupon.id, code: coupon.code });
    }
    return out;
  }

  /** Why the customer cannot use this promotion any more (usage limits), or null. */
  private async limitReason(db: Tx, c: Candidate, customer: bigint): Promise<string | null> {
    const counters = await db.promotionUsageCounter.findMany({
      where: { promotionId: c.row.id, customerKey: { in: [0n, customer] } },
    });
    const total = counters.find((x) => x.customerKey === 0n)?.usedCount ?? 0;
    if (c.row.usageLimitTotal !== null && total >= c.row.usageLimitTotal) return 'usage_limit';
    if (c.row.usageLimitPerCustomer !== null) {
      const own = counters.find((x) => x.customerKey === customer)?.usedCount ?? 0;
      const related = await this.identity.relatedUserIds(db, customer);
      const relatedUsed = related.length
        ? await db.promotionRedemption.count({
            where: {
              promotionId: c.row.id,
              customerUserId: { in: related },
              status: { in: ['reserved', 'applied'] },
            },
          })
        : 0;
      if (own + relatedUsed >= c.row.usageLimitPerCustomer) return 'customer_limit';
    }
    return null;
  }

  private candidateOf(c: Candidate): PromotionCandidate {
    const left = (budget: Prisma.Decimal | null | undefined, spent: Prisma.Decimal | undefined) =>
      budget === null || budget === undefined
        ? null
        : MoneyDecimal.max(D(budget).sub(spent?.toString() ?? '0'), D(0));
    const lefts = [
      left(c.row.budgetAmount, c.row.spentAmount),
      left(c.row.campaign?.budgetAmount, c.row.campaign?.spentAmount),
    ].filter((x): x is MoneyValue => x !== null);
    return {
      id: c.row.publicId,
      kind: c.row.kind,
      priority: c.row.priority,
      stacking: c.row.stacking,
      stackGroup: c.row.stackGroup,
      conditions: c.row.conditions as PromotionConditions,
      benefit: c.row.benefit as PromotionBenefit,
      budgetLeft: lefts.length ? formatMoney(MoneyDecimal.min(...lefts)) : null,
    };
  }

  private async cartLines(
    draft: CheckoutDraft,
    db: Tx,
    addonCodes: readonly string[] = [],
  ): Promise<CartLine[]> {
    const addons = await this.addonDeltas(draft, db, addonCodes);
    const typeIds = [...new Set(draft.orders.map((o) => o.productTypeId))];
    const types = await db.productType.findMany({
      where: { id: { in: typeIds } },
      include: { category: true },
    });
    const category = new Map(types.map((t) => [t.id, t.category.code]));
    const productIds = draft.orders.map((o) => o.catalogProductId).filter((x): x is bigint => x !== null);
    const products = productIds.length
      ? await db.catalogProduct.findMany({
          where: { id: { in: productIds } },
          select: { id: true, publicId: true },
        })
      : [];
    const productPublic = new Map(products.map((p) => [p.id, p.publicId]));
    return draft.orders.flatMap((o, order) =>
      o.lines.map((l, line) => ({
        order,
        line,
        lineType: l.lineType,
        productTypeCode: o.productTypeCode,
        categoryCode: category.get(o.productTypeId) ?? null,
        catalogProductId: o.catalogProductId ? (productPublic.get(o.catalogProductId) ?? null) : null,
        quantity: l.quantity,
        net: formatMoney(D(l.netAmount).sub(l.discountAmount)),
        vatPct: l.vatRatePct,
        // D-497: a standalone sample order; the addons its product line selects.
        sampleOrder: o.quoteSource === 'sample',
        ...(l.lineType === 'product' && addons.has(order) && { addons: addons.get(order) }),
      })),
    );
  }

  private async context(draft: CheckoutDraft, db: Tx, marginFloorPct: string): Promise<PromotionContext> {
    const groups = await db.orderGroup.findMany({
      where: { customerUserId: draft.customerUserId, status: { not: 'cancelled' } },
      select: { status: true },
    });
    const returning = groups.some((g) => !['waiting_payment', 'pending_company_approval'].includes(g.status));
    const postcodes = [...new Set(draft.orders.flatMap((o) => o.legs.map((l) => l.postcode)))];
    const zones = postcodes.length
      ? await db.zonePostcode.findMany({
          where: { postcode: { in: postcodes }, scheme: { code: CUSTOMER_ZONE_SCHEME } },
          include: { zone: true },
        })
      : [];
    const zoneOf = new Map(zones.map((z) => [z.postcode, z.zone.code]));
    return {
      channel: draft.channel,
      segment: returning ? 'returning' : 'new',
      b2b: false,
      firstOrder: groups.length === 0,
      paymentMethod: null,
      // A destination outside every zone fails a zone condition (the engine needs every destination in).
      zoneCodes: postcodes.map((p) => zoneOf.get(p) ?? `unzoned:${p}`),
      marginFloorPct,
    };
  }

  /** Phone and delivery addresses of every placed order feed identity matching (D-053, D-136). */
  private async recordFingerprints(tx: Tx, draft: CheckoutDraft): Promise<void> {
    const user = await tx.user.findUnique({ where: { id: draft.customerUserId }, select: { phone: true } });
    await this.identity.record(tx, draft.customerUserId, 'phone', user?.phone);
    const seen = new Set<string>();
    for (const leg of draft.orders.flatMap((o) => o.legs)) {
      const s = leg.snapshot as { line1?: string; line2?: string | null };
      const key = `${s.line1 ?? ''} ${s.line2 ?? ''} ${leg.subdistrictId ?? ''} ${leg.postcode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await this.identity.record(tx, draft.customerUserId, 'address', key);
    }
  }
}

/** Why a coupon code on the cart no longer works, or null (window, status, assignment, uses). */
export function couponReason(
  coupon: {
    status: string;
    assignedUserId: bigint | null;
    usageLimit: number | null;
    usedCount: number;
    /** P1.5: a code's own end of validity (the D-484 recovery coupon); absent/null = the promotion's window. */
    expiresAt?: Date | null;
    promotion: {
      kind: string;
      status: string;
      startsAt: Date;
      endsAt: Date | null;
      campaign: { status: string; startsAt: Date; endsAt: Date | null } | null;
    };
  },
  customer: bigint,
  at: Date,
): string | null {
  const p = coupon.promotion;
  if (coupon.status === 'disabled') return 'disabled';
  if (coupon.status === 'used_up' || (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit))
    return 'used_up';
  if (coupon.assignedUserId !== null && coupon.assignedUserId !== customer) return 'not_yours';
  if (p.kind !== 'coupon' || p.status !== 'active') return 'inactive';
  if (p.startsAt > at || (p.campaign && p.campaign.startsAt > at)) return 'not_started';
  if (
    (p.endsAt && p.endsAt <= at) ||
    (p.campaign?.endsAt && p.campaign.endsAt <= at) ||
    (coupon.expiresAt && coupon.expiresAt <= at)
  )
    return 'expired';
  if (p.campaign && p.campaign.status !== 'active')
    return p.campaign.status === 'exhausted' ? 'budget_exhausted' : 'inactive';
  return null;
}

/** Public ids of the finishes a quote input names (any key containing "finish", at any depth). */
export function finishRefs(input: unknown, under = false, out: string[] = []): string[] {
  if (typeof input === 'string') {
    if (under && UUID.test(input)) out.push(input);
    return out;
  }
  if (Array.isArray(input)) {
    for (const x of input) finishRefs(x, under, out);
    return out;
  }
  if (input && typeof input === 'object')
    for (const [k, v] of Object.entries(input as Record<string, unknown>))
      finishRefs(v, under || /finish/i.test(k), out);
  return out;
}

/**
 * The quote input without the given finishes (only under keys naming a finish): a finish key is removed, a finish
 * array keeps its other entries; every other id is kept.
 */
export function withoutFinishes(input: unknown, drop: ReadonlySet<string>, under = false): unknown {
  const named = (v: unknown): boolean =>
    (typeof v === 'string' && drop.has(v)) ||
    (!!v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.entries(v).some(([k, x]) => /finish/i.test(k) && typeof x === 'string' && drop.has(x)));
  if (Array.isArray(input))
    return (under ? input.filter((x) => !named(x)) : input).map((x) => withoutFinishes(x, drop, under));
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const finishKey = under || /finish/i.test(k);
      if (finishKey && typeof v === 'string' && drop.has(v)) continue;
      out[k] = withoutFinishes(v, drop, finishKey);
    }
    return out;
  }
  return input;
}
