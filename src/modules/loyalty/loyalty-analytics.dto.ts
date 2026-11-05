import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/** `admin.loyaltyAnalytics.get` (API-CHANGES-P2.md; PLAN §6; D-495, D-480, D-488). Points are integers, money strings. */

export class LoyaltyAnalyticsQuery {
  @ApiProperty({ example: '2026-01', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  from!: string;

  @ApiProperty({
    example: '2026-10',
    pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
    description: 'At most 24 months after `from`',
  })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  to!: string;
}

export class AnalyticsLiabilityDto {
  @ApiProperty({ type: 'integer', example: 182400 })
  outstandingPoints!: number;

  @ApiProperty({ example: '456000.00', description: 'Outstanding points at each lot’s point value (100 %)' })
  faceValue!: string;

  @ApiProperty({ example: '60', description: '`loyalty.expected_redemption_rate_pct` in force (D-480)' })
  expectedRedemptionRatePct!: string;

  @ApiProperty({ example: 'pending_cpa', description: 'The setting’s confirmation status' })
  rateConfirmation!: string;

  @ApiProperty({ example: '418' })
  rateSettingVersionId!: string;

  @ApiProperty({ example: '273600.00', description: 'faceValue × the expected redemption rate' })
  estimatedLiability!: string;

  @ApiProperty({ example: '270150.00', description: 'GL balance of account 2330, credit positive' })
  ledgerBalance2330!: string;

  @ApiProperty({ example: '3450.00', description: 'estimatedLiability − ledgerBalance2330' })
  difference!: string;
}

export class EarnedBySourceDto {
  @ApiProperty({ type: 'integer', example: 9800 })
  order!: number;

  @ApiProperty({
    type: 'integer',
    example: 2100,
    description: 'Sign-up, links, reviews, onboarding and P2 rewards',
  })
  activity!: number;

  @ApiProperty({ type: 'integer', example: 400 })
  referral!: number;

  @ApiProperty({ type: 'integer', example: 640, description: 'First-order, win-back and promotion bonuses' })
  bonus!: number;
}

export class AnalyticsMovementDto {
  @ApiProperty({ example: '2026-10' })
  month!: string;

  @ApiProperty({ type: 'integer', example: 176000 })
  openingPoints!: number;

  @ApiProperty({ type: EarnedBySourceDto })
  earned!: EarnedBySourceDto;

  @ApiProperty({ type: 'integer', example: 5200 })
  redeemed!: number;

  @ApiProperty({ type: 'integer', example: 80 })
  returned!: number;

  @ApiProperty({ type: 'integer', example: 300 })
  reversed!: number;

  @ApiProperty({ type: 'integer', example: 1120 })
  expired!: number;

  @ApiProperty({ type: 'integer', example: 0, description: 'Signed staff adjustments' })
  adjusted!: number;

  @ApiProperty({ type: 'integer', example: 182400 })
  closingPoints!: number;
}

export class AnalyticsBreakageDto {
  @ApiProperty({ type: 'integer', example: 12 })
  windowMonths!: number;

  @ApiProperty({ type: 'integer', example: 210000 })
  issuedPoints!: number;

  @ApiProperty({ type: 'integer', example: 80220 })
  expiredPoints!: number;

  @ApiProperty({ type: String, nullable: true, example: '38.20' })
  actualPct!: string | null;

  @ApiProperty({ example: '40.00', description: '100 − the expected redemption rate' })
  assumedPct!: string;

  @ApiProperty({ type: 'integer', example: 7 })
  monthsOfData!: number;

  @ApiProperty({
    example: false,
    description: 'True from `loyalty.analytics.breakageMinMonths` (12) months of data',
  })
  reliable!: boolean;
}

export class EarnSourceTotalDto {
  @ApiProperty({
    enum: ['order', 'activity', 'referral', 'bonus'],
    enumName: 'LoyaltyEarnSource',
    example: 'order',
  })
  source!: string;

  @ApiProperty({ type: 'integer', example: 98000 })
  earned!: number;
}

export class EarnByTierDto {
  @ApiProperty({ enum: ['member', 'silver', 'gold', 'platinum'], enumName: 'LoyaltyTier', example: 'gold' })
  tier!: string;

  @ApiProperty({ type: 'integer', example: 12 })
  members!: number;

  @ApiProperty({ type: 'integer', example: 31000 })
  earned!: number;

  @ApiProperty({ type: 'integer', example: 14000 })
  redeemed!: number;

  @ApiProperty({ type: String, nullable: true, example: '45.16', description: 'Null below 10 members' })
  redemptionPct!: string | null;
}

export class EarnVsRedeemDto {
  @ApiProperty({ type: [EarnSourceTotalDto] })
  bySource!: EarnSourceTotalDto[];

  @ApiProperty({ type: [EarnByTierDto] })
  byTier!: EarnByTierDto[];
}

export class RepeatOrderRateDto {
  @ApiProperty({ type: 'integer', example: 180 })
  windowDays!: number;

  @ApiProperty({ type: String, nullable: true, example: '42.10' })
  redeemersPct!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '18.30' })
  nonRedeemersPct!: string | null;

