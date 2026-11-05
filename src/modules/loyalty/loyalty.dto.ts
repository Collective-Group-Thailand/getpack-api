import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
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
  NotEquals,
} from 'class-validator';

/** Loyalty points and tiers (D-130…D-135). */

export const POINTS_ENTRY_TYPES = [
  'earn_order',
  'earn_signup',
  'earn_line_link',
  'earn_review',
  'earn_referral',
  'earn_bonus',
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
  'earn_review_photo',
  'earn_first_sample',
  'earn_survey',
  'earn_showcase_consent',
  'earn_data_refresh',
  'redeem',
  'redeem_reversal',
  'reversal_claim_refund',
  'expire',
  'adjust',
] as const;
export const POINTS_STATUSES = ['pending', 'available', 'expired', 'reversed'] as const;

export class ExpiringPointsDto {
  @ApiProperty({ type: 'integer', example: 20 })
  points!: number;

  @ApiProperty({ format: 'date-time', example: '2027-10-20T10:00:00+07:00' })
  expiresAt!: string;
}

export class BonusLotDto {
  @ApiProperty({ type: 'integer', example: 40 })
  points!: number;

  @ApiProperty({ enum: ['winback'], enumName: 'BonusLotReason', example: 'winback' })
  reason!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-04T23:59:59+07:00' })
  expiresAt!: string;
}

export class EntryMultipliersDto {
  @ApiProperty({ example: '1.25' })
  tier!: string;

  @ApiProperty({ example: '1.20' })
  paymentMethod!: string;

  @ApiProperty({ example: '1.50' })
  reorderCampaign!: string;

  @ApiProperty({ example: '1.00' })
  promotion!: string;

  @ApiProperty({ example: '1.00', description: 'Best admin campaign (D-499); 1.00 for entries before P3' })
  campaign!: string;

  @ApiProperty({ example: '1.00', description: 'Anniversary month (D-499)' })
  anniversary!: string;

  @ApiProperty({
    example: '1.00',
    description:
      'Early pay (D-499): known when the earning is credited, so 1.00 on `earn_order` and the preview; the extra points ' +
      'are an `earn_bonus` with `bonusReason: early_pay` whose multipliers carry it',
  })
  earlyPay!: string;

  @ApiProperty({
    example: '2.25',
    description:
      'tier × payment × reorder × promotion × campaign × anniversary × early pay, at most ×3.00 (D-495, D-499)',
  })
  combined!: string;

  @ApiProperty({ example: false })
  capped!: boolean;

  @ApiProperty({
    example: false,
    description:
      'D-507: campaign, anniversary, reorder campaign and promotion counted as 1.00 because the month’s programme ' +
      'budget was used up (staff wording only; false for entries before P4)',
  })
  budgetCapped!: boolean;
}

export class LoyaltySummaryDto {
  @ApiProperty({ enum: ['member', 'silver', 'gold', 'platinum'], enumName: 'LoyaltyTier', example: 'silver' })
  tier!: string;

  @ApiProperty({ example: '1.25', description: 'Earn multiplier of the tier (D-134)' })
  multiplier!: string;

  @ApiProperty({
    example: '62500.00',
    description: 'Spend of the last 12 months (before VAT, excluding shipping)',
  })
  spend12m!: string;

