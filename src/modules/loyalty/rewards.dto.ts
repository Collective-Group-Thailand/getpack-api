import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { BLOCKED_REASONS, REDEMPTION_STATUSES, REWARD_KINDS, REWARD_STATUSES } from './rewards';

/** The reward catalogue (API-CHANGES-P3.md "Store — rewards", "Admin — reward catalogue"; D-498, D-479, D-500). */

const ITEM_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000e0001';
const REDEMPTION_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000e1001';
const TIERS = ['member', 'silver', 'gold', 'platinum'] as const;

export class RewardItemDto {
  @ApiProperty({ format: 'uuid', example: ITEM_ID })
  id!: string;

  @ApiProperty({ example: 'free_shipping' })
  code!: string;

  @ApiProperty({ enum: REWARD_KINDS, enumName: 'RewardItemKind', example: 'free_shipping' })
  kind!: string;

  @ApiProperty({ example: 'ส่งฟรี 1 คำสั่งซื้อ', description: 'In the request language' })
  name!: string;

  @ApiProperty({ type: String, nullable: true, example: 'ใช้กับคำสั่งซื้อขั้นต่ำ ฿2,000' })
  description!: string | null;

  @ApiProperty({ type: 'integer', example: 60 })
  costPoints!: number;

  @ApiProperty({ example: 'ส่งฟรี' })
  valueText!: string;

  @ApiProperty({ type: [String], example: ['ขั้นต่ำ ฿2,000'] })
  conditions!: string[];

  @ApiProperty({ enum: TIERS, enumName: 'LoyaltyTier', nullable: true, example: null })
  tierRequired!: string | null;

  @ApiProperty({ type: 'integer', example: 90, description: 'Days a coupon stays valid' })
  validityDays!: number;

  @ApiProperty({ type: Boolean, nullable: true, example: true, description: 'Null for visitors' })
  canRedeem!: boolean | null;

  @ApiProperty({ enum: BLOCKED_REASONS, enumName: 'RewardBlockedReason', nullable: true, example: null })
  blockedReason!: string | null;

  @ApiProperty({ type: 'integer', example: 0, description: 'With `insufficient_points`' })
  missingPoints!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: null,
    description: 'With `frequency`: when the item can be redeemed again (a static date, no countdown)',
  })
  nextAvailableAt!: string | null;

  @ApiProperty({
    type: 'integer',
    example: 7,
    description:
      'Days after redeeming in which an unused coupon may be cancelled for its points (`loyalty.rewards`)',
  })
  cancelWindowDays!: number;
}

export class RewardListDto {
  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 214,
    description: 'Available points; null for visitors',
  })
  balance!: number | null;

  @ApiProperty({ type: [RewardItemDto] })
  items!: RewardItemDto[];
}

export const REWARD_ITEM_EXAMPLE: RewardItemDto = {
  id: ITEM_ID,
  code: 'free_shipping',
  kind: 'free_shipping',
  name: 'ส่งฟรี 1 คำสั่งซื้อ',
  description: 'ใช้กับคำสั่งซื้อขั้นต่ำ ฿2,000',
  costPoints: 60,
  valueText: 'ส่งฟรี',
  conditions: ['ขั้นต่ำ ฿2,000'],
  tierRequired: null,
  validityDays: 90,
  canRedeem: true,
  blockedReason: null,
  missingPoints: 0,
  nextAvailableAt: null,
  cancelWindowDays: 7,
};

export class RewardPreviewDto {
  @ApiProperty({ type: 'integer', example: 60, description: 'The current cost of the item' })
  costPoints!: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 154,
    description: 'Available points after redeeming it now; null when it cannot be redeemed (`reason`)',
  })
  balanceAfter!: number | null;

  @ApiProperty({ example: true })
  eligible!: boolean;

  @ApiProperty({ enum: BLOCKED_REASONS, enumName: 'RewardBlockedReason', nullable: true, example: null })
  reason!: string | null;
}

export const REWARD_PREVIEW_EXAMPLE: RewardPreviewDto = {
  costPoints: 60,
  balanceAfter: 154,
  eligible: true,
  reason: null,
};

