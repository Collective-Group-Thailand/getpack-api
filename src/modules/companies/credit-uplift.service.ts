import { systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type CompanyCreditLimitVersion, type CreditUpliftMode, type Prisma } from '@generated/prisma/client';
import { addMonths } from '@modules/loyalty/loyalty.service';
import { tierFor } from '@modules/loyalty/points-math';
import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '@platform/audit/audit.service';
import { SettingsService } from '@platform/settings/settings.service';

import { CompaniesService } from './companies.service';
import { upliftDecision, upliftPlan, type UpliftSetting } from './credit-uplift';

const D = (v: { toString(): string } | string | number) => new MoneyDecimal(v.toString());
const ACTOR = systemActor('b2b.credit_tier_uplift');

export const UPLIFT_VERSION_INCLUDE = {
  creditLimit: {
    select: {
      upliftMode: true,
      company: { select: { publicId: true, legalName: true } },
    },
  },
  baseVersion: { select: { limitAmount: true } },
} as const satisfies Prisma.CompanyCreditLimitVersionInclude;
export type UpliftVersionRow = Prisma.CompanyCreditLimitVersionGetPayload<{
  include: typeof UPLIFT_VERSION_INCLUDE;
}>;

export interface UpliftView {
  mode: CreditUpliftMode;
  modeReason: string | null;
  baseLimit: string | null;
  companyTier: string | null;
  companySpend12m: string | null;
  target: string | null;
  capped: boolean;
  aboveCapTarget: string | null;
}

/**
 * The credit-limit tier uplift (D-485, D-501): nightly job `b2b.credit_tier_uplift` (only when the setting is enabled),
 * Finance's mode switch (auto / frozen / off) and the review list. An uplift version is approved by the rule itself
 * (D-485 amends D-449 / D-451 for this case only), audited, and announced to Finance (`credit_limit.tier_uplift`).
 */
@Injectable()
export class CreditUpliftService {
  private readonly logger = new Logger(CreditUpliftService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly companies: CompaniesService,
    private readonly audit: AuditService,
  ) {}

  /** The approved permanent `request` version in force (the base), or null. */
  async baseVersion(
    db: Tx,
    creditLimitId: bigint,
    at = new Date(),
  ): Promise<CompanyCreditLimitVersion | null> {
    return db.companyCreditLimitVersion.findFirst({
      where: {
        creditLimitId,
        origin: 'request',
        status: 'approved',
        validUntil: null,
        effectiveFrom: { lte: at },
      },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
    });
  }

  /** The permanent version in force (request or uplift; a temporary limit is left alone, D-462). */
  async permanentInForce(db: Tx, creditLimitId: bigint, at = new Date()) {
    return db.companyCreditLimitVersion.findFirst({
      where: { creditLimitId, status: 'approved', validUntil: null, effectiveFrom: { lte: at } },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
    });
  }

  /** The company's own completed spend over 12 months (orders placed for it; before VAT, no shipping, after discounts). */
  async companySpend(db: Tx, companyId: bigint, now: Date): Promise<string> {
    const since = addMonths(now, -12);
    const rows = await db.$queryRaw<{ spend: string | null }[]>`
      SELECT sum(l.net_amount - l.discount_amount)::text AS spend
        FROM orders o JOIN order_lines l ON l.order_id = o.id
       WHERE o.company_id = ${companyId} AND o.status = 'completed'
         AND o.completed_at > ${since} AND o.completed_at <= ${now} AND l.line_type <> 'shipping'`;
    return formatMoney(D(rows[0]?.spend ?? '0'));
  }

  /** Nightly (03:10 Bangkok). Returns the number of versions written. */
  async run(now = new Date()): Promise<number> {
    const setting = (await this.settings.at('b2b.credit_tier_uplift', { at: now })).value as UpliftSetting;
    if (!setting.enabled) return 0;
    const limits = await this.prisma.companyCreditLimit.findMany({
      where: { upliftMode: 'auto', company: { status: 'active' } },
      select: { id: true },
    });
    let written = 0;
    for (const { id } of limits) {
      try {
        if (await this.prisma.withTx((tx) => this.applyOne(tx, id, setting, now))) written += 1;
      } catch (error) {
        this.logger.error(`credit uplift for limit ${id} failed: ${(error as Error).message}`);
      }
    }
    return written;
  }