  @ApiProperty({
    enum: ['member', 'silver', 'gold', 'platinum'],
    enumName: 'LoyaltyTier',
    nullable: true,
    example: 'silver',
    description: 'The next tier up (D-134); null at the top tier',
  })
  nextTier!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '50000.00',
    description: '12-month spend the next tier needs',
  })
  nextTierMinSpend12m!: string | null;

  @ApiProperty({ example: '42.50', description: 'My 12-month spend as % of the next tier (100 at the top)' })
  nextTierProgressPct!: string;

  @ApiProperty({
    example:
      'นับยอดเมื่อคำสั่งซื้อเสร็จสิ้นหลังได้รับของ · ยอดก่อน VAT ไม่รวมค่าส่ง · ย้อนหลัง 12 เดือน · อัปเดตวันละครั้ง',
    description:
      'What `spend12m` counts, to show next to the tier progress (account Phase 0, D-134): completed orders ' +
      'only, before VAT, without shipping, the last 12 months, recalculated nightly',
  })
  spendBasisTh!: string;

  @ApiProperty({
    example:
      'Counts orders once completed after delivery · before VAT, without shipping · last 12 months · updated daily',
  })
  spendBasisEn!: string;

  @ApiProperty({
    example: '37372.73',
    description:
      'Paid orders not completed yet, on the same basis: what will count once they complete (explains a ' +
      '`spend12m` of 0 while an order is on its way or a claim is open)',
  })
  spendNotYetCounted!: string;

  @ApiProperty({ type: 'integer', example: 128, description: 'Points that can be redeemed now' })
  availablePoints!: number;

  @ApiProperty({
    type: 'integer',
    example: 25,
    description: 'Earned on completed orders, credited after the claim window (D-132)',
  })
  pendingPoints!: number;

  @ApiProperty({ example: '2.50', description: 'THB per point (D-131)' })
  pointValue!: string;

  @ApiProperty({ example: '320.00' })
  availableValue!: string;

  @ApiProperty({
    type: [ExpiringPointsDto],
    description: 'Points expiring within the reminder window (30 days)',
  })
  expiringSoon!: ExpiringPointsDto[];

  @ApiProperty({
    type: [BonusLotDto],
    description: 'Win-back bonus lots still open (D-493: 40 points, 30 days), soonest expiry first',
  })
  bonusLots!: BonusLotDto[];

  @ApiProperty({
    type: 'integer',
    example: 1,
    description: 'My active points campaigns (reorder bonus, D-492)',
  })
  activeCampaigns!: number;

  @ApiProperty({ example: 'THB' })
  currency!: string;

  @ApiProperty({ type: () => [LoyaltyPerkDto], description: 'Perks of my tier (D-500)' })
  perks!: LoyaltyPerkDto[];

  @ApiProperty({
    type: [String],
    example: ['free_shipping_every_order', 'priority_support'],
    description: 'Perk codes of the next tier (D-500); empty at the top tier',
  })
  nextTierPerks!: string[];

  @ApiProperty({
    type: () => [ActiveMultiplierDto],
    description: 'Informational: the web never multiplies (the preview carries the numbers, D-499)',
  })
  activeMultipliers!: ActiveMultiplierDto[];

  @ApiProperty({ example: '3.00', description: 'The combined cap over every factor (D-495)' })
  maxCombinedMultiplier!: string;

  @ApiProperty({
    type: 'integer',
    example: 11,
    description: 'Bangkok calendar month of my anniversary (D-499)',
  })
  anniversaryMonth!: number;

  @ApiProperty({
    type: 'integer',
    example: 2,
    description: 'Reward coupons I hold, unused and valid (D-498)',
  })
  rewardCoupons!: number;
}

export class LoyaltyPerkDto {
  @ApiProperty({
    enum: [
      'quarterly_free_shipping',
      'free_shipping_every_order',
      'priority_support',
      'quarterly_free_rush',
      'priority_production_slot',
    ],
    enumName: 'LoyaltyPerkCode',
    example: 'quarterly_free_rush',
    description: 'Customer copy of `priority_production_slot`: "คิวผลิตลำดับพิเศษ" (no date promise)',
  })
  code!: string;

  @ApiProperty({
    enum: ['active', 'granted', 'used', 'next_quarter'],
    enumName: 'LoyaltyPerkStatus',
    example: 'granted',
  })
  status!: string;

  @ApiProperty({ type: String, nullable: true, example: '2026-Q4', description: 'Quarterly perks' })
  period!: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: '0192f3a0-7c1e-7d2a-9b1f-0000000e1002',
  })
  redemptionId!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2027-01-31T23:59:59+07:00' })
  couponExpiresAt!: string | null;
}

export class ActiveMultiplierDto {
  @ApiProperty({
    enum: ['tier', 'anniversary', 'campaign', 'reorder'],
    enumName: 'ActiveMultiplierSource',
    example: 'anniversary',
  })
  source!: string;

  @ApiProperty({ example: '2.00' })
  multiplier!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'สะสมแต้มกล่องลูกฟูก',
    description: 'Campaigns',
  })
  name?: string | null;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-11-30',
    description: 'Anniversary month: its last day',
  })
  endsOn?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    example: '2026-11-30T23:59:59+07:00',
    description: 'Campaigns',
  })
  endsAt?: string;
}

