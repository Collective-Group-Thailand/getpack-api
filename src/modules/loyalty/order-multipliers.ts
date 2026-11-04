import { type Tx } from '@database/prisma.service';
import { type Audience, loadAudienceFacts, matchesAudience } from '@modules/promotions/audience';
import { skuKeyOfOrder } from '@modules/reorders/sku-key';
import { type SettingsService } from '@platform/settings/settings.service';

import {
  anniversaryMultiplier,
  bestCampaign,
  bestPromotionMultiplier,
  type OrderMultiplierFactors,
  paymentMultiplier,
} from './points-math';

/** A promotion perk as the checkout stores it in the redemption snapshot (`promotion-engine` `Perk`). */
export interface StoredPerk {
  promotionId: string;
  type: string;
  value: unknown;
}

/**
 * The reorder campaign an order earns ×bonus from (D-492): an active-window `reorder_bonus` campaign of the customer
 * whose SKU is the SKU the order reorders (a D-153 reorder, `reorder_of_order_id`), the order placed inside the window.
 * Campaigns that ended since still count for orders placed while they ran; cancelled ones never do.
 */
export async function reorderCampaignFor(
  db: Tx,
  order: { customerUserId: bigint; reorderOfOrderId: bigint | null; createdAt: Date },
): Promise<{ id: bigint; publicId: string; multiplier: string; reorderReminderId: bigint | null } | null> {
  if (order.reorderOfOrderId === null) return null;
  const campaigns = await db.loyaltyCampaign.findMany({
    where: {
      userId: order.customerUserId,
      kind: 'reorder_bonus',
      status: { not: 'cancelled' },
      startsAt: { lte: order.createdAt },
      endsAt: { gt: order.createdAt },
    },
    orderBy: { multiplier: 'desc' },
  });
  if (campaigns.length === 0) return null;
  const key = await skuKeyOfOrder(db, order.reorderOfOrderId);
  const c = key ? campaigns.find((x) => x.skuKey === key) : undefined;
  return c
    ? {
        id: c.id,
        publicId: c.publicId,
        multiplier: c.multiplier.toFixed(2),
        reorderReminderId: c.reorderReminderId,
      }
    : null;
}

/**
 * D-499: the best admin-rule campaign for an order — window containing its creation, its product type, an audience the
 * customer matches (facts at the order's creation); null without one.
 */
export async function campaignMultiplierFor(
  db: Tx,
  order: { customerUserId: bigint; productTypeId: bigint; createdAt: Date },
): Promise<{ id: bigint; publicId: string; multiplier: string; name: string | null } | null> {
  const rows = await db.loyaltyCampaign.findMany({
    where: {
      kind: 'admin_rule',
      status: { not: 'cancelled' },
      startsAt: { lte: order.createdAt },
      endsAt: { gt: order.createdAt },
    },
  });
  if (rows.length === 0) return null;
  const type = await db.productType.findUnique({
    where: { id: order.productTypeId },
    select: { code: true },
  });
  const needsFacts = rows.some((r) => r.audience && Object.keys(r.audience as object).length > 0);
  const facts = needsFacts ? await loadAudienceFacts(db, order.customerUserId, order.createdAt) : null;
  const best = bestCampaign(
    rows.map((r) => ({
      id: r.publicId,
      multiplier: r.multiplier.toFixed(2),
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      productTypeCodes: r.productTypeCodes.length ? r.productTypeCodes : null,
      audienceMatches: matchesAudience((r.audience ?? undefined) as Audience | undefined, facts),
    })),
    { createdAt: order.createdAt, productTypeCode: type?.code ?? '' },
  );
  if (!best) return null;
  const row = rows.find((r) => r.publicId === best.id)!;
  return { id: row.id, publicId: row.publicId, multiplier: best.multiplier, name: row.name };
}

/** The perks of the promotions applied to an order group (reserved or applied redemptions). */
export async function groupPerks(db: Tx, orderGroupId: bigint): Promise<StoredPerk[]> {
  const rows = await db.promotionRedemption.findMany({
    where: { orderGroupId, status: { in: ['reserved', 'applied'] } },
    select: { snapshot: true },
  });
  return rows.flatMap((r) => (r.snapshot as { perks?: StoredPerk[] } | null)?.perks ?? []);
}

/**
 * D-495 multipliers of a completed order: its customer's tier, the payment-method bonus over the group's succeeded
 * payments, the reorder campaign and the best promotion `points_multiplier`; plus the setting's cap.
 */
export async function orderFactors(
  db: Tx,
  settings: SettingsService,
  order: {
    customerUserId: bigint;
    orderGroupId: bigint;
    reorderOfOrderId: bigint | null;
    createdAt: Date;
    productTypeId: bigint;
  },
  tier: string,
  at: Date,
): Promise<{
  factors: OrderMultiplierFactors;
  maxCombined: string;
  settingVersionId: bigint;
  perks: StoredPerk[];
  campaign: Awaited<ReturnType<typeof reorderCampaignFor>>;
  adminCampaign: Awaited<ReturnType<typeof campaignMultiplierFor>>;
}> {
  const [setting, payments, campaign, perks, adminCampaign, user] = await Promise.all([
    settings.at('loyalty.order_multipliers', { at, tx: db }),
    db.payment.findMany({
      where: {
        orderGroupId: order.orderGroupId,
        status: { in: ['succeeded', 'partially_refunded', 'refunded'] },
      },
      select: { method: true },
    }),
    reorderCampaignFor(db, order),
    groupPerks(db, order.orderGroupId),
    campaignMultiplierFor(db, order),
    db.user.findUnique({ where: { id: order.customerUserId }, select: { createdAt: true } }),
  ]);
  return {
    factors: {
      tier,
      paymentMethod: paymentMultiplier(
        payments.map((p) => p.method),
        setting.value.paymentMethod,
      ),
      reorderCampaign: campaign?.multiplier ?? '1',
      promotion: bestPromotionMultiplier(perks),
      campaign: adminCampaign?.multiplier ?? '1',
      anniversary: user
        ? anniversaryMultiplier(user.createdAt, order.createdAt, setting.value.anniversary)
        : '1',
      // Early pay is known only when the group is paid: applied when the pending entry is credited (`creditDue`).
      earlyPay: '1',
    },
    maxCombined: setting.value.maxCombined,
    settingVersionId: setting.versionId,
    perks,
    campaign,
    adminCampaign,
  };
}
