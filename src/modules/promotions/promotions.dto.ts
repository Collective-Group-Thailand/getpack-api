import { CodedRefDto } from '@common/dto/factory-ref.dto';
import { PageQuery } from '@common/pagination/pagination.dto';
import { IdField, TimestampField } from '@modules/catalog/crud/dto-fields';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { CapacityDealFundingDto } from './cofunding/cofunding.dto';

/** Promotions, campaigns and coupons (D-053, D-154). Conditions and benefits are validated as JSON schema v1. */

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'active', 'paused', 'exhausted', 'ended'] as const;
export const PROMOTION_KINDS = ['coupon', 'automatic', 'referral'] as const;
export const STACKING_MODES = ['exclusive', 'stackable', 'best_of'] as const;
export const PROMOTION_STATUSES = ['draft', 'active', 'paused', 'ended'] as const;
export const COUPON_KINDS = ['single', 'bulk_unique', 'per_customer'] as const;
export const COUPON_STATUSES = ['active', 'used_up', 'disabled'] as const;
export const PROMOTION_VISIBILITIES = ['public', 'unlisted', 'hidden'] as const;
export const BENEFIT_TYPES = [
  'percent',
  'fixed',
  'tiered',
  'free_shipping',
  'unit_price_override',
  'free_design',
  'free_revision_rounds',
  'free_mockup',
  'points_multiplier',
  'bonus_points',
  // benefit v2 (D-497)
  'free_sample',
  'free_rush',
  'free_addon',
  'revision_round',
] as const;
export const PROMOTION_ORIGINS = ['manual', 'system', 'capacity_deal'] as const;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

const IDS = {
  campaign: '0192f3a0-7c1e-7d2a-9b1f-000000090001',
  promotion: '0192f3a0-7c1e-7d2a-9b1f-000000090002',
  coupon: '0192f3a0-7c1e-7d2a-9b1f-000000090003',
  batch: '0192f3a0-7c1e-7d2a-9b1f-000000090004',
  user: '0192f3a0-7c1e-7d2a-9b1f-0000000e0001',
};

// --- campaigns ------------------------------------------------------------------------------------------

export class CreateCampaignDto {
  @ApiProperty({ example: 'launch-2026', pattern: '^[a-z0-9][a-z0-9_-]{1,39}$' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9_-]{1,39}$/)
  code!: string;

  @ApiProperty({ example: 'เปิดตัว getpack' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: String, format: 'date-time', example: '2026-11-01T00:00:00+07:00' })
  @IsISO8601()
  startsAt!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-12-31T23:59:59+07:00',
  })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '50000.00',
    description: 'THB budget (D-154); null = none',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  budgetAmount?: string | null;

  @ApiPropertyOptional({
    type: Object,
    example: { newCustomers: 100 },
    description: 'Free-form goals shown on the dashboard',
  })
  @IsOptional()
  @IsObject()
  goals?: Record<string, unknown>;
}

export class UpdateCampaignDto {
  @ApiPropertyOptional({ example: 'เปิดตัว getpack' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', example: '2026-11-01T00:00:00+07:00' })
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, example: null })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '80000.00' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  budgetAmount?: string | null;

  @ApiPropertyOptional({ type: Object, example: { newCustomers: 150 } })
  @IsOptional()
  @IsObject()
  goals?: Record<string, unknown>;
}

export class CampaignDto {
  @IdField(IDS.campaign)
  id!: string;

  @ApiProperty({ example: 'launch-2026' })
  code!: string;

  @ApiProperty({ example: 'เปิดตัว getpack' })
  name!: string;

  @ApiProperty({ enum: CAMPAIGN_STATUSES, enumName: 'CampaignStatus', example: 'active' })
  status!: string;

  @TimestampField('2026-11-01T00:00:00+07:00')
  startsAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  endsAt!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '50000.00' })
  budgetAmount!: string | null;

  @ApiProperty({ example: '12500.00' })
  spentAmount!: string;

  @ApiProperty({
    example: '80.0000',
    description: 'Marketing is alerted at this share of the budget (D-154)',
  })
  alertThresholdPct!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  alertedAt!: string | null;

  @ApiProperty({ type: Object, example: { newCustomers: 100 } })
  goals!: Record<string, unknown>;

  @ApiProperty({ example: 'THB' })
  currency!: string;

  @ApiProperty({ type: UserRefDto, nullable: true, description: 'Who created it' })
  owner!: UserRefDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '25.00',
    description: 'Spent as % of the budget (2 decimals); null without a budget (D-154)',
  })
  spentPct!: string | null;

  @ApiProperty({ type: 'integer', example: 3 })
  promotionsCount!: number;

  @ApiProperty({ format: 'date-time', example: '2026-10-20T10:00:00+07:00' })
  createdAt!: string;
}

