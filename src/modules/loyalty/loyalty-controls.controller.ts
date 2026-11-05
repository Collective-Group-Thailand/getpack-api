import { CurrentActor, OptionalActor, Public } from '@common/auth/auth.decorators';
import { Can } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { Idempotent } from '@common/idempotency/idempotent.decorator';
import { ApiAsync, ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { toBangkokIso } from '@common/time/bangkok';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Body, Controller, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { type LoyaltyRolloutSetting } from '@platform/settings/setting-keys';
import { type Response } from 'express';

import {
  BUDGET_EXAMPLE,
  COHORT_EXAMPLE,
  CohortDto,
  CohortQuery,
  LoyaltyRolloutDto,
  LoyaltySurfacesDto,
  PendingApprovalDto,
  ProgrammeBudgetDto,
  ProgrammeBudgetQuery,
  RequestBudgetOverrideDto,
  ROLLOUT_EXAMPLE,
  RolloutChangeDto,
  SURFACES_EXAMPLE,
} from './loyalty-controls.dto';
import { LoyaltyProgrammeAdminService } from './loyalty-programme-admin.service';
import { LoyaltySurfacesService } from './loyalty-surfaces.service';

function staff(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'staff') throw new DomainException('auth.forbidden');
  return actor;
}

@ApiSurface('store', 'loyalty')
@Controller('loyalty')
export class StoreLoyaltySurfacesController {
  constructor(private readonly surfaces: LoyaltySurfacesService) {}