  /** One company: writes an uplift version when the target changed (D-501 steps 1–6). */
  async applyOne(tx: Tx, creditLimitId: bigint, setting: UpliftSetting, now: Date): Promise<boolean> {
    const limit = await tx.companyCreditLimit.findUniqueOrThrow({
      where: { id: creditLimitId },
      include: { company: true },
    });
    const base = await this.baseVersion(tx, creditLimitId, now);
    if (!base) return false;
    const [spend, tiers, inForce] = await Promise.all([
      this.companySpend(tx, limit.companyId, now),
      this.settings.at('loyalty.tiers', { at: now, tx }),
      this.permanentInForce(tx, creditLimitId, now),
    ]);
    const tier = tierFor(spend, tiers.value).tier;
    const plan = upliftPlan(base.limitAmount.toString(), tier, setting);
    const amount = upliftDecision({
      mode: limit.upliftMode,
      enabled: setting.enabled,
      plan,
      inForce: inForce?.limitAmount.toString() ?? null,
    });
    if (amount === null) return false;
    const version = await this.writeVersion(tx, limit.id, base, {
      origin: 'tier_uplift',
      amount,
      factor: plan.factor,
      tier,
      spend,
      aboveCapTarget: plan.aboveCapTarget,
      now,
    });
    const payload = {
      versionId: version.publicId,
      companyName: limit.company.legalName,
      companyTier: tier,
      companySpend12m: spend,
      baseLimit: base.limitAmount.toFixed(2),
      previousLimit: inForce?.limitAmount.toFixed(2) ?? null,
      newLimit: amount,
      capped: plan.capped,
      aboveCapTarget: plan.aboveCapTarget,
      link: `/admin/companies/${limit.company.publicId}/credit`,
    };
    await this.companies.record(tx, limit.company, 'company.credit_limit_uplifted', payload, ACTOR);
    // Staff notification (Finance team): `credit_limit.tier_uplift`.
    await this.companies.record(tx, limit.company, 'credit_limit.tier_uplift', payload, ACTOR);
    await this.audit.record(tx, {
      category: 'finance',
      action: 'company.credit_limit_uplifted',
      actor: ACTOR,
      resourceType: 'company',
      resourcePublicId: limit.company.publicId,
      data: payload,
    });
    return true;
  }

  /** `admin.companyCredit.setUpliftMode` — auto / frozen / off (off writes the base back now). */
  async setMode(
    actor: UserActor,
    companyPublicId: string,
    mode: CreditUpliftMode,
    reason: string,
    now = new Date(),
  ) {
    if (reason.trim().length < 10)
      throw new DomainException('validation.failed', {
        errors: [{ path: 'reason', code: 'minLength', message: 'at least 10 characters' }],
      });
    return this.prisma.withTx(async (tx) => {
      const company = await this.companies.get(companyPublicId, tx);
      const limit = await tx.companyCreditLimit.findUnique({ where: { companyId: company.id } });
      const base = limit ? await this.baseVersion(tx, limit.id, now) : null;
      if (!limit || !base) throw new DomainException('companies.uplift_not_eligible');
      const before = limit.upliftMode;
      await tx.companyCreditLimit.update({
        where: { id: limit.id },
        data: {
          upliftMode: mode,
          upliftModeReason: reason,
          upliftModeSetById: actor.userId,
          upliftModeSetAt: now,
        },
      });
      if (mode === 'off') {
        const inForce = await this.permanentInForce(tx, limit.id, now);
        if (inForce && !D(inForce.limitAmount).eq(base.limitAmount.toString()))
          await this.writeVersion(tx, limit.id, base, {
            origin: 'tier_uplift_override',
            amount: base.limitAmount.toFixed(2),
            factor: '1.00',
            tier: null,
            spend: null,
            aboveCapTarget: null,
            now,
            createdById: actor.userId,
          });
      }
      await this.companies.record(
        tx,
        company,
        'company.credit_uplift_mode_changed',
        { from: before, to: mode, reason },
        actor,
      );
      await this.audit.record(tx, {
        category: 'finance',
        action: 'company.credit_uplift_mode_changed',
        actor,
        resourceType: 'company',
        resourcePublicId: company.publicId,
        data: { from: before, to: mode, reason },
      });
      return company.id;
    });
  }