export const CAMPAIGN_EXAMPLE: CampaignDto = {
  id: IDS.campaign,
  code: 'launch-2026',
  name: 'เปิดตัว getpack',
  status: 'active',
  startsAt: '2026-11-01T00:00:00+07:00',
  endsAt: null,
  budgetAmount: '50000.00',
  spentAmount: '12500.00',
  alertThresholdPct: '80.0000',
  alertedAt: null,
  goals: { newCustomers: 100 },
  currency: 'THB',
  owner: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0001', displayName: 'Dev Marketing' },
  spentPct: '25.00',
  promotionsCount: 3,
  createdAt: '2026-10-20T10:00:00+07:00',
};

export class CampaignListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CAMPAIGN_STATUSES, enumName: 'CampaignStatus' })
  @IsOptional()
  @IsIn(CAMPAIGN_STATUSES)
  status?: (typeof CAMPAIGN_STATUSES)[number];
}

// --- promotions ----------------------------------------------------------------------------------------

export class PromotionAudienceDto {
  @ApiPropertyOptional({ example: false, description: 'No paid order yet' })
  newCustomer?: boolean;

  @ApiPropertyOptional({
    enum: ['member', 'silver', 'gold', 'platinum'],
    enumName: 'LoyaltyTier',
    isArray: true,
    example: ['silver', 'gold'],
  })
  tiers?: string[];

  @ApiPropertyOptional({
    enum: ['food', 'beverage', 'cosmetics', 'apparel', 'electronics', 'ecommerce', 'industrial', 'other'],
    enumName: 'PackagingProductCategory',
    isArray: true,
    example: ['food', 'cosmetics'],
    description: 'Packaging-profile categories (no profile never matches); never named in deal copy',
  })
  businessTypes?: string[];

  @ApiPropertyOptional({
    type: 'integer',
    example: 90,
    description:
      'Whole Bangkok days since the last paid order (no order never matches); never named in deal copy',
  })
  inactiveDaysGte?: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['corrugated_rsc'],
    description: 'Product types of paid orders',
  })
  orderedProductTypeCodes?: string[];
}

export class PromotionConditionsDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['web', 'line'],
    enum: ['web', 'cs', 'line', 'b2b'],
    enumName: 'SalesChannel',
  })
  channels?: string[];

  @ApiPropertyOptional({ type: [String], example: ['new'], description: 'new | returning | b2b' })
  segments?: string[];

  @ApiPropertyOptional({ type: [String], example: ['folding_carton'] })
  productTypeCodes?: string[];

  @ApiPropertyOptional({ type: [String], example: ['folding_carton'] })
  categoryCodes?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', example: [] })
  catalogProductIds?: string[];

  @ApiPropertyOptional({ type: 'integer', example: 500, description: 'Pieces on a matching line' })
  minQuantity?: number;

  @ApiPropertyOptional({ example: '5000.00', description: 'Gross of the matching lines, incl. VAT' })
  minOrderValue?: string;

  @ApiPropertyOptional({ example: true })
  firstOrderOnly?: boolean;

  @ApiPropertyOptional({ type: [String], example: ['scb_qr'], description: 'Enforced when paying' })
  paymentMethods?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['bkk'],
    description: 'Shipping zone codes of every destination',
  })
  zoneCodes?: string[];

  @ApiPropertyOptional({
    type: () => PromotionAudienceDto,
    description: 'v2 (D-494): who the promotion is for — every key present must hold, any value inside a key',
  })
  audience?: PromotionAudienceDto;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 2,
    maximum: 10,
    example: 2,
    description: "v2 (D-494): distinct product types in the cart; ≥ 2 makes a bundle (stack group 'bundle')",
  })
  cartProductTypeCountGte?: number;
}

export class BenefitTierDto {
  @ApiProperty({ example: '1000', description: 'Pieces or THB (basis)' })
  min!: string;

  @ApiPropertyOptional({ example: '8' })
  pct?: string;

  @ApiPropertyOptional({ example: '300.00' })
  amount?: string;
}

export class PromotionBenefitDto {
  @ApiProperty({ enum: BENEFIT_TYPES, enumName: 'PromotionBenefitType', example: 'percent' })
  type!: string;

  @ApiPropertyOptional({ example: '10' })
  pct?: string;

  @ApiPropertyOptional({ example: '500.00' })
  maxAmount?: string;

  @ApiPropertyOptional({ example: '300.00' })
  amount?: string;

  @ApiPropertyOptional({ enum: ['quantity', 'value'], enumName: 'BenefitTierBasis', example: 'quantity' })
  basis?: string;

