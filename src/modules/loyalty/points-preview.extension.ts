import { MoneyDecimal } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import {
  type CheckoutDraft,
  type CheckoutExtension,
  CheckoutExtensions,
  type PointsPreview,
} from '@modules/checkout/checkout.extensions';
import { Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { SettingsService } from '@platform/settings/settings.service';

import { LoyaltyService } from './loyalty.service';
import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { campaignMultiplierFor, reorderCampaignFor, type StoredPerk } from './order-multipliers';
import { anniversaryMultiplier, bestPromotionMultiplier, earnOrderPoints } from './points-math';
import { cappedFactors } from './programme-budget';
import { ProgrammeBudgetService } from './programme-budget.service';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());

/**
 * Checkout extension `points_preview` (order 990, after every price adjustment; U-B0.1): what the checkout
 * preview shows about points — the balance, the smallest and largest redemption (D-133) and the points the order
 * earns (D-130: per THB paid before VAT, excluding shipping, after discounts, times the tier multiplier). Reads
 * only. The margin-floor cap is left to the redemption itself (`points.capped`), so no margin is disclosed.
 */
@Injectable()
export class PointsPreviewCheckout implements CheckoutExtension, OnModuleInit {
  readonly key = 'points_preview';
  readonly order = 990;

  constructor(
    private readonly extensions: CheckoutExtensions,
    private readonly settings: SettingsService,
    private readonly loyalty: LoyaltyService,
    @Optional() private readonly rollout?: LoyaltyRolloutService,
    @Optional() private readonly budget?: ProgrammeBudgetService,
  ) {}

  onModuleInit(): void {
    this.extensions.register(this);
  }

  async adjust(draft: CheckoutDraft, db: Tx): Promise<void> {
    // No membership row yet (tiers are recomputed later) → the base tier, as when points are earned.
    const membership = await db.loyaltyMembership.findUnique({ where: { userId: draft.customerUserId } });
    const multiplier = membership?.multiplier.toString() ?? '1';
    const [value, limits, rate, balance, orderMultipliers] = await Promise.all([
      this.settings.at('loyalty.point_value', { at: draft.at }),
      this.settings.at('loyalty.redemption_limits', { at: draft.at }),
      this.settings.at('loyalty.earn_rate', { at: draft.at }),
      this.loyalty.availableBalance(db, draft.customerUserId, draft.at),
      this.settings.at('loyalty.order_multipliers', { at: draft.at }),
    ]);
    // D-495 factors: the promotion perks the `promotions` extension (order 100) applied, the reorder campaign per order.
    const applied =
      (draft.state['promotions'] as { applied?: { snapshot?: { perks?: StoredPerk[] } }[] } | undefined)
        ?.applied ?? [];
    const promotion = bestPromotionMultiplier(applied.flatMap((a) => a.snapshot?.perks ?? []));
    const { multiplier: bonus, methods } = orderMultipliers.value.paymentMethod;
    const maxCombined = orderMultipliers.value.maxCombined;
    const pointValue = D(String(value.value));
    const redeemedPoints = (draft.state['points'] as { points?: number } | undefined)?.points ?? 0;
    const gross = draft.orders
      .flatMap((o) => o.lines)
      .reduce((a, l) => a.add(l.grossAmount), D(0))
      .add(pointValue.mul(redeemedPoints));
    const byPct = gross.mul(limits.value.maxPctOfOrder).div(100).div(pointValue).floor().toNumber();
    const user = await db.user.findUnique({
      where: { id: draft.customerUserId },
      select: { createdAt: true },
    });
    // D-510 cohort (baseline: tier only) and D-507 budget cap (campaign-type factors 1) — as `earnForOrder` will.
    const inCohort = this.rollout ? await this.rollout.inCohort(db, draft.customerUserId) : true;
    const budgetExhausted = inCohort && !!this.budget && (await this.budget.exhausted(draft.at, db));
    let toEarn = 0;
    let withBonus = 0;
    let shown: PointsPreview['multipliers'] | null = null;
    for (const o of draft.orders) {
      const base = o.lines
        .filter((l) => l.lineType !== 'shipping')
        .reduce((a, l) => a.add(D(l.netAmount).sub(l.discountAmount)), D(0));
      const campaign = await reorderCampaignFor(db, {
        customerUserId: draft.customerUserId,
        reorderOfOrderId: o.reorderOfOrderId,
        createdAt: draft.at,
      });
      const admin = await campaignMultiplierFor(db, {
        customerUserId: draft.customerUserId,
        productTypeId: o.productTypeId,
        createdAt: draft.at,
      });
      const factors = cappedFactors(
        {
          tier: multiplier,
          // No payment method is declared at checkout: `toEarn` carries no payment bonus (contract).
          paymentMethod: '1',
          reorderCampaign: campaign?.multiplier ?? '1',
          promotion,
          // D-499: the best admin campaign and the anniversary month; early pay is known only once paid.
          campaign: admin?.multiplier ?? '1',
          anniversary: user
            ? anniversaryMultiplier(user.createdAt, draft.at, orderMultipliers.value.anniversary)
            : '1',
          earlyPay: '1',
        },
        { budgetExhausted, inCohort },
      );
      const now = earnOrderPoints(base, rate.value.bahtPerPoint, factors, maxCombined);
      const paid = earnOrderPoints(
        base,
        rate.value.bahtPerPoint,
        { ...factors, paymentMethod: inCohort ? bonus : '1' },
        maxCombined,
      );
      toEarn += now.points;
      withBonus += paid.points;
      // The breakdown shown: the order with the largest combined multiplier (one per checkout in practice).
      if (!shown || D(now.multipliers.combined).gt(shown.combined))
        shown = { ...now.multipliers, budgetCapped: budgetExhausted };
    }
    draft.preview.points = {
      balance,
      pointValue: pointValue.toFixed(2),
      minimumPoints: D(limits.value.minimumBaht).div(pointValue).ceil().toNumber(),
      maximumPoints: Math.max(Math.min(balance, byPct), 0),
      redeemedPoints,
      toEarn,
      multipliers: shown ?? {
        tier: D(multiplier).toFixed(2),
        paymentMethod: '1.00',
        reorderCampaign: '1.00',
        promotion: D(promotion).toFixed(2),
        campaign: '1.00',
        anniversary: '1.00',
        earlyPay: '1.00',
        combined: D(multiplier).mul(promotion).toDecimalPlaces(2).toFixed(2),
        capped: false,
        budgetCapped: budgetExhausted,
      },
      paymentBonus:
        inCohort && D(bonus).gt(1) ? { multiplier: D(bonus).toFixed(2), methods: [...methods] } : null,
      toEarnWithPaymentBonus: withBonus,
      // D-499: offered on a credit-term checkout (the company `credit_term` schedule) when the setting has early pay.
      earlyPayBonus:
        inCohort &&
        orderMultipliers.value.earlyPay &&
        D(orderMultipliers.value.earlyPay.multiplier).gt(1) &&
        creditTerm(draft)
          ? { multiplier: D(orderMultipliers.value.earlyPay.multiplier).toFixed(2) }
          : null,
    };
  }
}

/** Whether the checkout is a credit-term order (the company credit extension, order 850, approved it; D-121). */
function creditTerm(draft: CheckoutDraft): boolean {
  return draft.state['creditApproved'] === true;
}
