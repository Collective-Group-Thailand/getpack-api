import { systemActor } from '@common/context/actor';
import { type Tx } from '@database/prisma.service';
import { Prisma } from '@generated/prisma/client';
import { verifiedCompaniesOf } from '@modules/companies/verified-company';
import { Injectable } from '@nestjs/common';
import { AuditService } from '@platform/audit/audit.service';

/**
 * D-508 first-time rewards once per verified company — pure lists and the DB check. The 14 one-off types of
 * `ux_points_ledger__one_off_rewards` and the first-order bonus count once per company (its tax id) as well as once per
 * account. Accounts without a verified company keep per-account behaviour; no backfill, no clawback.
 */
export const COMPANY_ONE_OFF_TYPES = [
  'earn_signup',
  'earn_line_link',
  'earn_identity_link',
  'earn_phone_verified',
  'earn_profile_completed',
  'earn_tax_profile',
  'earn_address',
  'earn_brand_kit',
  'earn_first_design',
  'earn_team_invite',
  'earn_packaging_profile',
  'earn_line_oa_friend',
  'earn_first_sample',
  'earn_showcase_consent',
] as const;

/** Whether a reward is company-scoped: a one-off type, or the `earn_bonus` of a first order. */
export function companyScoped(entryType: string, meta?: Record<string, unknown> | null): boolean {
  if ((COMPANY_ONE_OFF_TYPES as readonly string[]).includes(entryType)) return true;
  return entryType === 'earn_bonus' && meta?.['reason'] === 'first_order';
}

/** The stamp written on a company-scoped reward (the user's earliest verified membership). */
export interface CompanyStamp {
  companyId: bigint;
  companyTaxId: string;
}

export type CompanyClaim =
  { claimed: true; companyPublicId: string } | { claimed: false; stamp: CompanyStamp | null };

/**
 * Whether a verified company of the user already has a non-reversed entry of that type (and provider): an entry
 * stamped with the company's tax id, or an entry of any of its current active members. Otherwise the stamp to write.
 */
export async function companyClaim(
  db: Tx,
  userId: bigint,
  entryType: string,
  meta?: Record<string, unknown> | null,
): Promise<CompanyClaim> {
  if (!companyScoped(entryType, meta)) return { claimed: false, stamp: null };
  const companies = await verifiedCompaniesOf(db, userId);
  if (companies.length === 0) return { claimed: false, stamp: null };
  const provider = typeof meta?.['provider'] === 'string' ? (meta['provider']) : '';
  const firstOrder = entryType === 'earn_bonus';
  const taxIds = companies.map((c) => c.taxId);
  const companyIds = companies.map((c) => c.id);
  const rows = await db.$queryRaw<{ company_tax_id: string | null; company_id: bigint | null }[]>(Prisma.sql`
    SELECT p.company_tax_id, m.company_id
      FROM points_ledger p
      LEFT JOIN company_members m ON m.user_id = p.user_id AND m.status = 'active' AND m.company_id IN (${Prisma.join(companyIds)})
     WHERE p.entry_type = ${entryType}::points_entry_type
       AND p.status <> 'reversed'
       AND coalesce(p.meta ->> 'provider', '') = ${provider}
       AND (${!firstOrder} OR p.meta ->> 'reason' = 'first_order')
       AND p.user_id <> ${userId}
       AND (p.company_tax_id IN (${Prisma.join(taxIds)}) OR m.company_id IS NOT NULL)
     LIMIT 1`);
  const hit = rows[0];
  if (hit) {
    const company =
      companies.find((c) => c.taxId === hit.company_tax_id) ??
      companies.find((c) => c.id === hit.company_id) ??
      companies[0]!;
    return { claimed: true, companyPublicId: company.publicId };
  }
  return { claimed: false, stamp: { companyId: companies[0]!.id, companyTaxId: companies[0]!.taxId } };
}

/** The audit row of a skipped company duplicate (no customer notification, never names the other user). */
export function auditCompanySkip(
  audit: Pick<AuditService, 'record'>,
  db: Tx,
  user: { publicId: string },
  entryType: string,
  provider: string | null,
  companyPublicId: string,
): Promise<void> {
  return audit.record(db, {
    category: 'finance',
    action: 'loyalty.reward_skipped_company',
    outcome: 'denied',
    actor: systemActor('loyalty.company_claim'),
    resourceType: 'user',
    resourcePublicId: user.publicId,
    data: { entryType, provider, companyId: companyPublicId, reason: 'company_claimed' },
  });
}

/** The checklist entry types a co-member's reward can claim for the company (`store.loyalty.tasks`). */
export async function companyClaimedTypes(
  db: Tx,
  userId: bigint,
): Promise<{ entryType: string; provider: string | null }[]> {
  const companies = await verifiedCompaniesOf(db, userId);
  if (companies.length === 0) return [];
  const taxIds = companies.map((c) => c.taxId);
  const companyIds = companies.map((c) => c.id);
  const rows = await db.$queryRaw<{ entry_type: string; provider: string | null }[]>(Prisma.sql`
    SELECT DISTINCT p.entry_type::text AS entry_type, p.meta ->> 'provider' AS provider
      FROM points_ledger p
      LEFT JOIN company_members m ON m.user_id = p.user_id AND m.status = 'active' AND m.company_id IN (${Prisma.join(companyIds)})
     WHERE p.entry_type::text IN (${Prisma.join([...COMPANY_ONE_OFF_TYPES])})
       AND p.status <> 'reversed'
       AND p.user_id <> ${userId}
       AND (p.company_tax_id IN (${Prisma.join(taxIds)}) OR m.company_id IS NOT NULL)`);
  return rows.map((r) => ({ entryType: r.entry_type, provider: r.provider }));
}

/**
 * D-508 the company one-off guard as the earning paths use it: `check` returns the stamp to write, or null (and audits
 * `loyalty.reward_skipped_company`) when a verified company of the user already claimed the reward.
 */
@Injectable()
export class CompanyClaimsService {
  constructor(private readonly audit: AuditService) {}

  async check(
    db: Tx,
    user: { id: bigint; publicId: string },
    entryType: string,
    meta?: Record<string, unknown> | null,
  ): Promise<{ skip: true } | { skip: false; stamp: CompanyStamp | null }> {
    const claim = await companyClaim(db, user.id, entryType, meta);
    if (!claim.claimed) return { skip: false, stamp: claim.stamp };
    const provider = typeof meta?.['provider'] === 'string' ? (meta['provider']) : null;
    await auditCompanySkip(this.audit, db, user, entryType, provider, claim.companyPublicId);
    return { skip: true };
  }

  claimedTypes(db: Tx, userId: bigint) {
    return companyClaimedTypes(db, userId);
  }
}