  @ApiPropertyOptional({ type: [BenefitTierDto] })
  tiers?: BenefitTierDto[];

  @ApiPropertyOptional({ example: '9.500000', description: 'Per piece incl. VAT' })
  unitPrice?: string;

  @ApiPropertyOptional({ type: 'integer', example: 2 })
  rounds?: number;

  @ApiPropertyOptional({ example: '2' })
  multiplier?: string;

  @ApiPropertyOptional({ type: 'integer', example: 100 })
  points?: number;
}

export class CreatePromotionDto {
  @ApiProperty({ example: 'ลด 10% ลูกค้าใหม่' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'สำหรับคำสั่งซื้อแรก' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, example: IDS.campaign })
  @IsOptional()
  @IsUUID()
  campaignId?: string | null;

  @ApiProperty({ enum: ['coupon', 'automatic'], enumName: 'PromotionKind', example: 'coupon' })
  @IsIn(['coupon', 'automatic'])
  kind!: 'coupon' | 'automatic';

  @ApiProperty({ type: 'integer', example: 100, description: 'Lower applies first' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  priority!: number;

  @ApiProperty({ enum: STACKING_MODES, enumName: 'StackingMode', example: 'stackable' })
  @IsIn(STACKING_MODES)
  stacking!: (typeof STACKING_MODES)[number];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: null,
    description: 'Stackable promotions in one group: only the best applies',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  stackGroup?: string | null;

  @ApiProperty({ type: String, format: 'date-time', example: '2026-11-01T00:00:00+07:00' })
  @IsISO8601()
  startsAt!: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, example: null })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiProperty({ type: PromotionConditionsDto })
  @IsObject()
  conditions!: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: [1, 2],
    enumName: 'PromotionConditionsSchemaVersion',
    example: 2,
    description:
      'Conditions schema (D-494); inferred when absent (2 when `audience` or `cartProductTypeCountGte` is used)',
  })
  @IsOptional()
  @IsIn([1, 2])
  conditionsSchemaVersion?: 1 | 2;

  @ApiProperty({ type: PromotionBenefitDto })
  @IsObject()
  benefit!: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: [1, 2],
    enumName: 'PromotionConditionsSchemaVersion',
    example: 1,
    description:
      'Benefit schema (D-497): 2 adds `free_sample`, `free_rush`, `free_addon`, `revision_round` and a capped ' +
      '`free_shipping`; inferred when absent; a v2 benefit sent as 1 is refused (`version_required`)',
  })
  @IsOptional()
  @IsIn([1, 2])
  benefitSchemaVersion?: 1 | 2;

  @ApiPropertyOptional({ type: 'integer', nullable: true, example: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimitTotal?: number | null;

  @ApiPropertyOptional({ type: 'integer', nullable: true, example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimitPerCustomer?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '10000.00',
    description: 'Budget of this promotion alone',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  budgetAmount?: string | null;
}

export class LocalTextDto {
  @ApiProperty({ example: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%' })
  th!: string;

  @ApiProperty({ type: String, nullable: true, example: '10% off 1,000+ corrugated boxes' })
  en!: string | null;
}

export class BundlePresetItemDto {
  @ApiProperty({ example: 'corrugated_rsc' })
  productTypeCode!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { lengthMm: 300, widthMm: 200, heightMm: 150, flute: 'B', print: '1c_outside' },
    description: "The product type's calculator configuration (validated as `store.quotes.calculate`)",
  })
  configuration!: Record<string, unknown>;

  @ApiProperty({ type: 'integer', example: 500 })
  quantity!: number;
}

export class BundlePresetDto {
  @ApiProperty({ type: [BundlePresetItemDto], minItems: 2, maxItems: 4 })
  items!: BundlePresetItemDto[];
}

/**
 * The deal copy of a promotion (P1.5, `display_schema_version` 1). Thai is required to publish; English falls back
 * to Thai. `slug` is the deal page's address (unique among promotions that are not hidden).
 */
export class PromotionDisplayDto {
  @ApiProperty({ type: LocalTextDto, nullable: true })
  headline!: LocalTextDto | null;

  @ApiProperty({ type: LocalTextDto, nullable: true })
  subline!: LocalTextDto | null;

  @ApiProperty({ type: LocalTextDto, nullable: true, description: 'Short label, e.g. "ดีลเด่น"' })
  badge!: LocalTextDto | null;

  @ApiProperty({ type: LocalTextDto, nullable: true })
  terms!: LocalTextDto | null;

  @ApiProperty({ example: true, description: 'Hero card on /deals (never for `matching_only`)' })
  featured!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'box10-corrugated',
    pattern: '^[a-z0-9]+(-[a-z0-9]+)*$',
  })
  slug!: string | null;

  @ApiProperty({
    enum: ['everyone', 'matching_only'],
    enumName: 'PromotionListing',
    example: 'everyone',
    description: 'v2 (D-494): `matching_only` is never served to anonymous or non-matching callers',
  })
  listing!: string;

  @ApiProperty({ type: () => BundlePresetDto, nullable: true, description: 'v2 (D-494): bundle presets' })
  bundle!: BundlePresetDto | null;
}

export class PromotionHeroImageDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: '0192f3a0-7c1e-7d2a-9b1f-00000000f501',
    description: 'An uploaded image (files presign / complete, purpose `image`); null removes the hero image',
  })
  @IsOptional()
  @IsUUID()
  heroImageFileId!: string | null;
}

