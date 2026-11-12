import { type Prisma, type PrismaClient } from '../../../src/generated/prisma/client';

/**
 * P2 rehearsal layer (API-CHANGES-P2.md, D-490…D-495), all obviously fake and idempotent:
 * - two published survey templates (post-delivery and quarterly), unless a template of that trigger is published;
 * - two **hidden** v2 deals: a bundle (corrugated box + label) and a Silver/Gold `matching_only` deal;
 * - a customer for the ×1.5 reorder campaign, one with a win-back lot (expires in 30 days) and one with a
 *   showcase consent waiting in Marketing's `showcase_consent_review` queue. A reorder campaign belongs to a reorder
 *   reminder of an order history (CHECK `ck_loyalty_campaigns__reorder_bonus`, D-492); the rehearsal has no order of
 *   that customer, so the campaign is written only once such a reminder exists (`ReorderRemindersService.run`).
 * Thai copy carries no factory word (D-481); amounts follow the settings in force.
 */
type Tx = Prisma.TransactionClient;

export const UAT_P2_EMAILS = {
  campaign: 'points-p2-campaign@example.invalid',
  winback: 'points-p2-winback@example.invalid',
  showcase: 'points-p2-showcase@example.invalid',
} as const;

const DAY = 86_400_000;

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

async function setting<T>(tx: Tx, key: string): Promise<{ value: T; versionId: bigint } | null> {
  const version = await tx.settingVersion.findFirst({
    where: { setting: { key }, status: 'approved', effectiveFrom: { lte: new Date() } },
    orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
  });
  return version ? { value: version.value as T, versionId: version.id } : null;
}

const label = (th: string, en: string) => ({ th, en });

export const UAT_SURVEYS = [
  {
    code: 'uat_post_delivery',
    trigger: 'post_delivery' as const,
    title: label('สินค้าที่ได้รับเป็นอย่างไรบ้าง', 'How was your order?'),
    questions: [
      {
        key: 'overall',
        kind: 'rating',
        label: label('ความพึงพอใจโดยรวม', 'Overall satisfaction'),
        required: true,
        min: 1,
        max: 5,
      },
      {
        key: 'print',
        kind: 'single',
        label: label('คุณภาพงานพิมพ์', 'Print quality'),
        required: true,
        options: [
          { key: 'better', label: label('ดีกว่าที่คาด', 'Better than expected') },
          { key: 'as_expected', label: label('ตามที่คาด', 'As expected') },
          { key: 'worse', label: label('ต่ำกว่าที่คาด', 'Below expectations') },
        ],
      },
      {
        key: 'comment',
        kind: 'text',
        label: label('อยากบอกอะไรเราเพิ่มเติม', 'Anything else?'),
        required: false,
      },
    ],
  },
  {
    code: 'uat_quarterly',
    trigger: 'quarterly' as const,
    title: label('ช่วยเราพัฒนา getpack', 'Help us improve getpack'),
    questions: [
      {
        key: 'next_need',
        kind: 'multi',
        label: label('ไตรมาสหน้าคุณสนใจบรรจุภัณฑ์แบบไหน', 'What packaging do you need next quarter?'),
        required: true,
        options: [
          { key: 'corrugated', label: label('กล่องลูกฟูก', 'Corrugated boxes') },
          { key: 'folding_carton', label: label('กล่องกระดาษแข็ง', 'Folding cartons') },
          { key: 'label_sticker', label: label('สติ๊กเกอร์และฉลาก', 'Labels and stickers') },
          { key: 'flexible_pouch', label: label('ซองบรรจุภัณฑ์', 'Pouches') },
        ],
      },
      {
        key: 'recommend',
        kind: 'rating',
        label: label('จะแนะนำ getpack ให้เพื่อนไหม', 'Would you recommend getpack?'),
        required: true,
        min: 0,
        max: 10,
      },
      {
        key: 'order_frequency',
        kind: 'single',
        label: label('คุณสั่งบรรจุภัณฑ์บ่อยแค่ไหน', 'How often do you order packaging?'),
        required: true,
        options: [
          { key: 'monthly', label: label('ทุกเดือน', 'Monthly') },
          { key: 'quarterly', label: label('ทุก 3 เดือน', 'Every 3 months') },
          { key: 'rarely', label: label('นาน ๆ ครั้ง', 'Rarely') },
        ],
      },
      {
        key: 'comment',
        kind: 'text',
        label: label('มีอะไรที่อยากให้เราปรับปรุง', 'What should we improve?'),
        required: false,
      },
    ],
  },
];

