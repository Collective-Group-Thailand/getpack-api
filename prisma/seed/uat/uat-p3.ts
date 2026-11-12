import { type Prisma, type PrismaClient } from '../../../src/generated/prisma/client';

/**
 * P3 rehearsal layer (API-CHANGES-P3.md, plans/P3-PLAN.md §8; D-497…D-503), all obviously fake and idempotent:
 * - the 8 reward-catalogue items and their hidden system promotions (`reward.<code>`, "UAT · " names);
 * - a Platinum customer with this quarter's perk coupon granted;
 * - a Gold company with a THB 200,000 base limit, and `b2b.credit_tier_uplift.enabled = true` on UAT only;
 * - an admin campaign ×1.5 on corrugated boxes;
 * - a capacity deal drafted for next week, hidden and in draft (no discount applies), its approval requested.
 * No real customer is touched; Thai copy carries no factory word (D-481) and says "แต้ม" (D-489).
 */
type Tx = Prisma.TransactionClient;

const DAY = 86_400_000;
export const UAT_P3_REASON = 'UAT rehearsal (P3): credit tier uplift enabled on UAT only (D-501)';
export const UAT_P3_EMAILS = {
  platinum: 'points-p3-platinum@example.invalid',
  company: 'points-p3-company@example.invalid',
} as const;

const t = (th: string, en: string) => ({ th, en });

/** API-CHANGES-P3.md "Seed": codes, costs and values of the 8 rehearsal items. */
export const UAT_REWARD_ITEMS = [
  {
    code: 'cash_off_50',
    kind: 'cash_off',
    name: t('ส่วนลด ฿50', 'THB 50 off'),
    description: t('ใช้กับคำสั่งซื้อขั้นต่ำ ฿250', 'For orders from THB 250'),
    costPoints: 20,
    value: { type: 'fixed', amount: '50.00' },
    constraints: { minOrderValue: '250.00' },
  },
  {
    code: 'cash_off_100',
    kind: 'cash_off',
    name: t('ส่วนลด ฿100', 'THB 100 off'),
    description: t('ใช้กับคำสั่งซื้อขั้นต่ำ ฿500', 'For orders from THB 500'),
    costPoints: 40,
    value: { type: 'fixed', amount: '100.00' },
    constraints: { minOrderValue: '500.00' },
  },
  {
    code: 'cash_off_250',
    kind: 'cash_off',
    name: t('ส่วนลด ฿250', 'THB 250 off'),
    description: t('ใช้กับคำสั่งซื้อขั้นต่ำ ฿1,250', 'For orders from THB 1,250'),
    costPoints: 100,
    value: { type: 'fixed', amount: '250.00' },
    constraints: { minOrderValue: '1250.00' },
  },
  {
    code: 'free_shipping',
    kind: 'free_shipping',
    name: t('ส่งฟรี 1 คำสั่งซื้อ', 'Free shipping on one order'),
    description: t('ใช้กับคำสั่งซื้อขั้นต่ำ ฿2,000', 'For orders from THB 2,000'),
    costPoints: 60,
    value: { type: 'free_shipping' },
    constraints: { minOrderValue: '2000.00' },
  },
  {
    code: 'free_sample',
    kind: 'free_sample',
    name: t('ตัวอย่างฟรี 1 ชิ้น', 'One free sample'),
    description: t('แลกได้ 1 ครั้งต่อ 3 เดือน', 'Once every 3 months'),
    costPoints: 80,
    value: { type: 'free_sample', maxAmount: '500.00' },
    constraints: { perUserEveryMonths: 3 },
  },
  {
    code: 'free_rush',
    kind: 'free_rush',
    name: t('ผลิตด่วนฟรี (ตามคิว)', 'Free rush production (subject to schedule)'),
    description: t('ใช้ได้เมื่อคิวผลิตรองรับ', 'When the production schedule allows'),
    costPoints: 120,
    value: { type: 'free_rush', daysSaved: 2 },
    constraints: {},
  },
  {
    code: 'print_upgrade',
    kind: 'free_addon',
    name: t('อัปเกรดเคลือบ Spot UV', 'Spot UV upgrade'),
    description: t('ใช้กับกล่องพิมพ์ที่เลือก Spot UV', 'For printed boxes with Spot UV selected'),
    costPoints: 100,
    value: { type: 'free_addon', addonCode: 'spot_uv', maxAmount: '1500.00' },
    constraints: { productTypeCodes: ['folding_carton'] },
  },
  {
    code: 'artwork_round',
    kind: 'revision_round',
    name: t('แก้แบบเพิ่มฟรี 1 รอบ', 'One extra free revision round'),
    description: t('ใช้กับคำสั่งซื้อที่จ้างออกแบบ', 'For orders with a design service'),
    costPoints: 40,
    value: { type: 'revision_round', rounds: 1 },
    constraints: {},
  },
] as const;