/** `display` of a PATCH: every key optional; keys given replace the stored ones. */
export class PromotionDisplayInputDto {
  @ApiPropertyOptional({ type: LocalTextDto, nullable: true })
  headline?: LocalTextDto | null;

  @ApiPropertyOptional({ type: LocalTextDto, nullable: true })
  subline?: LocalTextDto | null;

  @ApiPropertyOptional({ type: LocalTextDto, nullable: true })
  badge?: LocalTextDto | null;

  @ApiPropertyOptional({ type: LocalTextDto, nullable: true })
  terms?: LocalTextDto | null;

  @ApiPropertyOptional({ example: true })
  featured?: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'box10-corrugated',
    pattern: '^[a-z0-9]+(-[a-z0-9]+)*$',
  })
  slug?: string | null;

  @ApiPropertyOptional({ enum: ['everyone', 'matching_only'], enumName: 'PromotionListing' })
  listing?: string;

  @ApiPropertyOptional({ type: () => BundlePresetDto, nullable: true })
  bundle?: BundlePresetDto | null;
}

export class UpdatePromotionDto {
  @ApiPropertyOptional({
    enum: PROMOTION_VISIBILITIES,
    enumName: 'PromotionVisibility',
    example: 'public',
    description:
      'P1.5: `public` lists the deal on the store, `unlisted` serves it by its link only, `hidden` nowhere. Making it ' +
      'public or unlisted needs an active promotion, a slug, a Thai headline and Thai terms and no blocked word ' +
      '(`promotions.not_publishable`); every change is audited',
  })
  @IsOptional()
  @IsIn(PROMOTION_VISIBILITIES)
  visibility?: (typeof PROMOTION_VISIBILITIES)[number];

  @ApiPropertyOptional({
    type: PromotionDisplayInputDto,
    description:
      'Keys given replace the stored ones (`{ headline, subline, badge, terms: {th, en}, featured, slug }`)',
  })
  @IsOptional()
  @IsObject()
  display?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'ลด 10% ลูกค้าใหม่' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ type: 'integer', example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  priority?: number;

  @ApiPropertyOptional({ enum: STACKING_MODES, enumName: 'StackingMode', example: 'exclusive' })
  @IsOptional()
  @IsIn(STACKING_MODES)
  stacking?: (typeof STACKING_MODES)[number];

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  stackGroup?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', example: '2026-11-01T00:00:00+07:00' })
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, example: null })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({ type: PromotionConditionsDto })
  @IsOptional()
  @IsObject()
  conditions?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: [1, 2],
    enumName: 'PromotionConditionsSchemaVersion',
    example: 2,
    description: 'Conditions schema (D-494); inferred when absent',
  })
  @IsOptional()
  @IsIn([1, 2])
  conditionsSchemaVersion?: 1 | 2;

  @ApiPropertyOptional({ type: PromotionBenefitDto })
  @IsOptional()
  @IsObject()
  benefit?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: [1, 2],
    enumName: 'PromotionConditionsSchemaVersion',
    example: 1,
    description:
      'Benefit schema (D-497): 2 adds `free_sample`, `free_rush`, `free_addon`, `revision_round` and a capped ' +
      '`free_shipping`; inferred when absent; a v2 benefit sent as 1 is refused (`version_required`)',
  })
  @IsOptional()
  @IsIn([1, 2])
  benefitSchemaVersion?: 1 | 2;

  @ApiPropertyOptional({ type: 'integer', nullable: true, example: 2000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimitTotal?: number | null;

  @ApiPropertyOptional({ type: 'integer', nullable: true, example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimitPerCustomer?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  budgetAmount?: string | null;
}

export class PromotionUsageDto {
  @ApiProperty({ type: 'integer', example: 42, description: 'Reserved and applied redemptions' })
  redemptions!: number;

  @ApiProperty({ example: '12500.00', description: 'Discounts given, before VAT' })
  discountAmount!: string;

  @ApiProperty({ example: '800.00', description: 'Removed by the margin guard or the budget' })
  cappedAmount!: string;

  @ApiProperty({ type: 'integer', example: 1250, description: 'Deal page views (P1.5)' })
  views!: number;

  @ApiProperty({ type: 'integer', example: 64, description: 'Codes saved to wallets from the deal (P1.5)' })
  saves!: number;
}

export class PromotionPriorityDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: 500,
    example: [IDS.promotion],
    description: 'In evaluation order',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  promotionIds!: string[];
}

export class PromotionPriorityResultDto {
  @ApiProperty({ type: 'integer', example: 3, description: 'Promotions whose priority changed' })
  updated!: number;
}

export class CouponListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Codes of one generation batch' })
  @IsOptional()
  @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ enum: ['active', 'used_up', 'disabled'], enumName: 'CouponStatus' })
  @IsOptional()
  @IsIn(['active', 'used_up', 'disabled'])
  status?: 'active' | 'used_up' | 'disabled';
}