export class RedeemRewardDto {
  @ApiPropertyOptional({
    type: 'integer',
    example: 60,
    description: 'The cost the customer saw; a different current cost answers 409 `rewards.cost_changed`',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedCostPoints?: number;
}

export class RewardItemRefDto {
  @ApiProperty({ example: 'free_shipping' })
  code!: string;

  @ApiProperty({ example: 'ส่งฟรี 1 คำสั่งซื้อ' })
  name!: string;

  @ApiProperty({ enum: REWARD_KINDS, enumName: 'RewardItemKind', example: 'free_shipping' })
  kind!: string;
}

export class RewardCouponDto {
  @ApiProperty({ example: 'GP-RW-7Q4K-M2XD' })
  code!: string;

  @ApiProperty({ format: 'date-time', example: '2027-02-02T23:59:59+07:00' })
  expiresAt!: string;
}

export class RewardRedemptionDto {
  @ApiProperty({ format: 'uuid', example: REDEMPTION_ID })
  id!: string;

  @ApiProperty({ type: RewardItemRefDto })
  item!: RewardItemRefDto;

  @ApiProperty({ enum: ['catalogue', 'tier_perk'], enumName: 'RewardRedemptionSource', example: 'catalogue' })
  source!: string;

  @ApiProperty({ type: 'integer', example: 60, description: '0 for tier perks' })
  pointsSpent!: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 154,
    description: 'Available points right after the redemption; null in lists',
  })
  balanceAfter!: number | null;

  @ApiProperty({ enum: REDEMPTION_STATUSES, enumName: 'RewardRedemptionStatus', example: 'issued' })
  status!: string;

  @ApiProperty({ type: RewardCouponDto })
  coupon!: RewardCouponDto;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-11-11T14:05:00+07:00',
    description: 'Cancellable for its points until then (catalogue, unused); null for tier perks',
  })
  cancellableUntil!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  usedOrderCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: '`YYYY-Qn` for tier perks' })
  perkPeriod!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-04T14:05:00+07:00' })
  createdAt!: string;
}

export const REDEMPTION_EXAMPLE: RewardRedemptionDto = {
  id: REDEMPTION_ID,
  item: { code: 'free_shipping', name: 'ส่งฟรี 1 คำสั่งซื้อ', kind: 'free_shipping' },
  source: 'catalogue',
  pointsSpent: 60,
  balanceAfter: 154,
  status: 'issued',
  coupon: { code: 'GP-RW-7Q4K-M2XD', expiresAt: '2027-02-02T23:59:59+07:00' },
  cancellableUntil: '2026-11-11T14:05:00+07:00',
  usedOrderCode: null,
  perkPeriod: null,
  createdAt: '2026-11-04T14:05:00+07:00',
};

export class RedemptionListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REDEMPTION_STATUSES, enumName: 'RewardRedemptionStatus' })
  @IsOptional()
  @IsIn(REDEMPTION_STATUSES)
  status?: (typeof REDEMPTION_STATUSES)[number];
}

// --- admin -------------------------------------------------------------------------------------------------------