const quarterOf = (at: Date) => {
  const b = new Date(at.getTime() + 7 * 3_600_000);
  const q = Math.floor(b.getUTCMonth() / 3) + 1;
  const lastMonth = q * 3;
  const lastDay = new Date(Date.UTC(b.getUTCFullYear(), lastMonth, 0)).getUTCDate();
  return {
    period: `${b.getUTCFullYear()}-Q${q}`,
    end: new Date(
      `${b.getUTCFullYear()}-${String(lastMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T23:59:59+07:00`,
    ),
  };
};

async function customer(tx: Tx, email: string, displayName: string, phone: string) {
  const user =
    (await tx.user.findFirst({ where: { kind: 'customer', email } })) ??
    (await tx.user.create({
      data: {
        kind: 'customer',
        status: 'active',
        email,
        emailVerifiedAt: new Date(),
        phone,
        phoneVerifiedAt: new Date(),
        displayName,
      },
    }));
  await tx.customerProfile.createMany({
    data: [{ userId: user.id, createdVia: 'self' }],
    skipDuplicates: true,
  });
  return user;
}

async function seedRewardItems(tx: Tx, now: Date): Promise<number> {
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!entity) return 0;
  let created = 0;
  for (const [i, item] of UAT_REWARD_ITEMS.entries()) {
    if (await tx.rewardCatalogItem.findUnique({ where: { code: item.code } })) continue;
    const c = item.constraints as { minOrderValue?: string; productTypeCodes?: string[] };
    const promotion =
      (await tx.promotion.findUnique({ where: { systemKey: `reward.${item.code}` } })) ??
      (await tx.promotion.create({
        data: {
          entityId: entity.id,
          systemKey: `reward.${item.code}`,
          origin: 'system',
          name: `UAT · แลกแต้ม — ${item.name.th} (ระบบ)`,
          description: `D-498 reward catalogue item ${item.code} (UAT rehearsal)`,
          kind: 'coupon',
          priority: 70,
          stacking: 'stackable',
          stackGroup: `reward:${item.kind}`,
          startsAt: new Date(now.getTime() - DAY),
          conditions: {
            ...(c.minOrderValue && { minOrderValue: c.minOrderValue }),
            ...(c.productTypeCodes && { productTypeCodes: [...c.productTypeCodes] }),
          },
          benefit: item.value,
          benefitSchemaVersion: 2,
          status: 'active',
          visibility: 'hidden',
        },
      }));
    await tx.rewardCatalogItem.create({
      data: {
        code: item.code,
        kind: item.kind,
        name: item.name,
        description: item.description,
        costPoints: item.costPoints,
        value: item.value,
        constraints: item.constraints,
        validityDays: 90,
        activeFrom: new Date(now.getTime() - DAY),
        status: 'active',
        sortOrder: (i + 1) * 10,
        promotionId: promotion.id,
      },
    });
    created += 1;
  }
  return created;
}

/** A Platinum customer with this quarter's free-rush perk coupon (D-500), as `recalculateTiers` would grant it. */
async function seedPlatinumCustomer(tx: Tx, now: Date): Promise<number> {
  const user = await customer(tx, UAT_P3_EMAILS.platinum, 'UAT · ลูกค้า Platinum', '+66890000301');
  const { period, end } = quarterOf(now);
  await tx.loyaltyMembership.upsert({
    where: { userId: user.id },
    create: {
      userId: user.id,
      tier: 'platinum',
      spend12m: '612400.00',
      multiplier: '2.00',
      evaluatedAt: now,
    },
    update: {},
  });
  if (await tx.tierPerkGrant.findFirst({ where: { userId: user.id, period } })) return 0;
  const item = await tx.rewardCatalogItem.findUnique({ where: { code: 'free_rush' } });
  if (!item) return 0;
  const coupon = await tx.couponCode.create({
    data: {
      promotionId: item.promotionId,
      code: `UATP3-RUSH-${String(user.id)}-${period.replace('-', '')}`,
      assignedUserId: user.id,
      usageLimit: 1,
      expiresAt: end,
    },
  });
  const redemption = await tx.rewardRedemption.create({
    data: {
      userId: user.id,
      itemId: item.id,
      source: 'tier_perk',
      pointsSpent: 0,
      bahtValue: '0.00',
      couponCodeId: coupon.id,
      expiresAt: end,
      perkPeriod: period,
      itemSnapshot: { code: item.code, kind: item.kind, name: item.name, value: item.value, costPoints: 0 },
    },
  });
  await tx.tierPerkGrant.create({
    data: {
      userId: user.id,
      tier: 'platinum',
      period,
      perkCode: 'quarterly_free_rush',
      redemptionId: redemption.id,
    },
  });
  return 1;
}

