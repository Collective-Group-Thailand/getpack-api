import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { BUDGET_STATES } from './programme-budget';
import { COHORT_REASONS, ROLLOUT_STAGES } from './rollout';

/** P4 programme controls (API-CHANGES-P4.md "Store — surfaces", "Programme budget", "Rollout"; D-507, D-509, D-510). */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const VERSION_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000d4001';
const APPROVAL_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000a9101';
const USER = { id: '0192f3a0-7c1e-7d2a-9b1f-000000000a01', displayName: 'มาลี ส.' };
export const GATE_METRICS = [
  'redemption_rate',
  'points_liability',
  'margin_after_promotions',
  'budget_use',
] as const;
export const GATE_STATUSES = ['pass', 'attention', 'unknown'] as const;
export const ROLLOUT_HISTORY_KINDS = ['advance', 'rollback', 'seed'] as const;
export const LOYALTY_SURFACES = ['deals', 'redeem', 'tierPerks', 'checklist', 'capacityDeals'] as const;

// --- store surfaces (D-509) ---------------------------------------------------------------------------------------

export class LoyaltySurfacesDto {
  @ApiProperty({ example: true, description: 'Deal pages and saved deals (`store.promotions.*`)' })
  deals!: boolean;

  @ApiProperty({ example: true, description: 'Web gate only: the LIFF deal pages' })
  dealsLiff!: boolean;

  @ApiProperty({
    example: true,
    description: 'The reward catalogue (`store.rewards.list` / `preview` / `redeem`)',
  })
  redeem!: boolean;

  @ApiProperty({ example: true, description: 'Tier perks shown on `store.loyalty.get`' })
  tierPerks!: boolean;

  @ApiProperty({ example: true, description: 'The earn checklist (`store.loyalty.tasks`)' })
  checklist!: boolean;

  @ApiProperty({ example: true, description: 'Web gate only: the LIFF points pages' })
  pointsLiff!: boolean;

  @ApiProperty({ example: true, description: 'Saved-quotation recovery messages' })
  quoteRecovery!: boolean;
}

export const SURFACES_EXAMPLE: LoyaltySurfacesDto = {
  deals: true,
  dealsLiff: true,
  redeem: true,
  tierPerks: true,
  checklist: true,
  pointsLiff: true,
  quoteRecovery: true,
};

// --- programme budget (D-507) -------------------------------------------------------------------------------------

export class ProgrammeBudgetQuery {
  @ApiPropertyOptional({
    example: '2026-11',
    pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
    description: 'Default the current Bangkok month; at most 24 months back, never after next month',
  })
  @IsOptional()
  @Matches(MONTH)
  month?: string;
}

export class BudgetAmountsDto {
  @ApiProperty({ example: '200000.00' })
  monthlyBaht!: string;

  @ApiProperty({ type: String, nullable: true, example: '250000.00', description: '`monthOverrides[month]`' })
  override!: string | null;

  @ApiProperty({ example: '250000.00', description: 'The override or `monthlyBaht`' })
  effective!: string;

  @ApiProperty({
    format: 'uuid',
    example: VERSION_ID,
    description: 'The `loyalty.programme_budget` version read',
  })
  settingVersionId!: string;
}

export class BudgetSpentDto {
  @ApiProperty({ example: '121400.00', description: 'Points credited this month × expected redemption rate' })
  points!: string;

  @ApiProperty({
    example: '78250.00',
    description: 'Coupon and deal discounts getpack funds (manual, capacity deal, quote recovery)',
  })
  discounts!: string;

  @ApiProperty({ example: '16900.00', description: '`tier.free_shipping` and tier-perk reward coupons' })
  tierPerks!: string;

  @ApiProperty({ example: '6550.00', description: 'Factory co-funding shares accrued this month (deducted)' })
  factoryShare!: string;

  @ApiProperty({ example: '210000.00' })
  total!: string;
}

export class BudgetAlertDto {
  @ApiProperty({ type: 'integer', example: 80 })
  thresholdPct!: number;

  @ApiProperty({ format: 'date-time', example: '2026-11-21T10:15:00+07:00' })
  firedAt!: string;

  @ApiProperty({ example: '250000.00' })
  budget!: string;

  @ApiProperty({ example: '200410.00' })
  spent!: string;
}

export class PendingOverrideDto {
  @ApiProperty({ format: 'uuid', example: APPROVAL_ID })
  approvalId!: string;

  @ApiProperty({ example: '300000.00' })
  amount!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  requestedBy!: UserRefDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-22T09:00:00+07:00' })
  requestedAt!: string;
}

export class ProgrammeBudgetDto {
  @ApiProperty({ example: '2026-11' })
  month!: string;

  @ApiProperty({ type: BudgetAmountsDto })
  budget!: BudgetAmountsDto;