  @ApiProperty({ type: 'integer', example: 95 })
  redeemers!: number;

  @ApiProperty({ type: 'integer', example: 610 })
  nonRedeemers!: number;
}

export class ProgrammeConversionDto {
  @ApiProperty({
    enum: ['reorder_reminder', 'winback', 'quote_recovery', 'survey'],
    enumName: 'LoyaltyProgramme',
    example: 'reorder_reminder',
  })
  programme!: string;

  @ApiProperty({ type: 'integer', example: 140 })
  sent!: number;

  @ApiProperty({ type: 'integer', example: 37 })
  converted!: number;

  @ApiProperty({ type: String, nullable: true, example: '26.43', description: 'Null below 10 sent' })
  ratePct!: string | null;

  @ApiProperty({ type: 'integer', example: 7 })
  windowDays!: number;
}

export class AnalyticsRetentionDto {
  @ApiProperty({ type: RepeatOrderRateDto })
  repeatOrderRate!: RepeatOrderRateDto;

  @ApiProperty({ type: [ProgrammeConversionDto] })
  programmes!: ProgrammeConversionDto[];
}

export class LoyaltyAnalyticsDto {
  @ApiProperty({ example: '2026-01' })
  from!: string;

  @ApiProperty({ example: '2026-10' })
  to!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-04T10:00:00+07:00' })
  asOf!: string;

  @ApiProperty({ type: AnalyticsLiabilityDto })
  liability!: AnalyticsLiabilityDto;

  @ApiProperty({ type: [AnalyticsMovementDto] })
  movement!: AnalyticsMovementDto[];

  @ApiProperty({ type: AnalyticsBreakageDto })
  breakage!: AnalyticsBreakageDto;

  @ApiProperty({ type: EarnVsRedeemDto })
  earnVsRedeem!: EarnVsRedeemDto;

  @ApiProperty({ type: AnalyticsRetentionDto })
  retention!: AnalyticsRetentionDto;

  @ApiProperty({ example: 'THB' })
  currency!: string;
}