/** A Gold-rehearsal company with a THB 200,000 approved permanent base limit (the uplift job derives from it). */
async function seedUpliftCompany(tx: Tx, now: Date): Promise<number> {
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!entity) return 0;
  if (await tx.company.findFirst({ where: { legalName: 'UAT · บริษัท ทดสอบวงเงิน จำกัด' } })) return 0;
  const admin = await customer(tx, UAT_P3_EMAILS.company, 'UAT · ผู้ดูแลบริษัท', '+66890000302');
  const company = await tx.company.create({
    data: {
      entityId: entity.id,
      legalName: 'UAT · บริษัท ทดสอบวงเงิน จำกัด',
      taxId: '0999999999301',
      status: 'active',
      kycApprovedAt: new Date(now.getTime() - 30 * DAY),
      creditStatus: 'credit',
      appliedById: admin.id,
      paidOrdersCount: 3,
    },
  });
  const limit = await tx.companyCreditLimit.create({ data: { companyId: company.id } });
  await tx.companyCreditLimitVersion.create({
    data: {
      creditLimitId: limit.id,
      versionNo: 1,
      effectiveFrom: new Date(now.getTime() - 30 * DAY),
      status: 'approved',
      limitAmount: '200000.00',
      termDays: 30,
      eligibilityBasis: 'paid_orders',
      reason: 'UAT · วงเงินฐานสำหรับทดสอบการปรับวงเงินตามระดับ',
      origin: 'request',
      decidedAt: new Date(now.getTime() - 30 * DAY),
    },
  });
  return 1;
}

/** `b2b.credit_tier_uplift.enabled = true` on UAT only: one effective-dated version from now (never twice). */
async function enableUatUplift(tx: Tx): Promise<number> {
  const setting = await tx.setting.findFirst({
    where: { key: 'b2b.credit_tier_uplift', scopeType: 'platform' },
  });
  if (!setting) return 0;
  if (await tx.settingVersion.findFirst({ where: { settingId: setting.id, reason: UAT_P3_REASON } }))
    return 0;
  const pending = await tx.settingVersion.count({
    where: { settingId: setting.id, status: { in: ['draft', 'proposed', 'pending_acceptance'] } },
  });
  if (pending > 0) return 0;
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
      value: {
        factors: { gold: '1.50', platinum: '2.00' },
        capAmount: '1000000.00',
        spendBasis: 'company_12m',
        ...value,
        enabled: true,
      },
      reason: UAT_P3_REASON,
      decidedAt: now,
    },
  });
  return 1;
}

async function seedAdminCampaign(tx: Tx, now: Date): Promise<number> {
  if (await tx.loyaltyCampaign.findFirst({ where: { kind: 'admin_rule', reason: 'uat_p3_corrugated' } }))
    return 0;
  await tx.loyaltyCampaign.create({
    data: {
      kind: 'admin_rule',
      name: 'UAT · สะสมแต้มกล่องลูกฟูก ×1.5',
      multiplier: '1.50',
      startsAt: new Date(now.getTime() - DAY),
      endsAt: new Date(now.getTime() + 30 * DAY),
      productTypeCodes: ['corrugated'],
      audience: { tiers: ['silver', 'gold', 'platinum'] },
      audienceSchemaVersion: 2,
      reason: 'uat_p3_corrugated',
    },
  });
  return 1;
}

