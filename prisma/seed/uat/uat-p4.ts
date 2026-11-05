import { type Prisma, type PrismaClient } from '../../../src/generated/prisma/client';
import { UAT_POINTS_CUSTOMER_EMAIL } from './uat-loyalty';
import { UAT_P2_EMAILS } from './uat-p2';
import { UAT_P3_EMAILS } from './uat-p3';

/**
 * P4 rehearsal layer (API-CHANGES-P4.md "Seed", plans/P4-PLAN.md §8; D-506…D-510), all obviously fake and idempotent:
 * - `loyalty.rollout` at stage `uat` with the UAT companies and test users allowlisted — one UAT customer stays outside
 *   to show the out-of-cohort state; `loyalty.surfaces` stays all on (the tester toggles them);
 * - `loyalty.programme_budget` of THB 30,000 on UAT only, so the P1–P3 activity crosses 80 %;
 * - on the P3 capacity-deal draft: one offer `proposed` to UAT factory A (answer within 3 days) and one `accepted` from
 *   factory B (40 %, cap THB 2,000), with an accrued share on a job of factory B and a netted one on its billing
 *   statement when the populated jobs exist (`pnpm uat:populate`);
 * - one verified company with two members: member A earned `earn_tax_profile` and `earn_brand_kit` for it, so member
 *   B's checklist shows two "บริษัทของคุณรับแต้มนี้แล้ว" rows.
 * Every promotion stays hidden. No real customer or factory is touched.
 */
type Tx = Prisma.TransactionClient;

const DAY = 86_400_000;
export const UAT_P4_REASON = 'UAT rehearsal (P4): stage uat with the UAT allowlists (D-510)';
export const UAT_P4_BUDGET_REASON = 'UAT rehearsal (P4): a THB 30,000 programme budget on UAT only (D-507)';
export const UAT_P4_EMAILS = {
  memberA: 'points-p4-member-a@example.invalid',
  memberB: 'points-p4-member-b@example.invalid',
  outside: 'points-p4-outside@example.invalid',
} as const;
const UAT_P4_COMPANY = 'UAT · บริษัท ทดสอบสมาชิกร่วม จำกัด';
const UAT_P4_TAX_ID = '0999999999401';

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

/** One approved version from now with `amend(value in force)`, never twice (by `reason`), never over a pending one. */
async function amendOnce(
  tx: Tx,
  key: string,
  reason: string,
  amend: (current: Record<string, unknown>) => Record<string, unknown>,
): Promise<number> {
  const setting = await tx.setting.findFirst({ where: { key, scopeType: 'platform' } });
  if (!setting) return 0;
  if (await tx.settingVersion.findFirst({ where: { settingId: setting.id, reason } })) return 0;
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
  await tx.settingVersion.create({
    data: {
      settingId: setting.id,
      versionNo: (last?.versionNo ?? 0) + 1,
      effectiveFrom: now,
      status: 'approved',
      value: amend((inForce?.value ?? {}) as Record<string, unknown>) as Prisma.InputJsonValue,
      reason,
      decidedAt: now,
    },
  });
  return 1;
}

/** The verified company with two members; member A's two one-off rewards stamped with it (D-508). */
async function seedCompanyMembers(tx: Tx, now: Date): Promise<number> {
  const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
  if (!entity) return 0;
  if (await tx.company.findFirst({ where: { legalName: UAT_P4_COMPANY } })) return 0;
  const a = await customer(tx, UAT_P4_EMAILS.memberA, 'UAT · สมาชิก ก (ข้อมูลปลอม)', '+66800004941');
  const b = await customer(tx, UAT_P4_EMAILS.memberB, 'UAT · สมาชิก ข (ข้อมูลปลอม)', '+66800004942');
  const company = await tx.company.create({
    data: {
      entityId: entity.id,
      legalName: UAT_P4_COMPANY,
      taxId: UAT_P4_TAX_ID,
      status: 'active',
      appliedById: a.id,
      kycApprovedAt: new Date(now.getTime() - 10 * DAY),
    },
  });
  for (const [user, roleKeys] of [
    [a, ['company_admin']],
    [b, ['company_buyer']],
  ] as const)
    await tx.companyMember.create({
      data: {
        companyId: company.id,
        userId: user.id,
        status: 'active',
        roleKeys: [...roleKeys],
        joinedAt: new Date(now.getTime() - 9 * DAY),
      },
    });
  const value = '2.500000';
  const expiresAt = new Date(now.getTime() + 365 * DAY);
  for (const entryType of ['earn_tax_profile', 'earn_brand_kit'] as const) {
    const points = 20;
    const entry = await tx.pointsEntry.create({
      data: {
        userId: a.id,
        entryType,
        points,
        pointValue: value,
        bahtValue: '50.00',
        status: 'available',
        availableAt: new Date(now.getTime() - 8 * DAY),
        expiresAt,
        companyId: company.id,
        companyTaxId: UAT_P4_TAX_ID,
      },
    });
    await tx.pointsLot.create({
      data: { earnEntryId: entry.id, userId: a.id, points, remaining: points, expiresAt },
    });
  }
  return 1;
}

