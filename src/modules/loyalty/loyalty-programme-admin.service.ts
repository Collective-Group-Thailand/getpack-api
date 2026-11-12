import { systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { MoneyDecimal } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { Injectable } from '@nestjs/common';
import { ApprovalsService } from '@platform/approvals/approvals.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { type LoyaltyRolloutSetting } from '@platform/settings/setting-keys';
import { SettingsService } from '@platform/settings/settings.service';
import { SettingsAdminService } from '@platform/settings/settings-admin.service';

import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { pointsLiabilityAt } from './points-liability';
import { addMonthsTo, bangkokMonth, isMonth, overrideProblem, withOverride } from './programme-budget';
import { ProgrammeBudgetService } from './programme-budget.service';
import { cohortOf, type CohortReason, grows, type RolloutTarget, targetProblem } from './rollout';

export const BUDGET_OVERRIDE_POLICY = 'programme_budget_override';
export const ROLLOUT_ADVANCE_POLICY = 'loyalty_rollout_advance';
const BUDGET_KEY = 'loyalty.programme_budget';
const ROLLOUT_KEY = 'loyalty.rollout';
const MIN_CUSTOMERS = 10;
const D = (v: { toString(): string } | string | number | null | undefined) =>
  new MoneyDecimal((v ?? 0).toString());

const invalid = (path: string, code: string, message: string) =>
  new DomainException('validation.failed', { errors: [{ path, code, message }] });

export type GateMetric = 'redemption_rate' | 'points_liability' | 'margin_after_promotions' | 'budget_use';
export interface GateView {
  metric: GateMetric;
  value: string | null;
  target: string;
  direction: 'min' | 'max';
  status: 'pass' | 'attention' | 'unknown';
  window: '3m' | 'now' | 'month';
}

/** A gate's status: `unknown` without a value, `pass` on the right side of the target, `attention` otherwise. */
export function gateStatus(
  value: string | null,
  target: string,
  direction: 'min' | 'max',
): GateView['status'] {
  if (value === null) return 'unknown';
  return (direction === 'min' ? D(value).gte(target) : D(value).lte(target)) ? 'pass' : 'attention';
}

/**
 * The programme controls of the admin back office (D-507, D-510): the budget override request, the rollout screen
 * (current target, cohort size, advisory gates, pending advance, history), the advance (an approval) and the rollback
 * (at once), and the CS cohort lookup. Every change is a version of its setting through `SettingsAdminService`
 * (audited `setting.changed` / `setting.change_proposed`, cache invalidation on every process).
 */
@Injectable()
export class LoyaltyProgrammeAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly settingsAdmin: SettingsAdminService,
    private readonly approvals: ApprovalsService,
    private readonly budget: ProgrammeBudgetService,
    private readonly rollout: LoyaltyRolloutService,
    private readonly events: DomainEvents,
  ) {}

  // --- budget (D-507) --------------------------------------------------------------------------------------------

  /** `admin.programmeBudget.get`: a month within 24 months back, never after next month. */
  async budgetView(month: string | undefined, now = new Date()) {
    const current = bangkokMonth(now);
    const m = month ?? current;
    if (!isMonth(m) || m > addMonthsTo(current, 1) || m < addMonthsTo(current, -24))
      throw invalid('month', 'month_out_of_range', 'a month within the last 24 months, at most next month');
    const view = await this.budget.state(m, this.prisma, now);
    if (!view) throw new DomainException('http.not_found');
    const [alerts, pending] = await Promise.all([this.budget.alerts(m), this.pendingVersion(BUDGET_KEY)]);
    return { view, alerts, pending, asOf: now };
  }

  /** `admin.programmeBudget.requestOverride`: a proposed version with `monthOverrides[month] = amount`. */
  async requestOverride(
    actor: UserActor,
    input: { month: string; amount: string; reason: string },
    now = new Date(),
  ): Promise<{ approvalId: string; status: string }> {
    const setting = (await this.settings.at(BUDGET_KEY, { at: now })).value;
    const problem = overrideProblem(setting, input, now);
    if (problem === 'month_out_of_range')
      throw invalid('month', problem, 'the current or the next Bangkok month');
    if (problem === 'must_raise')
      throw invalid('amount', problem, "the amount must be above the month's effective budget");
    const row = await this.settingsAdmin.changeFromEditor(actor, BUDGET_KEY, {
      value: withOverride(setting, input.month, input.amount),
      effectiveFrom: now,
      reason: input.reason,
    });
    return this.approvalOf(row.versions);
  }

  // --- rollout (D-510) -------------------------------------------------------------------------------------------

  /** `admin.loyaltyRollout.get`. */
  async rolloutView(now = new Date()) {
    const resolved = await this.settings.at(ROLLOUT_KEY, { at: now });
    const [cohort, gates, pending, history] = await Promise.all([
      this.cohortSize(resolved.value),
      this.gates(resolved.value, now),
      this.pendingVersion(ROLLOUT_KEY),
      this.history(),
    ]);
    return { resolved, cohort, gates, pending, history };
  }

  /** `admin.loyaltyRollout.advance`: must grow the cohort; a proposed version under `loyalty_rollout_advance`. */
  async advance(actor: UserActor, input: RolloutTarget & { reason: string }, now = new Date()) {
    const current = (await this.settings.at(ROLLOUT_KEY, { at: now })).value;
    await this.checkTarget(input);
    if (!grows(current, input)) throw invalid('stage', 'not_an_advance', 'an advance must grow the cohort');
    const row = await this.settingsAdmin.changeFromEditor(
      actor,
      ROLLOUT_KEY,
      { value: { ...current, ...pick(input) }, effectiveFrom: now, reason: input.reason },
      { approvalPolicyKey: ROLLOUT_ADVANCE_POLICY },
    );
    const approval = await this.approvalOf(row.versions);
    await this.prisma.withTx((tx) =>
      this.events.record(tx, {
        type: 'loyalty.rollout_advance_requested',
        aggregateType: 'setting',
        aggregateId: ROLLOUT_KEY,
        payload: { ...approval, stage: input.stage, percent: input.percent, reason: input.reason },
      }),
    );
    return approval;
  }

  /** `admin.loyaltyRollout.rollback`: must not grow; an open advance is withdrawn first; applied at once. */
  async rollback(actor: UserActor, input: RolloutTarget & { reason: string }, now = new Date()) {
    const current = (await this.settings.at(ROLLOUT_KEY, { at: now })).value;
    await this.checkTarget(input);
    if (grows(current, input))
      throw invalid('stage', 'not_a_rollback', 'a rollback must not grow the cohort');
    const pending = await this.pendingVersion(ROLLOUT_KEY);
    if (pending?.approvalRequest)
      await this.prisma.withTx((tx) =>
        this.approvals.withdrawInTx(tx, actor, pending.approvalRequest!.publicId, 'rolled back', {
          onBehalf: true,
        }),
      );
    await this.settingsAdmin.changeFromEditor(actor, ROLLOUT_KEY, {
      value: { ...current, ...pick(input) },
      effectiveFrom: now,
      reason: input.reason,
    });
    await this.prisma.withTx((tx) =>
      this.events.record(tx, {
        type: 'loyalty.rollout_changed',
        aggregateType: 'setting',
        aggregateId: ROLLOUT_KEY,
        payload: { kind: 'rollback', stage: input.stage, percent: input.percent, reason: input.reason },
      }),
    );
  }

  /** An approved advance applied: `loyalty.rollout_changed` + the notification to Marketing and Finance. */
  @OnDomainEvent('setting.changed', { consumer: 'loyalty.rollout_changed' })
  async onSettingChanged(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    if (event.payload['key'] !== ROLLOUT_KEY) return;
    const setting = await tx.setting.findFirst({ where: { key: ROLLOUT_KEY, scopeType: 'platform' } });
    if (!setting) return;
    const version = await tx.settingVersion.findFirst({
      where: { settingId: setting.id, versionNo: Number(event.payload['versionNo']) },
    });
    // Rollbacks record their own event (no approval); only an approved advance is announced here.
    if (!version?.approvalRequestId) return;
    const value = version.value as unknown as LoyaltyRolloutSetting;
    await this.events.record(
      tx,
      {
        type: 'loyalty.rollout_changed',
        aggregateType: 'setting',
        aggregateId: ROLLOUT_KEY,
        payload: { kind: 'advance', stage: value.stage, percent: value.percent, reason: version.reason },
      },
      systemActor('loyalty.rollout'),
    );
  }

  /** `admin.loyaltyRollout.cohort` (CS: "why don't I see deals"). */
  async cohortOfOne(q: { companyId?: string; userId?: string }) {
    if (!q.companyId === !q.userId)
      throw invalid('companyId', 'exactly_one', 'give exactly one of companyId or userId');
    const setting = await this.rollout.setting();
    if (q.companyId) {
      const c = await this.prisma.company.findUnique({ where: { publicId: q.companyId } });
      if (!c) throw new DomainException('http.not_found');
      return cohortOf(setting, { companyPublicId: c.publicId, userPublicId: '' });
    }
    const u = await this.prisma.user.findUnique({ where: { publicId: q.userId } });
    if (!u) throw new DomainException('http.not_found');
    return this.rollout.decision(this.prisma, u.id);
  }

  // --- helpers ---------------------------------------------------------------------------------------------------

  private async checkTarget(t: RolloutTarget & { reason: string }) {
    const problem = targetProblem(t);
    if (problem)
      throw invalid(problem === 'stage' ? 'stage' : 'percent', problem, 'stage / percent / allowlists');
    if (t.reason.trim().length < 10) throw invalid('reason', 'too_short', 'at least 10 characters');
    const [companies, users] = await Promise.all([
      this.prisma.company.count({ where: { publicId: { in: t.allowlistCompanyIds } } }),
      this.prisma.user.count({ where: { publicId: { in: t.allowlistUserIds } } }),
    ]);
    if (companies !== new Set(t.allowlistCompanyIds).size || users !== new Set(t.allowlistUserIds).size)
      throw invalid('allowlistCompanyIds', 'unknown_id', 'every allowlisted id must exist');
  }

  private pendingVersion(key: string) {
    return this.prisma.settingVersion.findFirst({
      where: { setting: { key, scopeType: 'platform' }, status: 'proposed' },
      orderBy: { versionNo: 'desc' },
      include: { approvalRequest: { select: { publicId: true, requesterUserId: true, createdAt: true } } },
    });
  }

  /** Display names of the people behind versions (actor relations are not in the client). */
  async people(ids: (bigint | null)[]): Promise<Map<bigint, { id: string; displayName: string }>> {
    const wanted = [...new Set(ids.filter((i): i is bigint => i !== null))];
    const rows = wanted.length
      ? await this.prisma.user.findMany({
          where: { id: { in: wanted } },
          select: { id: true, publicId: true, displayName: true },
        })
      : [];
    return new Map(rows.map((u) => [u.id, { id: u.publicId, displayName: u.displayName }]));
  }

  private async approvalOf(versions: { status: string; approvalRequestId: bigint | null }[]) {
    const proposed = versions.find((v) => v.status === 'proposed' && v.approvalRequestId !== null);
    if (!proposed) throw new DomainException('http.conflict');
    const request = await this.prisma.approvalRequest.findUniqueOrThrow({
      where: { id: proposed.approvalRequestId! },
      select: { publicId: true, status: true },
    });
    return { approvalId: request.publicId, status: request.status };
  }

  private history() {
    return this.prisma.settingVersion.findMany({
      where: { setting: { key: ROLLOUT_KEY, scopeType: 'platform' }, status: 'approved' },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNo: 'desc' }],
      take: 10,
    });
  }

  /** Companies (not closed) and accounts without a company in the cohort — the bucket is computed per key. */
  async cohortSize(setting: LoyaltyRolloutSetting) {
    const [companies, loners] = await Promise.all([
      this.prisma.company.findMany({ where: { status: { not: 'closed' } }, select: { publicId: true } }),
      this.prisma.$queryRaw<{ public_id: string }[]>`
        SELECT u.public_id::text AS public_id FROM users u
         WHERE u.kind = 'customer' AND u.status = 'active'
           AND NOT EXISTS (SELECT 1 FROM company_members m JOIN companies c ON c.id = m.company_id
                            WHERE m.user_id = u.id AND m.status = 'active' AND c.status <> 'closed')`,
    ]);
    return {
      companies: companies.filter(
        (c) => cohortOf(setting, { companyPublicId: c.publicId, userPublicId: '' }).inCohort,
      ).length,
      companiesTotal: companies.length,
      usersWithoutCompany: loners.filter(
        (u) => cohortOf(setting, { companyPublicId: null, userPublicId: u.public_id }).inCohort,
      ).length,
      usersWithoutCompanyTotal: loners.length,
    };
  }

  /** The four advisory gates (never enforced). */
  async gates(setting: LoyaltyRolloutSetting, now: Date): Promise<GateView[]> {
    const since = new Date(now.getTime() - 92 * 86_400_000);
    const [rows, liability, margin, budget] = await Promise.all([
      this.prisma.$queryRaw<
        { user_id: string; company_id: string | null; earned: bigint; redeemed: bigint }[]
      >`
        SELECT u.public_id::text AS user_id,
               (SELECT c.public_id::text FROM company_members m JOIN companies c ON c.id = m.company_id
                 WHERE m.user_id = u.id AND m.status = 'active' AND c.status <> 'closed'
                 ORDER BY m.joined_at ASC NULLS LAST, m.id ASC LIMIT 1) AS company_id,
               coalesce(sum(p.points) FILTER (WHERE p.entry_type::text LIKE 'earn%'), 0)::bigint AS earned,
               coalesce(-sum(p.points) FILTER (WHERE p.entry_type = 'redeem'), 0)::bigint AS redeemed
          FROM points_ledger p JOIN users u ON u.id = p.user_id
         WHERE p.created_at >= ${since}
         GROUP BY u.id, u.public_id`,
      pointsLiabilityAt(this.prisma, this.settings, now),
      this.prisma.$queryRaw<{ margin: string | null; sales: string | null; orders: bigint }[]>`
        SELECT sum(o.margin_amount)::text AS margin, sum(o.net_amount - o.discount_amount)::text AS sales,
               count(*)::bigint AS orders
          FROM orders o
         WHERE o.created_at >= ${since} AND o.cancelled_at IS NULL AND o.margin_amount IS NOT NULL`,
      this.budget.state(bangkokMonth(now), this.prisma, now).catch(() => null),
    ]);
    const inCohort = rows.filter(
      (r) => cohortOf(setting, { companyPublicId: r.company_id, userPublicId: r.user_id }).inCohort,
    );
    const earned = inCohort.reduce((a, r) => a + Number(r.earned), 0);
    const redeemed = inCohort.reduce((a, r) => a + Number(r.redeemed), 0);
    const redemption =
      inCohort.length >= MIN_CUSTOMERS && earned > 0
        ? D(redeemed).div(earned).mul(100).toDecimalPlaces(2).toFixed(2)
        : null;
    const m = margin[0];
    const marginPct =
      m && Number(m.orders) >= MIN_CUSTOMERS && D(m.sales).gt(0)
        ? D(m.margin).div(D(m.sales)).mul(100).toDecimalPlaces(2).toFixed(2)
        : null;
    const g = setting.gates;
    const gate = (
      metric: GateMetric,
      value: string | null,
      target: string,
      direction: 'min' | 'max',
      window: GateView['window'],
    ): GateView => ({
      metric,
      value,
      target,
      direction,
      window,
      status: gateStatus(value, target, direction),
    });
    return [
      gate('redemption_rate', redemption, g.minRedemptionPct, 'min', '3m'),
      gate('points_liability', liability.estimatedLiability, g.maxLiabilityBaht, 'max', 'now'),
      gate('margin_after_promotions', marginPct, g.minMarginAfterPromotionsPct, 'min', '3m'),
      gate('budget_use', budget ? budget.usedPct : null, g.maxBudgetUsePct, 'max', 'month'),
    ];
  }

  /** The person who gave the last approval of each request (history `approvedBy`). */
  async approversOf(requestIds: (bigint | null)[]): Promise<Map<bigint, bigint>> {
    const ids = [...new Set(requestIds.filter((i): i is bigint => i !== null))];
    if (ids.length === 0) return new Map();
    const actions = await this.prisma.approvalAction.findMany({
      where: { requestId: { in: ids }, action: 'approve' },
      orderBy: { createdAt: 'asc' },
      select: { requestId: true, actorUserId: true },
    });
    return new Map(actions.map((a) => [a.requestId, a.actorUserId]));
  }
}

/** The four target fields of a rollout body. */
function pick(t: RolloutTarget): RolloutTarget {
  return {
    stage: t.stage,
    percent: t.percent,
    allowlistCompanyIds: [...new Set(t.allowlistCompanyIds)],
    allowlistUserIds: [...new Set(t.allowlistUserIds)],
  };
}

export type { CohortReason };