/** One capacity deal for next week: hidden, in draft (no discount applies) and waiting for Marketing (D-502). */
async function seedCapacityDeal(tx: Tx, now: Date): Promise<number> {
  const type = await tx.productType.findUnique({ where: { code: 'corrugated' } });
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!type || !entity) return 0;
  const b = new Date(now.getTime() + 7 * 3_600_000);
  const dow = b.getUTCDay();
  const nextMonday = new Date(
    Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() + ((8 - dow) % 7 || 7)),
  );
  const weekStart = nextMonday.toISOString().slice(0, 10);
  if (
    await tx.capacityDealDraft.findUnique({
      where: { productTypeId_weekStart: { productTypeId: type.id, weekStart: nextMonday } },
    })
  )
    return 0;
  const sunday = new Date(nextMonday.getTime() + 6 * DAY).toISOString().slice(0, 10);
  const promotion = await tx.promotion.create({
    data: {
      entityId: entity.id,
      origin: 'capacity_deal',
      name: `UAT · ดีลคิวว่าง — ${type.nameTh} สัปดาห์ ${weekStart}`,
      description: 'D-502 capacity deal (UAT rehearsal)',
      kind: 'automatic',
      priority: 80,
      stacking: 'stackable',
      stackGroup: 'capacity_deal',
      startsAt: now,
      endsAt: new Date(`${sunday}T23:59:59+07:00`),
      conditions: { productTypeCodes: [type.code] },
      benefit: { type: 'percent', pct: '5' },
      status: 'draft',
      visibility: 'hidden',
      display: {
        headline: { th: `สั่ง${type.nameTh}สัปดาห์นี้ ลด 5%`, en: `Order ${type.nameEn} this week: 5% off` },
        terms: {
          th: `ส่วนลด 5% สำหรับ${type.nameTh}ที่สั่งภายในสัปดาห์นี้ ราคารวม VAT แล้ว`,
          en: '5% off this week; prices include VAT',
        },
        subline: null,
        badge: null,
        featured: false,
      },
      displaySchemaVersion: 2,
    },
  });
  const draft = await tx.capacityDealDraft.create({
    data: {
      productTypeId: type.id,
      weekStart: nextMonday,
      freePct: '41.50',
      promotionId: promotion.id,
      provider: 'uat',
    },
  });
  // The approval, requested by a staff user (who therefore cannot approve it); skipped when there is none.
  const requester = await tx.user.findFirst({
    where: { kind: 'staff', status: 'active' },
    orderBy: { id: 'asc' },
  });
  const policy = await tx.approvalPolicy.findUnique({ where: { key: 'capacity_deal_publish' } });
  const version = policy
    ? await tx.approvalPolicyVersion.findFirst({
        where: { policyId: policy.id, status: 'approved', effectiveFrom: { lte: now } },
        orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
        include: { steps: { orderBy: { stepNo: 'asc' } } },
      })
    : null;
  const step = version?.steps[0];
  if (!requester || !policy || !version || !step) return 1;
  const request = await tx.approvalRequest.create({
    data: {
      entityId: entity.id,
      policyId: policy.id,
      policyVersionId: version.id,
      subjectType: 'promotion',
      subjectId: promotion.id,
      subjectPublicId: promotion.publicId,
      requesterUserId: requester.id,
      payloadSnapshot: {
        promotionId: promotion.publicId,
        productTypeCode: type.code,
        productTypeName: type.nameTh,
        weekStart,
        freePct: '41.50',
      },
      status: 'pending',
      currentStepNo: step.stepNo,
    },
  });
  await tx.approvalRequestStep.create({
    data: {
      requestId: request.id,
      stepNo: step.stepNo,
      approverRoleId: step.approverRoleId,
      quorum: step.quorum,
    },
  });
  await tx.capacityDealDraft.update({ where: { id: draft.id }, data: { approvalRequestId: request.id } });
  return 1;
}

/** The P3 rehearsal layer; returns what was created (nothing on a re-run). */
export async function seedUatP3(prisma: PrismaClient): Promise<Record<string, number>> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const report: Record<string, number> = {};
    const add = (key: string, n: number) => {
      if (n) report[key] = n;
    };
    add('uat_p3_reward_items', await seedRewardItems(tx, now));
    add('uat_p3_platinum_customers', await seedPlatinumCustomer(tx, now));
    add('uat_p3_uplift_companies', await seedUpliftCompany(tx, now));
    add('uat_p3_uplift_enabled', await enableUatUplift(tx));
    add('uat_p3_admin_campaigns', await seedAdminCampaign(tx, now));
    add('uat_p3_capacity_deals', await seedCapacityDeal(tx, now));
    return report;
  });
}