  @Get('surfaces')
  @Public()
  @ApiEndpoint({
    id: 'store.loyalty.surfaces',
    summary: 'Which loyalty surfaces are open for me',
    description:
      'Seven booleans (D-509): with a customer token the setting `loyalty.surfaces` ∧ the rollout cohort (D-510); ' +
      'without one the anonymous view (the setting, only while the rollout is open to everyone). A surface that is ' +
      'off answers `loyalty.feature_disabled` on its endpoints. `dealsLiff` / `pointsLiff` are web gates. There is ' +
      'no cohort or stage field. Cached 60 s.',
    implements: ['D-509', 'D-510'],
  })
  @ApiSuccess(200, { description: 'Surfaces', type: LoyaltySurfacesDto, example: SURFACES_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async get(
    @OptionalActor() actor: Actor | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoyaltySurfacesDto> {
    const userId = actor?.type === 'user' && actor.audience === 'customer' ? actor.userId : null;
    res.setHeader('Cache-Control', userId === null ? 'public, max-age=60' : 'private, max-age=60');
    res.setHeader('Vary', 'Authorization');
    return this.surfaces.effective(userId);
  }
}

@ApiSurface('admin', 'programmeBudget')
@Controller('loyalty/programme-budget')
export class AdminProgrammeBudgetController {
  constructor(private readonly admin: LoyaltyProgrammeAdminService) {}

  @Get()
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.programmeBudget.get',
    summary: 'Get the programme budget of a month',
    description:
      'The month’s budget (`monthOverrides[month]` or `monthlyBaht`), what it spent — points credited × the expected ' +
      'redemption rate, getpack-funded coupon and deal discounts, tier perks, less the factory co-funding share — the ' +
      'used %, the state (`ok`, `warning` from the first alert, `exhausted` at 100 %), the alerts fired and an open ' +
      'override request (D-507). Default the current Bangkok month.',
    implements: ['D-507'],
  })
  @ApiSuccess(200, { description: 'Budget', type: ProgrammeBudgetDto, example: BUDGET_EXAMPLE })
  @ApiStandardErrors('validation.failed', 'http.not_found')
  async get(@Query() q: ProgrammeBudgetQuery): Promise<ProgrammeBudgetDto> {
    const { view, alerts, pending, asOf } = await this.admin.budgetView(q.month);
    const people = await this.admin.people([pending?.approvalRequest?.requesterUserId ?? null]);
    const pendingMonths = pending
      ? Object.entries((pending.value as { monthOverrides?: Record<string, string> }).monthOverrides ?? {})
      : [];
    const changed = pendingMonths.find(([m, v]) => view.setting.monthOverrides[m] !== v);
    return {
      month: view.month,
      budget: { ...view.budget, settingVersionId: String(view.settingVersionId) },
      spent: view.spent,
      usedPct: view.usedPct,
      state: view.state,
      alertPcts: view.setting.alertPcts,
      alerts: alerts.map((a) => ({
        thresholdPct: a.thresholdPct,
        firedAt: toBangkokIso(a.firedAt),
        budget: a.budgetAmount.toFixed(2),
        spent: a.spentAmount.toFixed(2),
      })),
      pendingOverride:
        pending?.approvalRequest && changed
          ? {
              approvalId: pending.approvalRequest.publicId,
              amount: changed[1],
              requestedBy: people.get(pending.approvalRequest.requesterUserId) ?? null,
              requestedAt: toBangkokIso(pending.approvalRequest.createdAt),
            }
          : null,
      asOf: toBangkokIso(asOf),
      currency: 'THB',
    };
  }

  @Post('overrides')
  @HttpCode(202)
  @ApiAsync({ poll: 'admin.programmeBudget.get' })
  @Idempotent()
  @Can('loyalty.programme.manage')
  @ApiEndpoint({
    id: 'admin.programmeBudget.requestOverride',
    summary: 'Request a higher budget for a month',
    description:
      'Writes a proposed version of `loyalty.programme_budget` with `monthOverrides[month] = amount` and opens ' +
      '`programme_budget_override` (Finance Manager, then C-Level; the requester cannot approve). On approval it ' +
      'applies and the alerts re-arm (D-507). The current or the next month; the amount must raise the budget.',
    implements: ['D-507'],
  })
  @ApiBody({
    type: RequestBudgetOverrideDto,
    examples: {
      default: {
        value: {
          month: '2026-11',
          amount: '300000.00',
          reason: 'แคมเปญปลายปีได้ผลดี ขอเพิ่มงบเดือนพฤศจิกายน',
        },
      },
    },
  })
  @ApiSuccess(202, {
    description: 'Approval opened',
    type: PendingApprovalDto,
    example: { approvalId: '0192f3a0-7c1e-7d2a-9b1f-0000000a9101', status: 'pending' },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'validation.failed',
    'settings.pending_exists',
  )
  requestOverride(
    @CurrentActor() actor: Actor,
    @Body() body: RequestBudgetOverrideDto,
  ): Promise<PendingApprovalDto> {
    return this.admin.requestOverride(staff(actor), body);
  }
}

@ApiSurface('admin', 'loyaltyRollout')
@Controller('loyalty/rollout')
export class AdminLoyaltyRolloutController {
  constructor(private readonly admin: LoyaltyProgrammeAdminService) {}

  private async view(): Promise<LoyaltyRolloutDto> {
    const { resolved, cohort, gates, pending, history } = await this.admin.rolloutView();
    const approvers = await this.admin.approversOf(history.map((h) => h.approvalRequestId));
    const people = await this.admin.people([
      pending?.approvalRequest?.requesterUserId ?? null,
      ...history.map((h) => h.createdById),
      ...approvers.values(),
    ]);
    const v = resolved.value;
    const target = (x: LoyaltyRolloutSetting) => ({
      stage: x.stage,
      percent: x.percent,
      allowlistCompanyIds: x.allowlistCompanyIds,
      allowlistUserIds: x.allowlistUserIds,
    });
    return {
      current: {
        ...target(v),
        settingVersionId: String(resolved.versionId),
        effectiveFrom: toBangkokIso(resolved.effectiveFrom),
      },
      cohort,
      gates,
      pendingAdvance: pending?.approvalRequest
        ? {
            approvalId: pending.approvalRequest.publicId,
            target: target(pending.value as unknown as LoyaltyRolloutSetting),
            reason: pending.reason,
            requestedBy: people.get(pending.approvalRequest.requesterUserId) ?? null,
            requestedAt: toBangkokIso(pending.approvalRequest.createdAt),
          }
        : null,
      history: history.map((h) => {
        const value = h.value as unknown as LoyaltyRolloutSetting;
        const approver = h.approvalRequestId !== null ? approvers.get(h.approvalRequestId) : undefined;
        return {
          settingVersionId: String(h.id),
          stage: value.stage,
          percent: value.percent,
          kind: h.createdById === null ? 'seed' : h.approvalRequestId !== null ? 'advance' : 'rollback',
          reason: h.reason,
          by: h.createdById !== null ? (people.get(h.createdById) ?? null) : null,
          approvedBy: approver !== undefined ? (people.get(approver) ?? null) : null,
          effectiveFrom: toBangkokIso(h.effectiveFrom),
        };
      }),
    };
  }

  @Get()
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.loyaltyRollout.get',
    summary: 'Get the loyalty rollout',
    description:
      'The stage and cohort in force (D-510), the cohort size (companies and accounts without a company), four ' +
      'advisory gates (redemption rate and margin after promotions over 3 months, the points liability now, this ' +
      'month’s budget use; `unknown` below 10 customers), the pending advance and the last 10 versions.',
    implements: ['D-510'],
  })
  @ApiSuccess(200, { description: 'Rollout', type: LoyaltyRolloutDto, example: ROLLOUT_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  get(): Promise<LoyaltyRolloutDto> {
    return this.view();
  }

  @Post('actions/advance')
  @HttpCode(202)
  @ApiAsync({ poll: 'admin.loyaltyRollout.get' })
  @Idempotent()
  @Can('loyalty.programme.manage')
  @ApiEndpoint({
    id: 'admin.loyaltyRollout.advance',
    summary: 'Request a rollout advance',
    description:
      'The full target plus a reason; it must grow the cohort (a later stage, a higher percent or added allowlist ' +
      'ids — a mixed change counts as an advance). Writes a proposed version of `loyalty.rollout` under ' +
      '`loyalty_rollout_advance` (Finance Manager; the requester cannot approve); on approval ' +
      '`loyalty.rollout_changed` notifies Marketing and Finance (D-510).',
    implements: ['D-510'],
  })
  @ApiBody({
    type: RolloutChangeDto,
    examples: {
      default: {
        value: {
          stage: 'percent',
          percent: 25,
          allowlistCompanyIds: ['0192f3a0-7c1e-7d2a-9b1f-0000000c0001'],
          allowlistUserIds: [],
          reason: 'อัตราการแลกและกำไรผ่านเกณฑ์ที่ 10 % มาสองสัปดาห์',
        },
      },
    },
  })
  @ApiSuccess(202, {
    description: 'Approval opened',
    type: PendingApprovalDto,
    example: { approvalId: '0192f3a0-7c1e-7d2a-9b1f-0000000a9201', status: 'pending' },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'validation.failed',
    'settings.pending_exists',
  )
  advance(@CurrentActor() actor: Actor, @Body() body: RolloutChangeDto): Promise<PendingApprovalDto> {
    return this.admin.advance(staff(actor), body);
  }

  @Post('actions/rollback')
  @HttpCode(200)
  @Idempotent()
  @Can('loyalty.programme.manage')
  @ApiEndpoint({
    id: 'admin.loyaltyRollout.rollback',
    summary: 'Roll the rollout back',
    description:
      'The full target plus a reason; it must not grow the cohort. An open advance is withdrawn first; the version ' +
      'applies at once with no approval (audited `setting.changed`, `loyalty.rollout_changed`). Points already earned ' +
      'stay usable (D-510).',
    implements: ['D-510'],
  })
  @ApiBody({
    type: RolloutChangeDto,
    examples: {
      default: {
        value: {
          stage: 'uat',
          percent: 0,
          allowlistCompanyIds: ['0192f3a0-7c1e-7d2a-9b1f-0000000c0001'],
          allowlistUserIds: [],
          reason: 'อัตรากำไรหลังโปรโมชันต่ำกว่าเกณฑ์ ถอยกลับไปทดสอบต่อ',
        },
      },
    },
  })
  @ApiSuccess(200, { description: 'Rollout', type: LoyaltyRolloutDto, example: ROLLOUT_EXAMPLE })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'validation.failed')
  async rollback(@CurrentActor() actor: Actor, @Body() body: RolloutChangeDto): Promise<LoyaltyRolloutDto> {
    await this.admin.rollback(staff(actor), body);
    return this.view();
  }

  @Get('cohort')
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.loyaltyRollout.cohort',
    summary: 'Look up the rollout cohort of a company or account',
    description:
      'Exactly one of `companyId` or `userId`: the cohort key (the company, else the account), its stable bucket ' +
      '(0–99), whether it is in and why (D-510). For CS: "why don’t I see deals".',
    implements: ['D-510'],
  })
  @ApiSuccess(200, { description: 'Cohort', type: CohortDto, example: COHORT_EXAMPLE })
  @ApiStandardErrors('validation.failed', 'http.not_found')
  async cohort(@Query() q: CohortQuery): Promise<CohortDto> {
    const d = await this.admin.cohortOfOne(q);
    return { key: d.key, keyId: d.keyId, bucket: d.bucket, inCohort: d.inCohort, reason: d.reason };
  }
}