export const SUMMARY_EXAMPLE: LoyaltySummaryDto = {
  tier: 'silver',
  multiplier: '1.25',
  spend12m: '62500.00',
  nextTier: 'silver',
  nextTierMinSpend12m: '50000.00',
  nextTierProgressPct: '42.50',
  spendBasisTh:
    'นับยอดเมื่อคำสั่งซื้อเสร็จสิ้นหลังได้รับของ · ยอดก่อน VAT ไม่รวมค่าส่ง · ย้อนหลัง 12 เดือน · อัปเดตวันละครั้ง',
  spendBasisEn:
    'Counts orders once completed after delivery · before VAT, without shipping · last 12 months · updated daily',
  spendNotYetCounted: '0.00',
  availablePoints: 128,
  pendingPoints: 25,
  pointValue: '2.50',
  availableValue: '320.00',
  expiringSoon: [{ points: 20, expiresAt: '2027-10-20T10:00:00+07:00' }],
  bonusLots: [{ points: 40, reason: 'winback', expiresAt: '2026-12-04T23:59:59+07:00' }],
  activeCampaigns: 1,
  currency: 'THB',
  perks: [
    {
      code: 'quarterly_free_shipping',
      status: 'granted',
      period: '2026-Q4',
      redemptionId: '0192f3a0-7c1e-7d2a-9b1f-0000000e1002',
      couponExpiresAt: '2026-12-31T23:59:59+07:00',
    },
  ],
  nextTierPerks: ['free_shipping_every_order', 'priority_support'],
  activeMultipliers: [
    { source: 'tier', multiplier: '1.25' },
    {
      source: 'campaign',
      multiplier: '1.50',
      name: 'สะสมแต้มกล่องลูกฟูก',
      endsAt: '2026-11-30T23:59:59+07:00',
    },
  ],
  maxCombinedMultiplier: '3.00',
  anniversaryMonth: 11,
  rewardCoupons: 2,
};

export class PointsEntryDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000b0001' })
  id!: string;

  @ApiProperty({ enum: POINTS_ENTRY_TYPES, enumName: 'PointsEntryType', example: 'earn_order' })
  entryType!: string;

  @ApiProperty({
    type: 'integer',
    example: 25,
    description: 'Signed: earnings positive, redemptions and expiry negative',
  })
  points!: number;

  @ApiProperty({ example: '62.50' })
  bahtValue!: string;

  @ApiProperty({ enum: POINTS_STATUSES, enumName: 'PointsStatus', example: 'pending' })
  status!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-10-28T10:00:00+07:00' })
  availableAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  expiresAt!: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: null,
    description: 'Link to the order page',
  })
  orderId!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'OR-2610-0001' })
  orderCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'OG-2610-0001' })
  groupCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Reason of a staff adjustment' })
  reason!: string | null;

  @ApiProperty({
    enum: ['first_order', 'winback', 'promotion', 'early_pay'],
    enumName: 'PointsBonusReason',
    nullable: true,
    example: null,
    description: 'Why an `earn_bonus` was given (D-493, D-494); null for every other entry',
  })
  bonusReason!: string | null;

  @ApiProperty({
    type: EntryMultipliersDto,
    nullable: true,
    description:
      'The D-495 multipliers of an `earn_order`; null for every other entry and for earlier orders',
  })
  multipliers!: EntryMultipliersDto | null;

  @ApiProperty({
    type: () => EntryRewardDto,
    nullable: true,
    description: 'A `redeem` / `redeem_reversal` of the reward catalogue (D-498); null otherwise',
  })
  reward!: EntryRewardDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-10-21T10:00:00+07:00' })
  createdAt!: string;
}

export class CompanyClaimRefDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c0001' })
  companyId!: string;

  @ApiProperty({ example: 'บริษัท ตัวอย่าง จำกัด' })
  legalName!: string;
}

/** Staff only (`admin.loyalty.ledger`): which verified company a one-off reward was claimed for (D-508). */
export class AdminPointsEntryDto extends PointsEntryDto {
  @ApiProperty({
    type: CompanyClaimRefDto,
    nullable: true,
    description:
      'D-508 the verified company this one-off reward counts for; null otherwise. Never on a store response',
  })
  companyClaim!: CompanyClaimRefDto | null;
}

export class EntryRewardDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000e1001' })
  redemptionId!: string;

  @ApiProperty({ example: 'free_shipping' })
  code!: string;

  @ApiProperty({ example: 'ส่งฟรี 1 คำสั่งซื้อ', description: 'Thai name' })
  name!: string;
}

export const ENTRY_EXAMPLE: PointsEntryDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000b0001',
  entryType: 'earn_order',
  points: 25,
  bahtValue: '62.50',
  status: 'pending',
  availableAt: '2026-10-28T10:00:00+07:00',
  expiresAt: null,
  orderId: '0192f3a0-7c1e-7d2a-9b1f-0000000d0002',
  orderCode: 'OR-2610-0001',
  groupCode: 'OG-2610-0001',
  reason: null,
  bonusReason: null,
  multipliers: {
    tier: '1.25',
    paymentMethod: '1.20',
    reorderCampaign: '1.50',
    promotion: '1.00',
    campaign: '1.00',
    anniversary: '1.00',
    earlyPay: '1.00',
    combined: '2.25',
    capped: false,
    budgetCapped: false,
  },
  reward: null,
  createdAt: '2026-10-21T10:00:00+07:00',
};