export class PromotionDto {
  @IdField(IDS.promotion)
  id!: string;

  @ApiProperty({ example: 'ลด 10% ลูกค้าใหม่' })
  name!: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  description!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, example: IDS.campaign })
  campaignId!: string | null;

  @ApiProperty({ enum: PROMOTION_KINDS, enumName: 'PromotionKind', example: 'coupon' })
  kind!: string;

  @ApiProperty({ type: 'integer', example: 100 })
  priority!: number;

  @ApiProperty({ enum: STACKING_MODES, enumName: 'StackingMode', example: 'stackable' })
  stacking!: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  stackGroup!: string | null;

  @ApiProperty({ enum: PROMOTION_STATUSES, enumName: 'PromotionStatus', example: 'active' })
  status!: string;

  @TimestampField('2026-11-01T00:00:00+07:00')
  startsAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  endsAt!: string | null;

  @ApiProperty({ type: PromotionConditionsDto })
  conditions!: Record<string, unknown>;

  @ApiProperty({ type: PromotionBenefitDto })
  benefit!: Record<string, unknown>;

  @ApiProperty({ type: 'integer', nullable: true, example: 1000 })
  usageLimitTotal!: number | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 1 })
  usageLimitPerCustomer!: number | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  budgetAmount!: string | null;

  @ApiProperty({ example: '0.00' })
  spentAmount!: string;

  @ApiProperty({ example: 'ลด 10% สูงสุด 500.00 บาท', description: 'The benefit in words (Thai)' })
  benefitSummaryTh!: string;

  @ApiProperty({ example: '10% off, up to THB 500.00' })
  benefitSummaryEn!: string;

  @ApiProperty({ type: () => PromotionUsageDto })
  usage!: PromotionUsageDto;

  @ApiProperty({ type: () => CodedRefDto, nullable: true })
  campaign!: CodedRefDto | null;

  @ApiProperty({ enum: PROMOTION_VISIBILITIES, enumName: 'PromotionVisibility', example: 'hidden' })
  visibility!: string;

  @ApiProperty({ type: () => PromotionDisplayDto })
  display!: PromotionDisplayDto;

  @ApiProperty({ type: 'integer', example: 1, description: '1 or 2 (v2 adds `listing` and `bundle`, D-494)' })
  displaySchemaVersion!: number;

  @ApiProperty({
    type: 'integer',
    example: 1,
    description: '1 or 2 (v2 adds `audience` and `cartProductTypeCountGte`, D-494)',
  })
  conditionsSchemaVersion!: number;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, example: null })
  heroImageFileId!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  heroImageUrl!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Set on promotions the system owns (always hidden), e.g. `quote_recovery.free_shipping` (D-484)',
  })
  systemKey!: string | null;

  @ApiProperty({ type: 'integer', example: 1, description: '1 or 2 (D-497 benefit v2)' })
  benefitSchemaVersion!: number;

  @ApiProperty({
    enum: PROMOTION_ORIGINS,
    enumName: 'PromotionOrigin',
    example: 'manual',
    description: 'Who made it (D-502): a person, the system (`systemKey`) or the capacity-deal worker',
  })
  origin!: (typeof PROMOTION_ORIGINS)[number];

  @ApiProperty({
    type: () => PromotionCapacityDealDto,
    nullable: true,
    description: 'Only for `origin = capacity_deal` (D-502); free capacity is per product type only',
  })
  capacityDeal!: PromotionCapacityDealDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-10-20T10:00:00+07:00' })
  updatedAt!: string;
}

export class CapacityDealApprovalRefDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000a9001' })
  id!: string;

  @ApiProperty({
    enum: ['pending', 'approved', 'rejected', 'withdrawn', 'expired'],
    enumName: 'ApprovalStatus',
    example: 'pending',
  })
  status!: string;
}

export class PromotionCapacityDealDto {
  @ApiProperty({ format: 'date', example: '2026-11-09' })
  weekStart!: string;

  @ApiProperty({ example: 'corrugated_rsc' })
  productTypeCode!: string;

  @ApiProperty({ example: '41.50', description: 'Free share of next week, aggregated per product type' })
  freePct!: string;

  @ApiProperty({
    type: CapacityDealApprovalRefDto,
    nullable: true,
    description: '`capacity_deal_publish`; null until a Marketing user requests publication',
  })
  approval!: CapacityDealApprovalRefDto | null;

  @ApiProperty({
    type: CapacityDealFundingDto,
    description:
      'D-506 who funds the discount: getpack 100 % by default, plus each co-funding offer and the factory share to date',
  })
  funding!: CapacityDealFundingDto;
}

export const PROMOTION_EXAMPLE: PromotionDto = {
  id: IDS.promotion,
  name: 'ลด 10% ลูกค้าใหม่',
  description: null,
  campaignId: IDS.campaign,
  kind: 'coupon',
  priority: 100,
  stacking: 'stackable',
  stackGroup: null,
  status: 'active',
  startsAt: '2026-11-01T00:00:00+07:00',
  endsAt: null,
  conditions: { segments: ['new'], productTypeCodes: ['folding_carton'] },
  benefit: { type: 'percent', pct: '10', maxAmount: '500.00' },
  usageLimitTotal: 1000,
  usageLimitPerCustomer: 1,
  budgetAmount: null,
  spentAmount: '0.00',
  benefitSummaryTh: 'ลด 10% สูงสุด 500.00 บาท',
  benefitSummaryEn: '10% off, up to THB 500.00',
  usage: { redemptions: 0, discountAmount: '0.00', cappedAmount: '0.00', views: 0, saves: 0 },
  campaign: { id: IDS.campaign, code: 'launch-2026', name: 'เปิดตัว getpack' },
  visibility: 'hidden',
  display: {
    headline: { th: 'ลด 10% ลูกค้าใหม่', en: '10% off for new customers' },
    subline: null,
    badge: null,
    terms: { th: 'ใช้ได้ 1 ครั้งต่อบัญชี ราคารวม VAT แล้ว', en: 'Once per account; prices include VAT' },
    featured: false,
    slug: 'welcome10',
    listing: 'everyone',
    bundle: null,
  },
  displaySchemaVersion: 1,
  conditionsSchemaVersion: 1,
  heroImageFileId: null,
  heroImageUrl: null,
  systemKey: null,
  benefitSchemaVersion: 1,
  origin: 'manual',
  capacityDeal: null,
  updatedAt: '2026-10-20T10:00:00+07:00',
};

export const CREATE_PROMOTION_EXAMPLE = {
  name: 'ลด 10% ลูกค้าใหม่',
  campaignId: IDS.campaign,
  kind: 'coupon',
  priority: 100,
  stacking: 'stackable',
  startsAt: '2026-11-01T00:00:00+07:00',
  conditions: { segments: ['new'], productTypeCodes: ['folding_carton'] },
  benefit: { type: 'percent', pct: '10', maxAmount: '500.00' },
  usageLimitTotal: 1000,
  usageLimitPerCustomer: 1,
};

export class PromotionListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PROMOTION_STATUSES, enumName: 'PromotionStatus' })
  @IsOptional()
  @IsIn(PROMOTION_STATUSES)
  status?: (typeof PROMOTION_STATUSES)[number];

  @ApiPropertyOptional({ enum: PROMOTION_KINDS, enumName: 'PromotionKind' })
  @IsOptional()
  @IsIn(PROMOTION_KINDS)
  kind?: (typeof PROMOTION_KINDS)[number];

  @ApiPropertyOptional({ format: 'uuid', example: IDS.campaign })
  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @ApiPropertyOptional({ enum: PROMOTION_ORIGINS, enumName: 'PromotionOrigin', description: 'D-502' })
  @IsOptional()
  @IsIn(PROMOTION_ORIGINS)
  origin?: (typeof PROMOTION_ORIGINS)[number];
}

// --- coupons --------------------------------------------------------------------------------------------

export class GenerateCouponsDto {
  @ApiProperty({ enum: COUPON_KINDS, enumName: 'CouponKind', example: 'bulk_unique' })
  @IsIn(COUPON_KINDS)
  kind!: (typeof COUPON_KINDS)[number];