/** `loyalty.rollout` at stage `uat`, the UAT companies and test users allowlisted; one customer kept outside. */
async function seedRollout(tx: Tx): Promise<number> {
  await customer(tx, UAT_P4_EMAILS.outside, 'UAT · ลูกค้านอกกลุ่มทดลอง (ข้อมูลปลอม)', '+66800004943');
  const companies = await tx.company.findMany({
    where: { legalName: { startsWith: 'UAT · ' } },
    select: { publicId: true },
  });
  const emails = [
    UAT_POINTS_CUSTOMER_EMAIL,
    ...Object.values(UAT_P2_EMAILS),
    ...Object.values(UAT_P3_EMAILS),
    UAT_P4_EMAILS.memberA,
    UAT_P4_EMAILS.memberB,
  ];
  const users = await tx.user.findMany({
    where: { kind: 'customer', email: { in: emails } },
    select: { publicId: true },
  });
  return amendOnce(tx, 'loyalty.rollout', UAT_P4_REASON, (current) => ({
    ...current,
    stage: 'uat',
    percent: 0,
    allowlistCompanyIds: companies.map((c) => c.publicId),
    allowlistUserIds: users.map((u) => u.publicId),
  }));
}

/** The P3 capacity deal: an offer proposed to factory A, an accepted one from factory B with its shares. */
async function seedCofunding(tx: Tx, now: Date): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const draft = await tx.capacityDealDraft.findFirst({
    where: { promotion: { name: { startsWith: 'UAT · ' } } },
    include: { promotion: true, productType: true },
    orderBy: { weekStart: 'desc' },
  });
  if (!draft) return out;
  if ((await tx.cofundingOffer.count({ where: { promotionId: draft.promotionId } })) > 0) return out;
  const factories = await tx.factory.findMany({
    where: { status: { in: ['active', 'trial'] } },
    orderBy: { code: 'asc' },
    take: 2,
  });
  const proposer = await tx.user.findFirst({ where: { kind: 'staff', email: 'marketing@example.invalid' } });
  const ownerOf = async (factoryId: bigint) =>
    (
      await tx.userRole.findFirst({
        where: { scopeType: 'factory', scopeId: factoryId, revokedAt: null, role: { key: 'factory_owner' } },
        select: { userId: true },
      })
    )?.userId ?? null;
  const b = factories[0];
  const a = factories[1];
  if (!b || !proposer) return out;
  const snapshot = {
    dealName: draft.promotion.name,
    productTypeCode: draft.productType.code,
    productTypeName: draft.productType.nameTh,
    weekStart: draft.weekStart.toISOString().slice(0, 10),
    discountPct: String((draft.promotion.benefit as { pct?: string }).pct ?? '5'),
    startsAt: draft.promotion.startsAt.toISOString(),
    endsAt: draft.promotion.endsAt?.toISOString() ?? null,
  };
  const validFrom = draft.promotion.startsAt;
  const validTo = draft.promotion.endsAt ?? new Date(now.getTime() + 7 * DAY);
  const base = {
    entityId: draft.promotion.entityId,
    promotionId: draft.promotionId,
    capAmount: '2000.00',
    validFrom,
    validTo,
    proposedById: proposer.id,
    proposedAt: now,
    termsSnapshot: snapshot,
    note: 'UAT · ช่วงโรงงานว่าง (ข้อมูลทดสอบ)',
  };
  const accepted = await tx.cofundingOffer.create({
    data: {
      ...base,
      factoryId: b.id,
      mode: 'pct_of_discount',
      sharePct: '40.00',
      respondBy: new Date(Math.min(now.getTime() + 3 * DAY, validTo.getTime())),
      status: 'accepted',
      answeredById: (await ownerOf(b.id)) ?? proposer.id,
      answeredAt: new Date(now.getTime() - 60_000),
    },
  });
  out['uat_p4_cofunding_offers'] = 1;
  if (a) {
    await tx.cofundingOffer.create({
      data: {
        ...base,
        factoryId: a.id,
        mode: 'pct_of_discount',
        sharePct: '30.00',
        respondBy: new Date(Math.min(now.getTime() + 3 * DAY, validTo.getTime())),
      },
    });
    out['uat_p4_cofunding_offers'] = 2;
  }
  // Shares on factory B's populated jobs (`pnpm uat:populate`): one accrued, one netted on its statement.
  let accrued = 0;
  const job = await tx.productionJob.findFirst({
    where: { factoryId: b.id, order: { cancelledAt: null } },
    orderBy: { id: 'desc' },
  });
  if (job) {
    await tx.cofundingContribution.create({
      data: {
        entityId: base.entityId,
        offerId: accepted.id,
        promotionId: draft.promotionId,
        factoryId: b.id,
        orderId: job.orderId,
        productionJobId: job.id,
        discountAmount: '500.00',
        shareAmount: '200.00',
        accruedAt: now,
      },
    });
    accrued += 200;
    out['uat_p4_contributions_accrued'] = 1;
  }
  const statementLine = await tx.billingStatementLine.findFirst({
    where: {
      statement: { factoryId: b.id },
      goodsReceiptId: { not: null },
      goodsReceipt: { orderId: { not: job?.orderId ?? -1n } },
    },
    include: { statement: true, goodsReceipt: true },
    orderBy: { id: 'desc' },
  });
  const gr = statementLine?.goodsReceipt;
  const grJob = gr
    ? await tx.productionJob.findFirst({ where: { factoryId: b.id, orderId: gr.orderId } })
    : null;
  if (statementLine && gr && grJob) {
    const lineNo =
      ((
        await tx.billingStatementLine.findFirst({
          where: { statementId: statementLine.statementId },
          orderBy: { lineNo: 'desc' },
        })
      )?.lineNo ?? 0) + 1;
    const line = await tx.billingStatementLine.create({
      data: {
        statementId: statementLine.statementId,
        lineNo,
        description: `ส่วนร่วมส่วนลด (co-funding) — ${draft.promotion.name}`,
        netAmount: '-200.00',
        vatAmount: '0.00',
        grossAmount: '-200.00',
      },
    });
    const c = await tx.cofundingContribution.create({
      data: {
        entityId: base.entityId,
        offerId: accepted.id,
        promotionId: draft.promotionId,
        factoryId: b.id,
        orderId: gr.orderId,
        productionJobId: grJob.id,
        discountAmount: '500.00',
        shareAmount: '200.00',
        status: 'netted',
        accruedAt: new Date(now.getTime() - DAY),
        nettedAt: now,
        goodsReceiptId: gr.id,
        billingStatementLineId: line.id,
      },
    });
    await tx.billingStatementLine.update({ where: { id: line.id }, data: { cofundingContributionId: c.id } });
    await tx.billingStatement.update({
      where: { id: statementLine.statementId },
      data: {
        netAmount: { decrement: '200.00' },
        grossAmount: { decrement: '200.00' },
      },
    });
    accrued += 200;
    out['uat_p4_contributions_netted'] = 1;
  }
  if (accrued > 0)
    await tx.cofundingOffer.update({
      where: { id: accepted.id },
      data: { accruedAmount: `${accrued}.00`, rowVersion: { increment: 1 } },
    });
  return out;
}

export async function seedUatP4(prisma: PrismaClient): Promise<Record<string, number>> {
  const report: Record<string, number> = {};
  const add = (k: string, n: number) => {
    if (n > 0) report[k] = (report[k] ?? 0) + n;
  };
  await prisma.$transaction(
    async (tx) => {
      const now = new Date();
      add('uat_p4_company_members', await seedCompanyMembers(tx, now));
      add('uat_p4_rollout_uat', await seedRollout(tx));
      add(
        'uat_p4_programme_budget',
        await amendOnce(tx, 'loyalty.programme_budget', UAT_P4_BUDGET_REASON, (current) => ({
          alertPcts: [80, 100],
          monthOverrides: {},
          ...current,
          monthlyBaht: '30000.00',
        })),
      );
      for (const [k, n] of Object.entries(await seedCofunding(tx, now))) add(k, n);
    },
    { timeout: 120_000 },
  );
  return report;
}