// --- reviews (D-135) ------------------------------------------------------------------------------------

export class SubmitReviewDto {
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 5, example: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'กล่องสวย ส่งตรงเวลา', maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string | null;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: 4,
    example: ['0192f3a0-7c1e-7d2a-9b1f-0000000f0301'],
    description:
      'Up to 4 photos uploaded first through presign/complete (purpose `image`, mine, metadata stripped — else 422 ' +
      '`file_not_ready` at `photoFileIds[i]`); the first earns the photo reward once (D-490)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  photoFileIds?: string[];
}

export class AddReviewPhotosDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: 4,
    example: ['0192f3a0-7c1e-7d2a-9b1f-0000000f0302'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  photoFileIds!: string[];
}

export class ReviewPhotoDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000f0301' })
  id!: string;

  @ApiProperty({
    example: '/v1/store/catalog/images/0192f3a0-7c1e-7d2a-9b1f-0000000f0301',
    description: 'Served only while the review is published',
  })
  url!: string;
}

export class ReviewDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000b0010' })
  id!: string;

  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000b0011' })
  orderId!: string;

  @ApiProperty({ example: 'OR-2610-0001' })
  orderCode!: string;

  @ApiProperty({ type: 'integer', example: 5 })
  rating!: number;

  @ApiProperty({ type: String, nullable: true, example: 'กล่องสวย ส่งตรงเวลา' })
  comment!: string | null;

  @ApiProperty({ enum: ['pending', 'published', 'hidden'], enumName: 'ReviewStatus', example: 'published' })
  status!: string;

  @ApiProperty({
    type: 'integer',
    example: 20,
    description:
      'Points the review earned: review + photo reward (D-490: THB 25 each = 10 points); what was written when the ' +
      'D-476 cap refused one',
  })
  rewardPoints!: number;

  @ApiProperty({ type: 'integer', example: 10, description: 'Of which the photo reward (0 without one)' })
  photoRewardPoints!: number;

  @ApiProperty({ type: [ReviewPhotoDto], description: 'Up to 4 (D-490)' })
  photos!: ReviewPhotoDto[];

  @ApiProperty({ example: 'folding_carton', description: 'The product type reviewed (D-202)' })
  productTypeCode!: string;

  @ApiProperty({ type: () => ReviewReplyDto, nullable: true, description: 'getpack’s reply (D-265)' })
  reply!: ReviewReplyDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-10-25T10:00:00+07:00' })
  createdAt!: string;
}

export class ReviewReplyDto {
  @ApiProperty({ example: 'ขอบคุณที่ไว้วางใจ getpack ครับ' })
  body!: string;

  @ApiProperty({ format: 'date-time', example: '2026-10-26T10:00:00+07:00' })
  repliedAt!: string;
}

export class ReplyReviewDto {
  @ApiProperty({ example: 'ขอบคุณที่ไว้วางใจ getpack ครับ', minLength: 2, maxLength: 2000 })
  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  body!: string;
}

/** What the public sees (D-202, D-265): no order, no customer beyond an abbreviated name. */
export class PublicReviewDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000b0010' })
  id!: string;

  @ApiProperty({ type: 'integer', example: 5 })
  rating!: number;

  @ApiProperty({ type: String, nullable: true, example: 'กล่องสวย ส่งตรงเวลา' })
  comment!: string | null;

  @ApiProperty({ example: 'สมหญิง ท.', description: 'First name and the initial of the last name' })
  reviewerName!: string;

  @ApiProperty({ example: 'folding_carton' })
  productTypeCode!: string;

  @ApiProperty({ example: 'กล่องกระดาษพับ' })
  productTypeNameTh!: string;

  @ApiProperty({ example: 'Folding carton' })
  productTypeNameEn!: string;

  @ApiProperty({ type: ReviewReplyDto, nullable: true })
  reply!: ReviewReplyDto | null;

  @ApiProperty({
    type: [ReviewPhotoDto],
    description: 'Scrubbed photos of the published review (D-490, D-442)',
  })
  photos!: ReviewPhotoDto[];

  @ApiProperty({ format: 'date-time', example: '2026-10-25T10:00:00+07:00' })
  createdAt!: string;
}

export class ReviewRatingCountDto {
  @ApiProperty({ type: 'integer', example: 5 })
  rating!: number;