  @ApiPropertyOptional({ example: 'WELCOME10', description: '`single`: the code customers type' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9-]{3,40}$/)
  code?: string;

  @ApiPropertyOptional({ type: 'integer', example: 500, description: '`bulk_unique`: how many codes' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  count?: number;

  @ApiPropertyOptional({ example: 'PK', description: 'Prefix of generated codes (A–Z, 0–9)' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{1,12}$/)
  prefix?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    example: [IDS.user],
    description: '`per_customer`: one code each',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('all', { each: true })
  customerIds?: string[];

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    example: null,
    description: 'Uses per code (generated codes: 1)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimit?: number | null;
}

export class CouponBatchResultDto {
  @ApiProperty({ format: 'uuid', example: IDS.batch })
  batchId!: string;

  @ApiProperty({ type: 'integer', example: 500 })
  count!: number;

  @ApiProperty({
    enum: ['single', 'bulk_unique', 'per_customer'],
    enumName: 'CouponKind',
    example: 'bulk_unique',
  })
  kind!: string;

  @ApiProperty({ type: String, nullable: true, example: 'PK' })
  prefix!: string | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 1,
    description: 'Uses per code; null = unlimited',
  })
  usageLimit!: number | null;

  @ApiProperty({ format: 'date-time', example: '2026-10-20T10:00:00+07:00' })
  generatedAt!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  generatedBy!: UserRefDto | null;
}

/** A generated batch as listed (same facts, `id` names it). */
export class CouponBatchDto {
  @ApiProperty({ format: 'uuid', example: IDS.batch })
  id!: string;

  @ApiProperty({
    enum: ['single', 'bulk_unique', 'per_customer'],
    enumName: 'CouponKind',
    example: 'bulk_unique',
  })
  kind!: string;

  @ApiProperty({ type: 'integer', example: 500 })
  count!: number;

  @ApiProperty({ type: String, nullable: true, example: 'PK' })
  prefix!: string | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 1 })
  usageLimit!: number | null;

  @ApiProperty({ format: 'date-time', example: '2026-10-20T10:00:00+07:00' })
  generatedAt!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  generatedBy!: UserRefDto | null;
}

export class CouponCodeDto {
  @IdField(IDS.coupon)
  id!: string;

  @ApiProperty({ example: 'PKAB23CD45' })
  code!: string;

  @ApiProperty({ enum: COUPON_STATUSES, enumName: 'CouponStatus', example: 'active' })
  status!: string;

  @ApiProperty({ type: 'integer', nullable: true, example: 1 })
  usageLimit!: number | null;

  @ApiProperty({ type: 'integer', example: 0 })
  usedCount!: number;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, example: null })
  assignedCustomerId!: string | null;

  @ApiProperty({
    type: UserRefDto,
    nullable: true,
    description: 'The customer a per-customer code belongs to',
  })
  assignedCustomer!: UserRefDto | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, example: IDS.batch })
  batchId!: string | null;
}

export const COUPON_EXAMPLE: CouponCodeDto = {
  id: IDS.coupon,
  code: 'PKAB23CD45',
  status: 'active',
  usageLimit: 1,
  usedCount: 0,
  assignedCustomerId: null,
  assignedCustomer: null,
  batchId: IDS.batch,
};

export class PromotionReportDto {
  @ApiProperty({ type: 'integer', example: 42, description: 'Reserved and applied redemptions' })
  redemptions!: number;

  @ApiProperty({ type: 'integer', example: 30, description: 'On paid order groups' })
  appliedRedemptions!: number;

  @ApiProperty({ example: '12500.00', description: 'Cost of the promotion (discounts given, before VAT)' })
  discountAmount!: string;

  @ApiProperty({ example: '800.00', description: 'Removed by the margin guard or the budget' })
  cappedAmount!: string;

  @ApiProperty({ type: 'integer', example: 40 })
  orderGroups!: number;

  @ApiProperty({ example: '420000.00', description: 'Gross of the order groups that used it' })
  grossAmount!: string;

  @ApiProperty({ type: 'integer', example: 38 })
  customers!: number;

  @ApiProperty({
    type: 'integer',
    example: 42,
    description: 'P1.5: uses (= reserved and applied redemptions)',
  })
  uses!: number;

  @ApiProperty({ type: 'integer', example: 1250, description: 'P1.5: deal page views in the period' })
  views!: number;

  @ApiProperty({ type: 'integer', example: 64, description: 'P1.5: codes saved to wallets in the period' })
  saves!: number;

  @ApiProperty({
    type: () => [PromotionRefAgentDto],
    description: "P1.5: agents' share links seen in the period",
  })
  refAgents!: PromotionRefAgentDto[];

