import { type Prisma, type PrismaClient } from '../../../src/generated/prisma/client';

/**
 * P1 loyalty rehearsal (API-CHANGES-P1.md, D-475…D-477): one obviously fake customer whose earn checklist shows three
 * tasks done (sign-up, phone verified, first address) and one held (tax profile — its tax ID is also on a second fake
 * account, so the reward waits in Marketing's `loyalty_reward_review` queue). Written straight to the ledger, at the
 * values of the settings in force, the way the activity handler writes them; the approval request is the engine's
 * first step without its notification. Idempotent: nothing is written when the customer already has the held entry.
 */
export const UAT_POINTS_CUSTOMER_EMAIL = 'points-p1@example.invalid';
const TWIN_EMAIL = 'points-p1-twin@example.invalid';
/** Fake Thai tax ID with a valid check digit (prefix 0000 = obviously fake). */
const SHARED_TAX_ID = (() => {
  const twelve = '000047500001';
  const sum = [...twelve].reduce((total, digit, index) => total + Number(digit) * (13 - index), 0);
  return `${twelve}${(11 - (sum % 11)) % 10}`;
})();

type Tx = Prisma.TransactionClient;

async function customer(tx: Tx, email: string, displayName: string, phone: string) {
  const existing = await tx.user.findFirst({ where: { kind: 'customer', email } });
  const user =
    existing ??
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

async function taxProfile(tx: Tx, userId: bigint, provinceId: bigint) {
  if (await tx.taxProfile.findFirst({ where: { userId, taxId: SHARED_TAX_ID, deletedAt: null } })) return;
  await tx.taxProfile.create({
    data: {
      userId,
      taxType: 'juristic',
      name: 'บริษัท ทดสอบแต้ม จำกัด (ข้อมูลปลอม)',
      taxId: SHARED_TAX_ID,
      branchType: 'head_office',
      branchCode: '00000',
      line1: '47/5 ถนนทดสอบ (ข้อมูลปลอม)',
      postcode: '10000',
      provinceId,
      isDefault: true,
    },
  });
}

async function setting(tx: Tx, key: string): Promise<{ value: unknown; versionId: bigint }> {
  const version = await tx.settingVersion.findFirst({
    where: { setting: { key }, status: 'approved', effectiveFrom: { lte: new Date() } },
    orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
  });
  if (!version)
    throw new Error(`uat-loyalty: setting ${key} has no version in force — run the reference seed`);
  return { value: version.value, versionId: version.id };
}

export async function seedUatLoyaltyP1(prisma: PrismaClient): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const province = await tx.geoProvince.findFirst({ orderBy: { id: 'asc' } });
    const policy = await tx.approvalPolicy.findUnique({ where: { key: 'loyalty_reward_review' } });
    const entity = await tx.entity.findFirst({ where: { isDefault: true, status: 'active' } });
    if (!province || !policy || !entity) return 0;
    const user = await customer(
      tx,
      UAT_POINTS_CUSTOMER_EMAIL,
      'ลูกค้าทดสอบแต้ม (ข้อมูลปลอม)',
      '+66800004751',
    );
    if (await tx.pointsEntry.findFirst({ where: { userId: user.id, entryType: 'earn_tax_profile' } }))
      return 0;
    const twin = await customer(tx, TWIN_EMAIL, 'ลูกค้าทดสอบแต้ม คู่แฝด (ข้อมูลปลอม)', '+66800004752');
    await taxProfile(tx, twin.id, province.id);
    await taxProfile(tx, user.id, province.id);
    if (!(await tx.customerAddress.findFirst({ where: { userId: user.id } })))
      await tx.customerAddress.create({
        data: {
          userId: user.id,
          kind: 'delivery',
          label: 'ร้าน',
          recipientName: 'ลูกค้าทดสอบแต้ม (ข้อมูลปลอม)',
          phone: '+66800004751',
          line1: '47/5 ถนนทดสอบ (ข้อมูลปลอม)',
          postcode: '10000',
          provinceId: province.id,
          isDefault: true,
        },
      });

    const rewards = (await setting(tx, 'loyalty.activity_rewards')).value as Record<
      string,
      string | undefined
    >;
    const value = await setting(tx, 'loyalty.point_value');
    const pointValue = Number(value.value);
    const pointsOf = (baht: string | undefined) => Math.floor(Number(baht ?? '0') / pointValue);
    const now = new Date();
    const expiresAt = new Date(now);
    expiresAt.setUTCMonth(expiresAt.getUTCMonth() + 12);
    const base = {
      userId: user.id,
      pointValue: Number(value.value).toFixed(6),
      pointValueSettingVersionId: value.versionId,
    };

    // Three tasks done: sign-up, phone verified, first address (credited, each with its lot).
    for (const [entryType, baht] of [
      ['earn_signup', rewards['signupBaht']],
      ['earn_phone_verified', rewards['phoneVerifiedBaht']],
      ['earn_address', rewards['addressBaht']],
    ] as const) {
      const points = pointsOf(baht);
      if (points <= 0 || (await tx.pointsEntry.findFirst({ where: { userId: user.id, entryType } })))
        continue;
      const entry = await tx.pointsEntry.create({
        data: {
          ...base,
          entryType,
          points,
          bahtValue: (points * pointValue).toFixed(2),
          status: 'available',
          availableAt: now,
          expiresAt,
        },
      });
      await tx.pointsLot.create({
        data: { earnEntryId: entry.id, userId: user.id, points, remaining: points, expiresAt },
      });
    }

    // One held: the tax profile reward, pending for Marketing (D-477).
    const points = pointsOf(rewards['taxProfileBaht']);
    const held = await tx.pointsEntry.create({
      data: {
        ...base,
        entryType: 'earn_tax_profile',
        points,
        bahtValue: (points * pointValue).toFixed(2),
        status: 'pending',
        meta: { reason: 'held_duplicate_identity', matches: ['tax_id'] },
      },
    });
    const version = await tx.approvalPolicyVersion.findFirst({
      where: { policyId: policy.id, status: 'approved', effectiveFrom: { lte: now } },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
      include: { steps: { orderBy: { stepNo: 'asc' } } },
    });
    const step = version?.steps[0];
    if (!version || !step) throw new Error('uat-loyalty: loyalty_reward_review has no version in force');
    const bahtValue = (points * pointValue).toFixed(2);
    const request = await tx.approvalRequest.create({
      data: {
        entityId: entity.id,
        policyId: policy.id,
        policyVersionId: version.id,
        subjectType: 'points_entry',
        subjectId: held.id,
        subjectPublicId: held.publicId,
        requesterUserId: user.id,
        payloadSnapshot: {
          entryId: held.publicId,
          customerId: user.publicId,
          entryType: 'earn_tax_profile',
          points,
          bahtValue,
          flags: ['duplicate_tax_id'],
          matchedCustomerIds: [twin.publicId],
        },
        amount: bahtValue,
        flags: ['duplicate_tax_id'],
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
    return 1;
  });
}