  @ApiProperty({ type: 'integer', example: 12 })
  count!: number;
}

export class ReviewTypeSummaryDto {
  @ApiProperty({ example: 'folding_carton' })
  productTypeCode!: string;

  @ApiProperty({ type: 'integer', example: 12 })
  count!: number;

  @ApiProperty({ type: String, nullable: true, example: '4.75' })
  averageRating!: string | null;
}

export class ReviewSummaryDto {
  @ApiProperty({ type: 'integer', example: 15 })
  count!: number;

  @ApiProperty({ type: String, nullable: true, example: '4.60', description: 'Null without reviews' })
  averageRating!: string | null;

  @ApiProperty({ type: [ReviewRatingCountDto] })
  distribution!: ReviewRatingCountDto[];

  @ApiProperty({ type: [ReviewTypeSummaryDto] })
  byProductType!: ReviewTypeSummaryDto[];
}

export class PublicReviewQuery extends PageQuery {
  @ApiPropertyOptional({ example: 'folding_carton', pattern: '^[a-z][a-z0-9_]*$' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9_]*$/)
  productTypeCode?: string;
}

export class AdminReviewDto extends ReviewDto {
  @ApiProperty({ type: UserRefDto })
  customer!: UserRefDto;
}

export const REVIEW_EXAMPLE: ReviewDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000b0010',
  orderId: '0192f3a0-7c1e-7d2a-9b1f-0000000b0011',
  orderCode: 'OR-2610-0001',
  rating: 5,
  comment: 'กล่องสวย ส่งตรงเวลา',
  status: 'published',
  rewardPoints: 20,
  photoRewardPoints: 10,
  photos: [
    {
      id: '0192f3a0-7c1e-7d2a-9b1f-0000000f0301',
      url: '/v1/store/catalog/images/0192f3a0-7c1e-7d2a-9b1f-0000000f0301',
    },
  ],
  productTypeCode: 'folding_carton',
  reply: null,
  createdAt: '2026-10-25T10:00:00+07:00',
};

export const PUBLIC_REVIEW_EXAMPLE: PublicReviewDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000b0010',
  rating: 5,
  comment: 'กล่องสวย ส่งตรงเวลา',
  reviewerName: 'สมหญิง ท.',
  productTypeCode: 'folding_carton',
  productTypeNameTh: 'กล่องกระดาษพับ',
  productTypeNameEn: 'Folding carton',
  reply: { body: 'ขอบคุณที่ไว้วางใจ getpack ครับ', repliedAt: '2026-10-26T10:00:00+07:00' },
  photos: [
    {
      id: '0192f3a0-7c1e-7d2a-9b1f-0000000f0301',
      url: '/v1/store/catalog/images/0192f3a0-7c1e-7d2a-9b1f-0000000f0301',
    },
  ],
  createdAt: '2026-10-25T10:00:00+07:00',
};

export const REVIEW_SUMMARY_EXAMPLE: ReviewSummaryDto = {
  count: 15,
  averageRating: '4.60',
  distribution: [
    { rating: 1, count: 0 },
    { rating: 2, count: 0 },
    { rating: 3, count: 1 },
    { rating: 4, count: 4 },
    { rating: 5, count: 10 },
  ],
  byProductType: [{ productTypeCode: 'folding_carton', count: 15, averageRating: '4.60' }],
};

export const ADMIN_REVIEW_EXAMPLE: AdminReviewDto = {
  ...REVIEW_EXAMPLE,
  customer: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0009', displayName: 'สมหญิง ทดสอบ' },
};

export class ReviewListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['pending', 'published', 'hidden'], enumName: 'ReviewStatus' })
  @IsOptional()
  @IsIn(['pending', 'published', 'hidden'])
  status?: 'pending' | 'published' | 'hidden';
}

// --- staff adjustments ----------------------------------------------------------------------------------

export class AdjustPointsDto {
  @ApiProperty({
    type: 'integer',
    example: 40,
    description: 'Points to add (positive) or remove (negative), never 0',
  })
  @Type(() => Number)
  @IsInt()
  @Min(-1_000_000)
  @Max(1_000_000)
  @NotEquals(0)
  points!: number;

  @ApiProperty({ example: 'ชดเชยงานล่าช้า', maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class LedgerQuery extends PageQuery {
  @ApiPropertyOptional({ enum: POINTS_ENTRY_TYPES, enumName: 'PointsEntryType', example: 'earn_order' })
  @IsOptional()
  @IsIn(POINTS_ENTRY_TYPES)
  entryType?: (typeof POINTS_ENTRY_TYPES)[number];
}