async function seedSurveys(tx: Tx): Promise<number> {
  let created = 0;
  for (const s of UAT_SURVEYS) {
    if (
      await tx.surveyTemplate.findFirst({
        where: { OR: [{ code: s.code }, { trigger: s.trigger, status: 'published' }] },
      })
    )
      continue;
    await tx.surveyTemplate.create({
      data: {
        code: s.code,
        trigger: s.trigger,
        status: 'published',
        title: s.title,
        questions: s.questions,
        publishedAt: new Date(),
      },
    });
    created += 1;
  }
  return created;
}

export const UAT_P2_DEALS = [
  {
    slug: 'bundle-box-label',
    name: 'UAT · ชุดกล่องลูกฟูก + ฉลาก ลด 7%',
    stacking: 'stackable' as const,
    stackGroup: 'bundle',
    conditions: { productTypeCodes: ['corrugated', 'label_sticker'], cartProductTypeCountGte: 2 },
    benefit: { type: 'percent', pct: '7', maxAmount: '1000.00' },
    display: {
      headline: label('สั่งกล่องลูกฟูกพร้อมฉลาก ลด 7%', '7% off a corrugated box + label set'),
      subline: label('เพิ่มทั้งชุดลงตะกร้าได้ในคลิกเดียว', 'Add the whole set in one click'),
      badge: label('ชุดคุ้ม', 'Bundle'),
      terms: label(
        'มีกล่องลูกฟูกและสติ๊กเกอร์ในตะกร้าเดียวกัน ลดสูงสุด ฿1,000 ราคาสินค้ารวม VAT แล้ว',
        'Corrugated boxes and labels in one cart; up to ฿1,000; prices include VAT',
      ),
      featured: false,
      listing: 'everyone',
      // Marketing completes each preset's configuration in the editor before publishing (publish guard `bundle_items`).
      bundle: {
        items: [
          { productTypeCode: 'corrugated', configuration: {}, quantity: 500 },
          { productTypeCode: 'label_sticker', configuration: {}, quantity: 1000 },
        ],
      },
    },
  },
  {
    slug: 'members-silver-gold',
    name: 'UAT · สมาชิก Silver/Gold ลด 5%',
    stacking: 'best_of' as const,
    stackGroup: undefined,
    conditions: { productTypeCodes: ['folding_carton'], audience: { tiers: ['silver', 'gold'] } },
    benefit: { type: 'percent', pct: '5', maxAmount: '500.00' },
    display: {
      headline: label('สำหรับสมาชิก Silver และ Gold ลด 5%', '5% off for Silver and Gold members'),
      subline: null,
      badge: label('สำหรับคุณ', 'For you'),
      terms: label(
        'ลดสูงสุด ฿500 ต่อคำสั่งซื้อ ราคาสินค้ารวม VAT แล้ว',
        'Up to ฿500 per order; prices include VAT',
      ),
      featured: false,
      listing: 'matching_only',
      bundle: null,
    },
  },
];

async function seedDeals(tx: Tx): Promise<number> {
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!entity) return 0;
  let created = 0;
  for (const deal of UAT_P2_DEALS) {
    if (await tx.promotion.findFirst({ where: { slug: deal.slug, name: { startsWith: 'UAT · ' } } }))
      continue;
    await tx.promotion.create({
      data: {
        entityId: entity.id,
        name: deal.name,
        description: 'UAT rehearsal deal (fake data, P2)',
        kind: 'automatic',
        priority: 150,
        stacking: deal.stacking,
        stackGroup: deal.stackGroup ?? null,
        startsAt: new Date('2026-11-01T00:00:00+07:00'),
        endsAt: new Date('2026-12-31T23:59:59+07:00'),
        conditions: deal.conditions,
        conditionsSchemaVersion: 2,
        benefit: deal.benefit,
        status: 'active',
        visibility: 'hidden',
        display: deal.display,
        displaySchemaVersion: 2,
        slug: deal.slug,
      },
    });
    created += 1;
  }
  return created;
}

