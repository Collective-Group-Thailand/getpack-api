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
  if (await tx.settingVersion.findFirst({ where: { settingId: setting.id, reason: UAT_QUOTE_RECOVERY_REASON } }))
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

/** The deals-surface rehearsal layer (P1.5). */
export async function seedUatDeals(prisma: PrismaClient): Promise<Record<string, number>> {
  return prisma.$transaction(async (tx) => {
    const report: Record<string, number> = {};
    const recovery = await enableUatQuoteRecovery(tx);
    if (recovery) report['uat_quote_recovery_enabled'] = recovery;
    return report;
  });
}
