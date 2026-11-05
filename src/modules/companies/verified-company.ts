import { type Tx } from '@database/prisma.service';

/** A verified company a user is an active member of (D-508). */
export interface VerifiedCompany {
  id: bigint;
  publicId: string;
  taxId: string;
}

/**
 * D-508 the verified companies of a user: active memberships of companies that are `active` with an approved KYC
 * (`kyc_approved_at` set), earliest membership first. Their tax id is the company one-off guard key.
 */
export async function verifiedCompaniesOf(db: Tx, userId: bigint): Promise<VerifiedCompany[]> {
  const rows = await db.companyMember.findMany({
    where: { userId, status: 'active', company: { status: 'active', kycApprovedAt: { not: null } } },
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    select: { company: { select: { id: true, publicId: true, taxId: true } } },
  });
  return rows.map((r) => r.company);
}