async function seedCampaignCustomer(tx: Tx, now: Date): Promise<number> {
  const user = await customer(tx, UAT_P2_EMAILS.campaign, 'ลูกค้าทดสอบสั่งซ้ำ (ข้อมูลปลอม)', '+66800004931');
  if (await tx.loyaltyCampaign.findFirst({ where: { userId: user.id } })) return 0;
  const reminder = await tx.reorderReminder.findFirst({
    where: { customerUserId: user.id },
    orderBy: { id: 'desc' },
  });
  if (!reminder) return 0;
  const rules = await setting<{ bonusMultiplier: string; windowDays: number }>(
    tx,
    'loyalty.reorder_reminder',
  );
  await tx.loyaltyCampaign.create({
    data: {
      userId: user.id,
      kind: 'reorder_bonus',
      multiplier: rules?.value.bonusMultiplier ?? '1.50',
      skuKey: reminder.skuKey,
      reorderReminderId: reminder.id,
      startsAt: now,
      endsAt: new Date(now.getTime() + (rules?.value.windowDays ?? 14) * DAY),
      reason: 'UAT rehearsal (fake data, P2)',
      settingVersionId: rules?.versionId ?? null,
    },
  });
  return 1;
}

async function seedWinbackCustomer(tx: Tx, now: Date): Promise<number> {
  const user = await customer(tx, UAT_P2_EMAILS.winback, 'ลูกค้าทดสอบกลับมา (ข้อมูลปลอม)', '+66800004932');
  if (await tx.pointsEntry.findFirst({ where: { userId: user.id, entryType: 'earn_bonus' } })) return 0;
  const bonuses = await setting<{ winback: { bonusBaht: string; expiryDays: number } }>(
    tx,
    'loyalty.lifecycle_bonuses',
  );
  const value = await setting<string>(tx, 'loyalty.point_value');
  if (!bonuses || !value) return 0;
  const pointValue = Number(value.value);
  const points = Math.floor(Number(bonuses.value.winback.bonusBaht) / pointValue);
  if (points <= 0) return 0;
  const expiresAt = new Date(now.getTime() + bonuses.value.winback.expiryDays * DAY);
  const entry = await tx.pointsEntry.create({
    data: {
      userId: user.id,
      entryType: 'earn_bonus',
      points,
      bahtValue: (points * pointValue).toFixed(2),
      pointValue: pointValue.toFixed(6),
      pointValueSettingVersionId: value.versionId,
      status: 'available',
      availableAt: now,
      expiresAt,
      meta: { reason: 'winback', cycle: 'uat-rehearsal' },
    },
  });
  await tx.pointsLot.create({
    data: { earnEntryId: entry.id, userId: user.id, points, remaining: points, expiresAt },
  });
  return 1;
}

async function seedShowcaseCustomer(tx: Tx, now: Date): Promise<number> {
  const policy = await tx.approvalPolicy.findUnique({ where: { key: 'showcase_consent_review' } });
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!policy || !entity) return 0;
  const user = await customer(tx, UAT_P2_EMAILS.showcase, 'ร้านทดสอบโชว์ผลงาน (ข้อมูลปลอม)', '+66800004933');
  if (await tx.showcaseConsent.findFirst({ where: { userId: user.id } })) return 0;
  const version = await tx.approvalPolicyVersion.findFirst({
    where: { policyId: policy.id, status: 'approved', effectiveFrom: { lte: now } },
    orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
    include: { steps: { orderBy: { stepNo: 'asc' } } },
  });
  const step = version?.steps[0];
  if (!version || !step) throw new Error('uat-p2: showcase_consent_review has no version in force');
  const scope = ['brand_name', 'packaging_photos'];
  const consent = await tx.showcaseConsent.create({
    data: { userId: user.id, scope, status: 'requested', consentTextVersion: '2026-11-v1', requestedAt: now },
  });
  const request = await tx.approvalRequest.create({
    data: {
      entityId: entity.id,
      policyId: policy.id,
      policyVersionId: version.id,
      subjectType: 'showcase_consent',
      subjectId: consent.id,
      subjectPublicId: consent.publicId,
      requesterUserId: user.id,
      payloadSnapshot: {
        consentId: consent.publicId,
        customerId: user.publicId,
        scope,
        consentTextVersion: '2026-11-v1',
        recentOrderCodes: [],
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
  await tx.showcaseConsent.update({ where: { id: consent.id }, data: { approvalRequestId: request.id } });
  return 1;
}

/** The P2 rehearsal layer; returns what was created (nothing on a re-run). */
export async function seedUatP2(prisma: PrismaClient): Promise<Record<string, number>> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const report: Record<string, number> = {};
    const add = (key: string, n: number) => {
      if (n) report[key] = n;
    };
    add('uat_p2_survey_templates', await seedSurveys(tx));
    add('uat_p2_deals', await seedDeals(tx));
    add('uat_p2_campaign_customers', await seedCampaignCustomer(tx, now));
    add('uat_p2_winback_customers', await seedWinbackCustomer(tx, now));
    add('uat_p2_showcase_requests', await seedShowcaseCustomer(tx, now));
    return report;
  });
}