export class LocalizedTextDto {
  @ApiProperty({ example: 'อัปเกรดเคลือบ Spot UV' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  th!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'Spot UV upgrade' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  en?: string | null;
}

export class LocalizedLongTextDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: 'ใช้กับกล่องพิมพ์ที่เลือก Spot UV' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  th?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'For printed boxes with Spot UV selected' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  en?: string | null;
}

export class RewardConstraintsDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: null, pattern: '^\\d{1,12}(\\.\\d{1,2})?$' })
  @IsOptional()
  @Matches(/^\d{1,12}(\.\d{1,2})?$/)
  minOrderValue?: string | null;

  @ApiPropertyOptional({ type: [String], nullable: true, example: ['folding_carton'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productTypeCodes?: string[] | null;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    example: null,
    description: 'e.g. 3 for the free sample',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  perUserEveryMonths?: number | null;
}

export class CreateRewardItemDto {
  @ApiProperty({ example: 'print_upgrade_spot_uv', pattern: '^[a-z0-9_]{3,40}$' })
  @Matches(/^[a-z0-9_]{3,40}$/)
  code!: string;

  @ApiProperty({ enum: REWARD_KINDS, enumName: 'RewardItemKind', example: 'free_addon' })
  @IsIn(REWARD_KINDS)
  kind!: (typeof REWARD_KINDS)[number];

  @ApiProperty({ type: LocalizedTextDto })
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  name!: LocalizedTextDto;

  @ApiPropertyOptional({ type: LocalizedLongTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedLongTextDto)
  description?: LocalizedLongTextDto;

  @ApiProperty({ type: 'integer', example: 100, minimum: 1, maximum: 100000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  costPoints!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { type: 'free_addon', addonCode: 'spot_uv', maxAmount: '1500.00' },
    description: 'A benefit v2 of the item kind (`cash_off` → `{ type: "fixed", amount }`)',
  })
  @IsObject()
  value!: Record<string, unknown>;

  @ApiPropertyOptional({ type: RewardConstraintsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RewardConstraintsDto)
  constraints?: RewardConstraintsDto;

  @ApiPropertyOptional({ enum: TIERS, enumName: 'LoyaltyTier', nullable: true, example: null })
  @IsOptional()
  @IsIn(TIERS)
  tierRequired?: (typeof TIERS)[number] | null;

  @ApiProperty({ type: 'integer', example: 90, minimum: 7, maximum: 365 })
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(365)
  validityDays!: number;

  @ApiProperty({ format: 'date-time', example: '2026-12-01T00:00:00+07:00' })
  @IsDateString()
  activeFrom!: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, example: null })
  @IsOptional()
  @IsDateString()
  activeTo?: string | null;

  @ApiPropertyOptional({ type: 'integer', example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class UpdateRewardItemDto {
  @ApiPropertyOptional({ example: 'print_upgrade_spot_uv', description: 'Frozen while active' })
  @IsOptional()
  @Matches(/^[a-z0-9_]{3,40}$/)
  code?: string;

  @ApiPropertyOptional({ enum: REWARD_KINDS, enumName: 'RewardItemKind', description: 'Frozen while active' })
  @IsOptional()
  @IsIn(REWARD_KINDS)
  kind?: (typeof REWARD_KINDS)[number];

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  name?: LocalizedTextDto;

  @ApiPropertyOptional({ type: LocalizedLongTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedLongTextDto)
  description?: LocalizedLongTextDto;

  @ApiPropertyOptional({ type: 'integer', example: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  costPoints?: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { type: 'free_rush', daysSaved: 2 },
  })
  @IsOptional()
  @IsObject()
  value?: Record<string, unknown>;

  @ApiPropertyOptional({ type: RewardConstraintsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RewardConstraintsDto)
  constraints?: RewardConstraintsDto;

  @ApiPropertyOptional({ enum: TIERS, enumName: 'LoyaltyTier', nullable: true })
  @IsOptional()
  @IsIn([...TIERS, null])
  tierRequired?: (typeof TIERS)[number] | null;

  @ApiPropertyOptional({ type: 'integer', example: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(365)
  validityDays?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  activeFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @IsDateString()
  activeTo?: string | null;

  @ApiPropertyOptional({ type: 'integer', example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class AdminRewardItemDto {
  @ApiProperty({ format: 'uuid', example: ITEM_ID })
  id!: string;

  @ApiProperty({ example: 'print_upgrade' })
  code!: string;

  @ApiProperty({ enum: REWARD_KINDS, enumName: 'RewardItemKind', example: 'free_addon' })
  kind!: string;

  @ApiProperty({ type: LocalizedTextDto })
  name!: LocalizedTextDto;

  @ApiProperty({ type: LocalizedLongTextDto })
  description!: LocalizedLongTextDto;

  @ApiProperty({ type: 'integer', example: 100 })
  costPoints!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { type: 'free_addon', addonCode: 'spot_uv' },
  })
  value!: Record<string, unknown>;

  @ApiProperty({ example: 'อัปเกรดงานพิมพ์ฟรี: Spot UV' })
  valueTextTh!: string;

  @ApiProperty({ type: RewardConstraintsDto })
  constraints!: RewardConstraintsDto;

  @ApiProperty({ enum: TIERS, enumName: 'LoyaltyTier', nullable: true, example: null })
  tierRequired!: string | null;

  @ApiProperty({ type: 'integer', example: 90 })
  validityDays!: number;

  @ApiProperty({ format: 'date-time', example: '2026-12-01T00:00:00+07:00' })
  activeFrom!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  activeTo!: string | null;

  @ApiProperty({ enum: REWARD_STATUSES, enumName: 'RewardItemStatus', example: 'active' })
  status!: string;

  @ApiProperty({ type: 'integer', example: 50 })
  sortOrder!: number;

  @ApiProperty({
    format: 'uuid',
    example: '0192f3a0-7c1e-7d2a-9b1f-000000090010',
    description: 'The backing system promotion',
  })
  promotionId!: string;

  @ApiProperty({ type: 'integer', example: 12, description: 'Redemptions in the last 30 days' })
  redemptions30d!: number;

  @ApiProperty({ format: 'date-time', example: '2026-11-04T10:00:00+07:00' })
  updatedAt!: string;
}

export const ADMIN_REWARD_ITEM_EXAMPLE: AdminRewardItemDto = {
  id: ITEM_ID,
  code: 'print_upgrade',
  kind: 'free_addon',
  name: { th: 'อัปเกรดเคลือบ Spot UV', en: 'Spot UV upgrade' },
  description: { th: 'ใช้กับกล่องพิมพ์ที่เลือก Spot UV', en: 'For printed boxes with Spot UV selected' },
  costPoints: 100,
  value: { type: 'free_addon', addonCode: 'spot_uv', maxAmount: '1500.00' },
  valueTextTh: 'อัปเกรดงานพิมพ์ฟรี: Spot UV สูงสุด 1500.00 บาท',
  constraints: { minOrderValue: null, productTypeCodes: ['folding_carton'], perUserEveryMonths: null },
  tierRequired: null,
  validityDays: 90,
  activeFrom: '2026-12-01T00:00:00+07:00',
  activeTo: null,
  status: 'active',
  sortOrder: 50,
  promotionId: '0192f3a0-7c1e-7d2a-9b1f-000000090010',
  redemptions30d: 12,
  updatedAt: '2026-11-04T10:00:00+07:00',
};

export const CREATE_REWARD_ITEM_EXAMPLE = {
  code: 'print_upgrade_spot_uv',
  kind: 'free_addon',
  name: { th: 'อัปเกรดเคลือบ Spot UV', en: 'Spot UV upgrade' },
  description: { th: 'ใช้กับกล่องพิมพ์ที่เลือก Spot UV', en: 'For printed boxes with Spot UV selected' },
  costPoints: 100,
  value: { type: 'free_addon', addonCode: 'spot_uv', maxAmount: '1500.00' },
  constraints: { minOrderValue: null, productTypeCodes: ['folding_carton'], perUserEveryMonths: null },
  tierRequired: null,
  validityDays: 90,
  activeFrom: '2026-12-01T00:00:00+07:00',
  activeTo: null,
  sortOrder: 50,
};

export class RewardItemQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REWARD_STATUSES, enumName: 'RewardItemStatus' })
  @IsOptional()
  @IsIn(REWARD_STATUSES)
  status?: (typeof REWARD_STATUSES)[number];
}

export class AdminRedemptionDto extends RewardRedemptionDto {
  @ApiProperty({ type: UserRefDto })
  customer!: UserRefDto;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  cancelledAt!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  cancelReason!: string | null;

  @ApiProperty({ example: '60.00', description: 'Baht value of the points spent (P11)' })
  bahtValue!: string;
}

export const ADMIN_REDEMPTION_EXAMPLE: AdminRedemptionDto = {
  ...REDEMPTION_EXAMPLE,
  balanceAfter: null,
  customer: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0009', displayName: 'คุณสมชาย' },
  cancelledAt: null,
  cancelReason: null,
  bahtValue: '150.00',
};

export class AdminRedemptionQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REDEMPTION_STATUSES, enumName: 'RewardRedemptionStatus' })
  @IsOptional()
  @IsIn(REDEMPTION_STATUSES)
  status?: (typeof REDEMPTION_STATUSES)[number];

  @ApiPropertyOptional({ enum: ['catalogue', 'tier_perk'], enumName: 'RewardRedemptionSource' })
  @IsOptional()
  @IsIn(['catalogue', 'tier_perk'])
  source?: 'catalogue' | 'tier_perk';

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  customerId?: string;
}

/** A reason of at least 10 characters (the shared reason body; D-498 staff cancel). */
export { DownloadWithReasonDto as CancelRedemptionDto } from '@platform/files/files.dto';