  @ApiProperty({ example: 'THB' })
  currency!: string;
}

export class PromotionRefAgentDto {
  @ApiProperty({ example: 'AGT0042' })
  agentCode!: string;

  @ApiProperty({
    type: 'integer',
    example: 12,
    description: 'Distinct visitors (customers or device sessions)',
  })
  visitors!: number;

  @ApiProperty({ type: 'integer', example: 30 })
  visits!: number;

  @ApiProperty({
    type: 'integer',
    example: 3,
    description: 'P2: visitors whose account was created after the visit',
  })
  signups!: number;

  @ApiProperty({
    type: 'integer',
    example: 2,
    description:
      'P2: customers with a paid order group after the visit, within `agents.rules.linkCookieDays`',
  })
  customers!: number;

  @ApiProperty({ type: 'integer', example: 2, description: 'P2: those paid order groups' })
  orderGroups!: number;

  @ApiProperty({ example: '38400.00', description: 'P2: their gross (incl. VAT)' })
  grossAmount!: string;

  @ApiProperty({ example: '1920.00', description: "P2: the promotion's discount on them (before VAT)" })
  discountAmount!: string;

  @ApiProperty({ type: 'integer', example: 2, description: "P2: the promotion's redemptions on them" })
  redemptions!: number;
}

export class AgentPerformanceDto extends PromotionRefAgentDto {
  @ApiProperty({ format: 'uuid', example: IDS.promotion })
  promotionId!: string;

  @ApiProperty({ example: 'ลด 10% ลูกค้าใหม่' })
  promotionName!: string;

  @ApiProperty({ type: String, nullable: true, example: 'นายตัวแทน ทดสอบ' })
  agentName!: string | null;
}

export class AgentPerformanceQuery extends PageQuery {
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    example: '2026-11-01T00:00:00+07:00',
    description: 'First visit from',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    example: '2026-12-01T00:00:00+07:00',
    description: 'First visit before',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ example: 'AGT0042' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  agentCode?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  promotionId?: string;
}

export const REPORT_EXAMPLE: PromotionReportDto = {
  redemptions: 42,
  appliedRedemptions: 30,
  discountAmount: '12500.00',
  cappedAmount: '800.00',
  orderGroups: 40,
  grossAmount: '420000.00',
  customers: 38,
  uses: 42,
  views: 1250,
  saves: 64,
  refAgents: [
    {
      agentCode: 'AGT0042',
      visitors: 12,
      visits: 30,
      signups: 3,
      customers: 2,
      orderGroups: 2,
      grossAmount: '38400.00',
      discountAmount: '1920.00',
      redemptions: 2,
    },
  ],
  currency: 'THB',
};

export class CouponExportQuery {
  @ApiPropertyOptional({ format: 'uuid', example: IDS.batch, description: 'Only the codes of one batch' })
  @IsOptional()
  @IsUUID()
  batchId?: string;
}

export class CouponExportDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-00000000f11f' })
  fileId!: string;

  @ApiProperty({
    example: 'https://getpack-files.s3.example.com/…&X-Amz-Expires=300',
    description: 'Signed for 5 minutes',
  })
  url!: string;

  @ApiProperty({ type: 'integer', example: 500 })
  codes!: number;

  @ApiProperty({ format: 'date-time', example: '2026-11-01T10:05:00+07:00' })
  expiresAt!: string;
}

export class ReportQuery {
  @ApiPropertyOptional({ format: 'uuid', example: IDS.campaign })
  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @ApiPropertyOptional({ format: 'uuid', example: IDS.promotion })
  @IsOptional()
  @IsUUID()
  promotionId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    example: '2026-11-01T00:00:00+07:00',
    description: 'Reserved from (inclusive)',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    example: '2026-12-01T00:00:00+07:00',
    description: 'Reserved before',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AudienceEstimateQuery {
  @ApiPropertyOptional({
    example: '{"tiers":["silver","gold"]}',
    description: "The editor's unsaved audience as JSON; the saved one when absent",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  audience?: string;
}

export class AudienceEstimateDto {
  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 120,
    description: 'Active customers matching now, rounded to tens; null below 10 (k-anonymity)',
  })
  customers!: number | null;

  @ApiProperty({ example: true })
  rounded!: boolean;
}

export const AGENT_PERFORMANCE_EXAMPLE: AgentPerformanceDto = {
  ...REPORT_EXAMPLE.refAgents[0]!,
  promotionId: IDS.promotion,
  promotionName: 'ลด 10% ลูกค้าใหม่',
  agentName: 'นายตัวแทน ทดสอบ',
};
