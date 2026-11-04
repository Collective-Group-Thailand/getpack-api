import { formatMoney, MoneyDecimal } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import { Prisma } from '@generated/prisma/client';
import { type SettingsService } from '@platform/settings/settings.service';

/**
 * When a points-ledger entry moves the liability (D-130…D-132, P10, **D-488**), shared by the `points_liability` report,
 * the loyalty analytics and the executive P&L memo.
 *
 * - An **earning** (`earn_*`) counts at `coalesce(available_at, created_at)` once it is credited (`available`, later
 *   `expired`). Rewards credited at once (sign-up, review, P1 onboarding, P2 activity and bonus rewards) had no
 *   `available_at` before P2, so they now count from when they were written (D-488; the ledger is not backfilled).
 * - A **reversed order earning** still counts: its `reversal_claim_refund` entries take the points back. Any other
 *   reversed earning (a held reward Marketing rejected, a first-order bonus cancelled before credit) never had a
 *   liability and has no offsetting entry, so it never counts. Pending earnings never count.
 * - Everything else (redeem, returns, reversals, expiry, adjustments) counts when written.
 */
export interface LedgerMovement {
  entryType: string;
  status: 'pending' | 'available' | 'expired' | 'reversed';
  availableAt: Date | null;
  createdAt: Date;
}

/** The moment an entry moves the liability, or null when it never does (pure mirror of `LIABILITY_AT_SQL`). */
export function liabilityMomentOf(e: LedgerMovement): Date | null {
  if (!e.entryType.startsWith('earn')) return e.createdAt;
  if (e.status === 'available' || e.status === 'expired') return e.availableAt ?? e.createdAt;
  if (e.status === 'reversed' && e.entryType === 'earn_order') return e.availableAt ?? e.createdAt;
  return null;
}

/** SQL of `liabilityMomentOf` over `points_ledger` (alias-free): NULL when the entry never counts. */
export const LIABILITY_AT_SQL = Prisma.sql`(CASE
  WHEN entry_type::text NOT LIKE 'earn%' THEN created_at
  WHEN status IN ('available', 'expired') THEN COALESCE(available_at, created_at)
  WHEN status = 'reversed' AND entry_type = 'earn_order' THEN COALESCE(available_at, created_at)
  ELSE NULL END)`;

/** Entries that moved the liability before `until`. */
export function countedBefore(until: Date): Prisma.Sql {
  return Prisma.sql`${LIABILITY_AT_SQL} < ${until}`;
}

/** Entries that moved the liability in [from, until). */
export function countedBetween(from: Date, until: Date): Prisma.Sql {
  return Prisma.sql`${LIABILITY_AT_SQL} >= ${from} AND ${LIABILITY_AT_SQL} < ${until}`;
}

export interface PointsLiability {
  outstandingPoints: number;
  faceValue: string;
  expectedRedemptionRatePct: string;
  rateConfirmation: string;
  rateSettingVersionId: string;
  estimatedLiability: string;
}

/**
 * The points liability at `asOf` (D-480): outstanding points (every entry that moved the liability before `asOf`), their
 * face value at each entry's point value, and the estimate at the `loyalty.expected_redemption_rate_pct` version in
 * force at `asOf` (provisional 60 %, `pending_cpa`).
 */
export async function pointsLiabilityAt(
  db: Tx,
  settings: SettingsService,
  asOf: Date,
): Promise<PointsLiability> {
  const [rows, rate, meta] = await Promise.all([
    db.$queryRaw<{ points: bigint | null; value: string | null }[]>`
      SELECT sum(points) AS points, sum(points * point_value)::text AS value FROM points_ledger
       WHERE ${countedBefore(asOf)}`,
    settings.at('loyalty.expected_redemption_rate_pct', { at: asOf, tx: db }),
    db.setting.findFirst({
      where: { key: 'loyalty.expected_redemption_rate_pct', scopeType: 'platform' },
      select: { confirmationStatus: true },
    }),
  ]);
  const face = new MoneyDecimal(rows[0]?.value ?? '0');
  const pct = String(rate.value);
  return {
    outstandingPoints: Number(rows[0]?.points ?? 0),
    faceValue: formatMoney(face),
    expectedRedemptionRatePct: pct,
    rateConfirmation: meta?.confirmationStatus ?? 'confirmed',
    rateSettingVersionId: String(rate.versionId),
    estimatedLiability: formatMoney(face.mul(pct).div(100)),
  };
}