  @ApiProperty({ type: BudgetSpentDto })
  spent!: BudgetSpentDto;

  @ApiProperty({ example: '84.00' })
  usedPct!: string;

  @ApiProperty({ enum: BUDGET_STATES, enumName: 'ProgrammeBudgetState', example: 'warning' })
  state!: string;

  @ApiProperty({ type: 'integer', isArray: true, example: [80, 100] })
  alertPcts!: number[];

  @ApiProperty({ type: BudgetAlertDto, isArray: true })
  alerts!: BudgetAlertDto[];

  @ApiProperty({ type: PendingOverrideDto, nullable: true })
  pendingOverride!: PendingOverrideDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-22T09:15:00+07:00' })
  asOf!: string;

  @ApiProperty({ example: 'THB' })
  currency!: string;
}

export const BUDGET_EXAMPLE: ProgrammeBudgetDto = {
  month: '2026-11',
  budget: {
    monthlyBaht: '200000.00',
    override: '250000.00',
    effective: '250000.00',
    settingVersionId: VERSION_ID,
  },
  spent: {
    points: '121400.00',
    discounts: '78250.00',
    tierPerks: '16900.00',
    factoryShare: '6550.00',
    total: '210000.00',
  },
  usedPct: '84.00',
  state: 'warning',
  alertPcts: [80, 100],
  alerts: [
    { thresholdPct: 80, firedAt: '2026-11-21T10:15:00+07:00', budget: '250000.00', spent: '200410.00' },
  ],
  pendingOverride: {
    approvalId: APPROVAL_ID,
    amount: '300000.00',
    requestedBy: USER,
    requestedAt: '2026-11-22T09:00:00+07:00',
  },
  asOf: '2026-11-22T09:15:00+07:00',
  currency: 'THB',
};

export class RequestBudgetOverrideDto {
  @ApiProperty({ example: '2026-11', description: 'The current or the next Bangkok month' })
  @Matches(MONTH)
  month!: string;

  @ApiProperty({ example: '300000.00', description: "Above that month's effective budget (`must_raise`)" })
  @Matches(/^\d{1,12}\.\d{2}$/)
  amount!: string;

  @ApiProperty({ example: 'แคมเปญปลายปีได้ผลดี ขอเพิ่มงบเดือนพฤศจิกายน', minLength: 10, maxLength: 500 })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}

export class PendingApprovalDto {
  @ApiProperty({ format: 'uuid', example: APPROVAL_ID })
  approvalId!: string;

  @ApiProperty({ example: 'pending' })
  status!: string;
}

// --- rollout (D-510) ----------------------------------------------------------------------------------------------

export class RolloutTargetDto {
  @ApiProperty({ enum: ROLLOUT_STAGES, enumName: 'LoyaltyRolloutStage', example: 'percent' })
  @IsIn(ROLLOUT_STAGES)
  stage!: (typeof ROLLOUT_STAGES)[number];

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 99,
    example: 25,
    description: '1–99 at stage `percent`, else 0',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  percent!: number;

  @ApiProperty({ type: String, format: 'uuid', isArray: true, maxItems: 500, example: [] })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  allowlistCompanyIds!: string[];

  @ApiProperty({ type: String, format: 'uuid', isArray: true, maxItems: 500, example: [] })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  allowlistUserIds!: string[];
}

export class RolloutChangeDto extends RolloutTargetDto {
  @ApiProperty({ example: 'อัตราการแลกและกำไรผ่านเกณฑ์ที่ 10 % มาสองสัปดาห์', minLength: 10, maxLength: 500 })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}

export class RolloutCurrentDto extends RolloutTargetDto {
  @ApiProperty({ format: 'uuid', example: VERSION_ID })
  settingVersionId!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-20T09:00:00+07:00' })
  effectiveFrom!: string;
}

export class RolloutCohortSizeDto {
  @ApiProperty({ type: 'integer', example: 41 })
  companies!: number;

  @ApiProperty({ type: 'integer', example: 402 })
  companiesTotal!: number;

  @ApiProperty({ type: 'integer', example: 318 })
  usersWithoutCompany!: number;

  @ApiProperty({ type: 'integer', example: 3120 })
  usersWithoutCompanyTotal!: number;
}

export class RolloutGateDto {
  @ApiProperty({ enum: GATE_METRICS, enumName: 'RolloutGateMetric', example: 'redemption_rate' })
  metric!: string;

  @ApiProperty({ type: String, nullable: true, example: '18.40', description: 'Null without data' })
  value!: string | null;

  @ApiProperty({ example: '15.00', description: 'From `loyalty.rollout.gates` (advisory, never enforced)' })
  target!: string;

  @ApiProperty({ enum: ['min', 'max'], enumName: 'RolloutGateDirection', example: 'min' })
  direction!: string;