export const LOYALTY_ANALYTICS_EXAMPLE: LoyaltyAnalyticsDto = {
  from: '2026-01',
  to: '2026-10',
  asOf: '2026-11-04T10:00:00+07:00',
  liability: {
    outstandingPoints: 182400,
    faceValue: '456000.00',
    expectedRedemptionRatePct: '60',
    rateConfirmation: 'pending_cpa',
    rateSettingVersionId: '418',
    estimatedLiability: '273600.00',
    ledgerBalance2330: '270150.00',
    difference: '3450.00',
  },
  movement: [
    {
      month: '2026-10',
      openingPoints: 176000,
      earned: { order: 9800, activity: 2100, referral: 400, bonus: 640 },
      redeemed: 5200,
      returned: 80,
      reversed: 300,
      expired: 1120,
      adjusted: 0,
      closingPoints: 182400,
    },
  ],
  breakage: {
    windowMonths: 12,
    issuedPoints: 210000,
    expiredPoints: 80220,
    actualPct: '38.20',
    assumedPct: '40.00',
    monthsOfData: 7,
    reliable: false,
  },
  earnVsRedeem: {
    bySource: [
      { source: 'order', earned: 98000 },
      { source: 'activity', earned: 21000 },
      { source: 'referral', earned: 4000 },
      { source: 'bonus', earned: 6400 },
    ],
    byTier: [{ tier: 'gold', members: 12, earned: 31000, redeemed: 14000, redemptionPct: '45.16' }],
  },
  retention: {
    repeatOrderRate: {
      windowDays: 180,
      redeemersPct: '42.10',
      nonRedeemersPct: '18.30',
      redeemers: 95,
      nonRedeemers: 610,
    },
    programmes: [
      { programme: 'reorder_reminder', sent: 140, converted: 37, ratePct: '26.43', windowDays: 7 },
      { programme: 'winback', sent: 88, converted: 9, ratePct: '10.23', windowDays: 30 },
      { programme: 'quote_recovery', sent: 64, converted: 11, ratePct: '17.19', windowDays: 14 },
      { programme: 'survey', sent: 210, converted: 96, ratePct: '45.71', windowDays: 30 },
    ],
  },
  currency: 'THB',
};

// --- funding split per capacity deal (D-506) -------------------------------------------------------------------------

export class FundingAnalyticsQuery extends LoyaltyAnalyticsQuery {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage: number = 50;
}

export class DealFundingDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000f3001' })
  promotionId!: string;

  @ApiProperty({ example: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%' })
  name!: string;

  @ApiProperty({ example: 'กล่องลูกฟูก' })
  productTypeName!: string;

  @ApiProperty({ format: 'date', example: '2026-11-09' })
  weekStart!: string;

  @ApiProperty({
    type: 'integer',
    example: 31,
    description: 'Orders of the deal placed in the range, not cancelled',
  })
  orders!: number;

  @ApiProperty({ example: '38750.00' })
  discountTotal!: string;

  @ApiProperty({ example: '4320.00', description: 'Accrued + netted shares (refunded ones excluded)' })
  factoryShare!: string;

  @ApiProperty({ example: '34430.00', description: '`discountTotal − factoryShare`' })
  getpackShare!: string;

  @ApiProperty({ example: '960.00', description: 'Shares reversed before netting or refunded after it' })
  reversed!: string;

  @ApiProperty({ type: 'integer', example: 1 })
  factoryCount!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  offersAccepted!: number;
}

export class FundingTotalsDto {
  @ApiProperty({ example: '38750.00' })
  discountTotal!: string;

  @ApiProperty({ example: '4320.00' })
  factoryShare!: string;

  @ApiProperty({ example: '34430.00' })
  getpackShare!: string;
}

export class FundingMetaDto {
  @ApiProperty({ type: 'integer', example: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', example: 50 })
  perPage!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  total!: number;

  @ApiProperty({ type: FundingTotalsDto })
  totals!: FundingTotalsDto;
}

export class LoyaltyFundingDto {
  @ApiProperty({ type: DealFundingDto, isArray: true })
  data!: DealFundingDto[];

  @ApiProperty({ type: FundingMetaDto })
  meta!: FundingMetaDto;

  @ApiProperty({ format: 'date-time', example: '2026-11-22T09:15:00+07:00' })
  asOf!: string;

  @ApiProperty({ example: 'THB' })
  currency!: string;
}

export const FUNDING_ANALYTICS_EXAMPLE: LoyaltyFundingDto = {
  data: [
    {
      promotionId: '0192f3a0-7c1e-7d2a-9b1f-0000000f3001',
      name: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%',
      productTypeName: 'กล่องลูกฟูก',
      weekStart: '2026-11-09',
      orders: 31,
      discountTotal: '38750.00',
      factoryShare: '4320.00',
      getpackShare: '34430.00',
      reversed: '960.00',
      factoryCount: 1,
      offersAccepted: 1,
    },
  ],
  meta: {
    page: 1,
    perPage: 50,
    total: 1,
    totals: { discountTotal: '38750.00', factoryShare: '4320.00', getpackShare: '34430.00' },
  },
  asOf: '2026-11-22T09:15:00+07:00',
  currency: 'THB',
};