  /** The uplift block of `admin.companyCredit.get` (from the base, the latest uplift version and the setting). */
  async view(companyId: bigint, now = new Date()): Promise<UpliftView> {
    const limit = await this.prisma.companyCreditLimit.findUnique({ where: { companyId } });
    if (!limit)
      return {
        mode: 'auto',
        modeReason: null,
        baseLimit: null,
        companyTier: null,
        companySpend12m: null,
        target: null,
        capped: false,
        aboveCapTarget: null,
      };
    const [base, setting, tiers, spend] = await Promise.all([
      this.baseVersion(this.prisma, limit.id, now),
      this.settings.at('b2b.credit_tier_uplift', { at: now }),
      this.settings.at('loyalty.tiers', { at: now }),
      this.companySpend(this.prisma, companyId, now),
    ]);
    const tier = tierFor(spend, tiers.value).tier;
    const plan = base ? upliftPlan(base.limitAmount.toString(), tier, setting.value) : null;
    return {
      mode: limit.upliftMode,
      modeReason: limit.upliftModeReason,
      baseLimit: base?.limitAmount.toFixed(2) ?? null,
      companyTier: tier,
      companySpend12m: spend,
      target: plan?.target ?? null,
      capped: plan?.capped ?? false,
      aboveCapTarget: plan?.aboveCapTarget ?? null,
    };
  }

  list(q: {
    from?: string;
    to?: string;
    companyId?: string;
    aboveCap?: boolean;
    page: number;
    perPage: number;
  }) {
    const where: Prisma.CompanyCreditLimitVersionWhereInput = {
      origin: { in: ['tier_uplift', 'tier_uplift_override'] },
      ...((q.from || q.to) && {
        effectiveFrom: { ...(q.from && { gte: new Date(q.from) }), ...(q.to && { lte: new Date(q.to) }) },
      }),
      ...(q.companyId && { creditLimit: { company: { publicId: q.companyId } } }),
      ...(q.aboveCap !== undefined && { aboveCapTarget: q.aboveCap ? { not: null } : null }),
    };
    return Promise.all([
      this.prisma.companyCreditLimitVersion.findMany({
        where,
        include: UPLIFT_VERSION_INCLUDE,
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.companyCreditLimitVersion.count({ where }),
    ]);
  }

  /** The limit in force just before a version (its `previousLimit`) and a pending full request, for the list. */
  async listContext(rows: UpliftVersionRow[]) {
    const out = new Map<
      bigint,
      { previous: string | null; pending: { id: string; limitAmount: string } | null }
    >();
    for (const r of rows) {
      const prev = await this.prisma.companyCreditLimitVersion.findFirst({
        where: {
          creditLimitId: r.creditLimitId,
          status: 'approved',
          validUntil: null,
          OR: [
            { effectiveFrom: { lt: r.effectiveFrom } },
            { effectiveFrom: r.effectiveFrom, versionNo: { lt: r.versionNo } },
          ],
        },
        orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
      });
      const pending = await this.prisma.companyCreditLimitVersion.findFirst({
        where: { creditLimitId: r.creditLimitId, status: 'proposed', origin: 'request' },
        include: { approvalRequest: { select: { publicId: true } } },
      });
      out.set(r.id, {
        previous: prev?.limitAmount.toFixed(2) ?? null,
        pending: pending
          ? {
              id: pending.approvalRequest?.publicId ?? pending.publicId,
              limitAmount: pending.limitAmount.toFixed(2),
            }
          : null,
      });
    }
    return out;
  }

  private async writeVersion(
    tx: Tx,
    creditLimitId: bigint,
    base: CompanyCreditLimitVersion,
    v: {
      origin: 'tier_uplift' | 'tier_uplift_override';
      amount: string;
      factor: string;
      tier: string | null;
      spend: string | null;
      aboveCapTarget: string | null;
      now: Date;
      createdById?: bigint;
    },
  ) {
    const last = await tx.companyCreditLimitVersion.findFirst({
      where: { creditLimitId },
      orderBy: { versionNo: 'desc' },
    });
    return tx.companyCreditLimitVersion.create({
      data: {
        creditLimitId,
        versionNo: (last?.versionNo ?? 0) + 1,
        effectiveFrom: v.now,
        status: 'approved',
        limitAmount: v.amount,
        termDays: base.termDays,
        eligibilityBasis: base.eligibilityBasis,
        customTerm: base.customTerm,
        reason: v.origin === 'tier_uplift' ? 'tier_uplift' : 'tier_uplift_off',
        origin: v.origin,
        baseVersionId: base.id,
        upliftFactor: v.factor,
        companyTier: (v.tier as CompanyCreditLimitVersion['companyTier']) ?? null,
        companySpend12m: v.spend,
        aboveCapTarget: v.aboveCapTarget,
        createdById: v.createdById ?? null,
        decidedAt: v.now,
      },
    });
  }
}