  @ApiProperty({ enum: GATE_STATUSES, enumName: 'RolloutGateStatus', example: 'pass' })
  status!: string;

  @ApiProperty({ enum: ['3m', 'now', 'month'], enumName: 'RolloutGateWindow', example: '3m' })
  window!: string;
}

export class PendingAdvanceDto {
  @ApiProperty({ format: 'uuid', example: APPROVAL_ID })
  approvalId!: string;

  @ApiProperty({ type: RolloutTargetDto })
  target!: RolloutTargetDto;

  @ApiProperty({ example: 'อัตราการแลกและกำไรผ่านเกณฑ์ที่ 10 % มาสองสัปดาห์' })
  reason!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  requestedBy!: UserRefDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-22T09:00:00+07:00' })
  requestedAt!: string;
}

export class RolloutHistoryDto {
  @ApiProperty({ format: 'uuid', example: VERSION_ID })
  settingVersionId!: string;

  @ApiProperty({ enum: ROLLOUT_STAGES, enumName: 'LoyaltyRolloutStage', example: 'percent' })
  stage!: string;

  @ApiProperty({ type: 'integer', example: 10 })
  percent!: number;

  @ApiProperty({ enum: ROLLOUT_HISTORY_KINDS, enumName: 'RolloutHistoryKind', example: 'advance' })
  kind!: string;

  @ApiProperty({ example: 'ผ่านเกณฑ์ UAT สองสัปดาห์' })
  reason!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  by!: UserRefDto | null;

  @ApiProperty({ type: UserRefDto, nullable: true })
  approvedBy!: UserRefDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-20T09:00:00+07:00' })
  effectiveFrom!: string;
}

export class LoyaltyRolloutDto {
  @ApiProperty({ type: RolloutCurrentDto })
  current!: RolloutCurrentDto;

  @ApiProperty({ type: RolloutCohortSizeDto })
  cohort!: RolloutCohortSizeDto;

  @ApiProperty({ type: RolloutGateDto, isArray: true })
  gates!: RolloutGateDto[];

  @ApiProperty({ type: PendingAdvanceDto, nullable: true })
  pendingAdvance!: PendingAdvanceDto | null;

  @ApiProperty({ type: RolloutHistoryDto, isArray: true, description: 'The last 10 versions' })
  history!: RolloutHistoryDto[];
}

export const ROLLOUT_EXAMPLE: LoyaltyRolloutDto = {
  current: {
    stage: 'percent',
    percent: 10,
    allowlistCompanyIds: ['0192f3a0-7c1e-7d2a-9b1f-0000000c0001'],
    allowlistUserIds: [],
    settingVersionId: VERSION_ID,
    effectiveFrom: '2026-11-20T09:00:00+07:00',
  },
  cohort: { companies: 41, companiesTotal: 402, usersWithoutCompany: 318, usersWithoutCompanyTotal: 3120 },
  gates: [
    {
      metric: 'redemption_rate',
      value: '18.40',
      target: '15.00',
      direction: 'min',
      status: 'pass',
      window: '3m',
    },
    {
      metric: 'points_liability',
      value: '412800.00',
      target: '500000.00',
      direction: 'max',
      status: 'pass',
      window: 'now',
    },
    {
      metric: 'margin_after_promotions',
      value: '17.10',
      target: '18.00',
      direction: 'min',
      status: 'attention',
      window: '3m',
    },
    {
      metric: 'budget_use',
      value: '84.00',
      target: '100.00',
      direction: 'max',
      status: 'pass',
      window: 'month',
    },
  ],
  pendingAdvance: null,
  history: [
    {
      settingVersionId: VERSION_ID,
      stage: 'percent',
      percent: 10,
      kind: 'advance',
      reason: 'ผ่านเกณฑ์ UAT สองสัปดาห์',
      by: USER,
      approvedBy: { id: '0192f3a0-7c1e-7d2a-9b1f-000000000a02', displayName: 'สมชาย ก.' },
      effectiveFrom: '2026-11-20T09:00:00+07:00',
    },
  ],
};

export class CohortQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Exactly one of companyId or userId' })
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;
}

export class CohortDto {
  @ApiProperty({ enum: ['company', 'user'], enumName: 'CohortKeyKind', example: 'company' })
  key!: string;

  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c0007' })
  keyId!: string;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 99, example: 37 })
  bucket!: number;

  @ApiProperty({ example: false })
  inCohort!: boolean;

  @ApiProperty({ enum: COHORT_REASONS, enumName: 'CohortReason', example: 'bucket_above_percent' })
  reason!: string;
}

export const COHORT_EXAMPLE: CohortDto = {
  key: 'company',
  keyId: '0192f3a0-7c1e-7d2a-9b1f-0000000c0007',
  bucket: 37,
  inCohort: false,
  reason: 'bucket_above_percent',
};
