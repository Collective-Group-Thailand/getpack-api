import { systemActor } from '@common/context/actor';
import { type Tx } from '@database/prisma.service';
import { Injectable } from '@nestjs/common';
import { AuditService } from '@platform/audit/audit.service';
import { type LoyaltyRolloutSetting } from '@platform/settings/setting-keys';
import { SettingNotFoundError, SettingsService } from '@platform/settings/settings.service';

import { baselineEarning, type CohortDecision, cohortOf, ROLLOUT_ALL } from './rollout';

/**
 * D-510 phased rollout — who is in the cohort. The key is the company public id (the order's company for order
 * earning, otherwise the user's earliest active membership of a company that is not closed), else the user public id.
 * Out-of-cohort accounts keep the pre-P1 baseline earning only (`baselineEarning`) and see no loyalty surfaces. Before
 * the setting exists (an environment not seeded yet) everyone is in, as before P4.
 */
@Injectable()
export class LoyaltyRolloutService {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async setting(db?: Tx, at = new Date()): Promise<LoyaltyRolloutSetting> {
    try {
      return (await this.settings.at('loyalty.rollout', { at, ...(db && { tx: db }) })).value;
    } catch (error) {
      if (error instanceof SettingNotFoundError) return ROLLOUT_ALL;
      throw error;
    }
  }

  /** The company the cohort key is: `companyId` when given, else the user's earliest active membership. */
  async keyOf(
    db: Tx,
    userId: bigint,
    companyId?: bigint | null,
  ): Promise<{ companyPublicId: string | null; userPublicId: string }> {
    const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true } });
    if (companyId) {
      const c = await db.company.findUnique({ where: { id: companyId }, select: { publicId: true } });
      if (c) return { companyPublicId: c.publicId, userPublicId: user.publicId };
    }
    const m = await db.companyMember.findFirst({
      where: { userId, status: 'active', company: { status: { not: 'closed' } } },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      select: { company: { select: { publicId: true } } },
    });
    return { companyPublicId: m?.company.publicId ?? null, userPublicId: user.publicId };
  }

  async decision(db: Tx, userId: bigint, companyId?: bigint | null): Promise<CohortDecision> {
    const setting = await this.setting(db);
    return cohortOf(setting, await this.keyOf(db, userId, companyId));
  }

  async inCohort(db: Tx, userId: bigint, companyId?: bigint | null): Promise<boolean> {
    const setting = await this.setting(db);
    if (setting.stage === 'all') return true;
    return cohortOf(setting, await this.keyOf(db, userId, companyId)).inCohort;
  }

  /**
   * Whether a reward may be written for the account (D-510): in the cohort, or a baseline type. A skipped one is
   * audited `loyalty.reward_skipped_rollout` (no customer notification).
   */
  async allowsReward(
    db: Tx,
    user: { id: bigint; publicId: string },
    entryType: string,
    provider?: string | null,
  ): Promise<boolean> {
    if (baselineEarning(entryType, provider)) return true;
    if (await this.inCohort(db, user.id)) return true;
    await this.audit.record(db, {
      category: 'finance',
      action: 'loyalty.reward_skipped_rollout',
      outcome: 'denied',
      actor: systemActor('loyalty.rollout'),
      resourceType: 'user',
      resourcePublicId: user.publicId,
      data: { entryType, ...(provider ? { provider } : {}), reason: 'out_of_cohort' },
    });
    return false;
  }
}
