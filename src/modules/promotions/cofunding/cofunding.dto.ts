import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { CONTRIBUTION_STATUSES, OFFER_STATUSES, REVERSE_REASONS, SHARE_MODES } from './cofunding';

/** Factory co-funding of capacity deals (API-CHANGES-P4.md "Co-funding"; D-506). Admin and partner only. */

const OFFER_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000f7001';
const PROMOTION_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000f3001';
const FACTORY = { id: '0192f3a0-7c1e-7d2a-9b1f-000000000f01', name: 'โรงงาน ตัวอย่าง' };
const MONEY = /^\d{1,12}\.\d{2}$/;
const PCT = /^\d{1,3}(\.\d{1,2})?$/;

export class FactoryNameRefDto {
  @ApiProperty({ format: 'uuid', example: FACTORY.id })
  id!: string;

  @ApiProperty({ example: FACTORY.name, minLength: 1, description: 'Trade name, else legal name' })
  name!: string;
}

class OfferBaseDto {
  @ApiProperty({ format: 'uuid', example: OFFER_ID })
  id!: string;

  @ApiProperty({ format: 'uuid', example: PROMOTION_ID })
  promotionId!: string;

  @ApiProperty({ type: FactoryNameRefDto })
  factory!: FactoryNameRefDto;

  @ApiProperty({ enum: SHARE_MODES, enumName: 'CofundingShareMode', example: 'pct_of_discount' })
  mode!: string;

  @ApiProperty({ type: String, nullable: true, example: '40.00', description: 'Set for `pct_of_discount`' })
  sharePct!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Set for `fixed_per_order`' })
  fixedAmount!: string | null;

  @ApiProperty({ example: '20000.00' })
  capAmount!: string;

  @ApiProperty({
    example: '40 % ของส่วนลดดีล สูงสุด ฿20,000',
    description: 'The terms in Thai; show it as is',
  })
  termsText!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-09T00:00:00+07:00' })
  validFrom!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-15T23:59:59+07:00' })
  validTo!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-07T23:59:59+07:00' })
  respondBy!: string;

  @ApiProperty({ enum: OFFER_STATUSES, enumName: 'CofundingOfferStatus', example: 'accepted' })
  status!: string;

  @ApiProperty({ example: '4320.00' })
  accruedAmount!: string;

  @ApiProperty({ example: '15680.00' })
  capRemaining!: string;

  @ApiProperty({ example: false })
  capReached!: boolean;

  @ApiProperty({ type: 'integer', example: 9, description: 'Orders with a live (accrued or netted) share' })
  ordersCount!: number;

  @ApiProperty({ type: String, nullable: true, example: 'ช่วงโรงงานว่างสัปดาห์ที่ 2 ของเดือน' })
  note!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-04T08:00:00+07:00' })
  proposedAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-05T10:12:00+07:00' })
  answeredAt!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  declineReason!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  withdrawReason!: string | null;
}

export class CofundingOfferDto extends OfferBaseDto {
  @ApiProperty({ type: UserRefDto })
  proposedBy!: UserRefDto;

  @ApiProperty({ type: UserRefDto, nullable: true })
  answeredBy!: UserRefDto | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  withdrawnAt!: string | null;

  @ApiProperty({ type: 'integer', example: 3 })
  rowVersion!: number;
}

export class CofundingDealDto {
  @ApiProperty({ example: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%' })
  name!: string;

  @ApiProperty({ example: 'corrugated' })
  productTypeCode!: string;

  @ApiProperty({ example: 'กล่องลูกฟูก' })
  productTypeName!: string;

  @ApiProperty({ format: 'date', example: '2026-11-09' })
  weekStart!: string;

  @ApiProperty({ example: '5' })
  discountPct!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-09T00:00:00+07:00' })
  startsAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-15T23:59:59+07:00' })
  endsAt!: string | null;

  @ApiProperty({ example: 'active', description: 'The deal’s live status' })
  status!: string;
}

export class CofundingOfferPartnerDto extends OfferBaseDto {
  @ApiProperty({ type: CofundingDealDto })
  deal!: CofundingDealDto;

  @ApiProperty({
    enum: ['accept', 'decline'],
    enumName: 'CofundingOfferAction',
    isArray: true,
    example: ['accept', 'decline'],
    description: 'Empty unless proposed, before `respondBy` and I hold `factory_cofunding.decide`',
  })
  nextActions!: string[];
}

export class CofundingOrderDto {
  @ApiProperty({ example: 'GP-2611-00123' })
  orderCode!: string;

  @ApiProperty({ example: 'JB-26-00456' })
  jobNumber!: string;

  @ApiProperty({ example: '1200.00' })
  discountAmount!: string;

  @ApiProperty({ example: '480.00' })
  shareAmount!: string;

  @ApiProperty({ enum: CONTRIBUTION_STATUSES, enumName: 'CofundingContributionStatus', example: 'netted' })
  status!: string;

  @ApiProperty({ type: String, nullable: true, example: 'BS-26-00088' })
  billingStatementNumber!: string | null;

  @ApiProperty({ example: false })
  capped!: boolean;
}

export class CofundingOfferPartnerDetailDto extends CofundingOfferPartnerDto {
  @ApiProperty({
    type: CofundingOrderDto,
    isArray: true,
    description: 'The latest 50 shares; no customer data',
  })
  orders!: CofundingOrderDto[];
}

const OFFER_BASE = {
  id: OFFER_ID,
  promotionId: PROMOTION_ID,
  factory: FACTORY,
  mode: 'pct_of_discount',
  sharePct: '40.00',
  fixedAmount: null,
  capAmount: '20000.00',
  termsText: '40 % ของส่วนลดดีล สูงสุด ฿20,000',
  validFrom: '2026-11-09T00:00:00+07:00',
  validTo: '2026-11-15T23:59:59+07:00',
  respondBy: '2026-11-07T23:59:59+07:00',
  status: 'accepted',
  accruedAmount: '4320.00',
  capRemaining: '15680.00',
  capReached: false,
  ordersCount: 9,
  note: 'ช่วงโรงงานว่างสัปดาห์ที่ 2 ของเดือน',
  proposedAt: '2026-11-04T08:00:00+07:00',
  answeredAt: '2026-11-05T10:12:00+07:00',
  declineReason: null,
  withdrawReason: null,
};
export const OFFER_EXAMPLE: CofundingOfferDto = {
  ...OFFER_BASE,
  proposedBy: { id: '0192f3a0-7c1e-7d2a-9b1f-000000000a01', displayName: 'มาลี ส.' },
  answeredBy: { id: '0192f3a0-7c1e-7d2a-9b1f-000000000a31', displayName: 'คุณวิชัย' },
  withdrawnAt: null,
  rowVersion: 3,
};
export const PARTNER_OFFER_EXAMPLE: CofundingOfferPartnerDto = {
  ...OFFER_BASE,
  status: 'proposed',
  answeredAt: null,
  deal: {
    name: 'สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%',
    productTypeCode: 'corrugated',
    productTypeName: 'กล่องลูกฟูก',
    weekStart: '2026-11-09',
    discountPct: '5',
    startsAt: '2026-11-09T00:00:00+07:00',
    endsAt: '2026-11-15T23:59:59+07:00',
    status: 'active',
  },
  nextActions: ['accept', 'decline'],
};
export const PARTNER_OFFER_DETAIL_EXAMPLE: CofundingOfferPartnerDetailDto = {
  ...PARTNER_OFFER_EXAMPLE,
  orders: [
    {
      orderCode: 'GP-2611-00123',
      jobNumber: 'JB-26-00456',
      discountAmount: '1200.00',
      shareAmount: '480.00',
      status: 'netted',
      billingStatementNumber: 'BS-26-00088',
      capped: false,
    },
  ],
};

export class CofundingCandidateDto {
  @ApiProperty({ format: 'uuid', example: FACTORY.id })
  factoryId!: string;

  @ApiProperty({ example: FACTORY.name })
  name!: string;

  @ApiProperty({ example: false, description: 'A proposed or accepted offer for this deal exists' })
  hasLiveOffer!: boolean;
}

export class OfferListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: OFFER_STATUSES, enumName: 'CofundingOfferStatus' })
  @IsOptional()
  @IsIn(OFFER_STATUSES)
  status?: (typeof OFFER_STATUSES)[number];
}

export class PartnerOfferListQuery extends OfferListQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'One of my factories' })
  @IsOptional()
  @IsUUID()
  factoryId?: string;
}

export class CreateCofundingOfferDto {
  @ApiProperty({
    format: 'uuid',
    example: FACTORY.id,
    description: 'From `admin.cofundingOffers.candidates`',
  })
  @IsUUID()
  factoryId!: string;

  @ApiProperty({ enum: SHARE_MODES, enumName: 'CofundingShareMode', example: 'pct_of_discount' })
  @IsIn(SHARE_MODES)
  mode!: (typeof SHARE_MODES)[number];

  @ApiPropertyOptional({ type: String, nullable: true, example: '40.00', description: '1–100, 2 decimals' })
  @ValidateIf((o: CreateCofundingOfferDto) => o.sharePct !== null && o.sharePct !== undefined)
  @Matches(PCT)
  sharePct?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: null,
    description: '1 to `maxFixedPerOrder`',
  })
  @ValidateIf((o: CreateCofundingOfferDto) => o.fixedAmount !== null && o.fixedAmount !== undefined)
  @Matches(MONEY)
  fixedAmount?: string | null;

  @ApiProperty({ example: '20000.00', description: '1 to `maxCapAmount`' })
  @Matches(MONEY)
  capAmount!: string;

  @ApiProperty({
    format: 'date-time',
    example: '2026-11-09T00:00:00+07:00',
    description: 'Inside the deal window',
  })
  @IsDateString()
  validFrom!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-15T23:59:59+07:00' })
  @IsDateString()
  validTo!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-11-07T23:59:59+07:00',
    description: 'At most `validTo`; default now + `offerResponseDays`',
  })
  @IsOptional()
  @IsDateString()
  respondBy?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'ช่วงโรงงานว่างสัปดาห์ที่ 2 ของเดือน',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class WithdrawOfferDto {
  @ApiProperty({ example: 'ดีลถูกยกเลิก ไม่ต้องร่วมสนับสนุน', minLength: 10, maxLength: 800 })
  @IsString()
  @MinLength(10)
  @MaxLength(800)
  reason!: string;
}

export class DeclineOfferDto {
  @ApiProperty({ example: 'ช่วงนี้ต้นทุนวัตถุดิบสูง ขอไม่ร่วมรอบนี้', minLength: 5, maxLength: 500 })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CofundingContributionDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000f8001' })
  id!: string;

  @ApiProperty({ format: 'uuid', example: OFFER_ID })
  offerId!: string;

  @ApiProperty({ format: 'uuid', example: PROMOTION_ID })
  promotionId!: string;

  @ApiProperty({ type: FactoryNameRefDto })
  factory!: FactoryNameRefDto;

  @ApiProperty({ example: 'GP-2611-00123' })
  orderCode!: string;

  @ApiProperty({ example: 'JB-26-00456' })
  jobNumber!: string;

  @ApiProperty({ example: '1200.00' })
  discountAmount!: string;

  @ApiProperty({ example: '480.00' })
  shareAmount!: string;

  @ApiProperty({ example: false })
  capped!: boolean;

  @ApiProperty({ enum: CONTRIBUTION_STATUSES, enumName: 'CofundingContributionStatus', example: 'netted' })
  status!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-10T11:00:00+07:00' })
  accruedAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-18T16:40:00+07:00' })
  nettedAt!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'BS-26-00088' })
  billingStatementNumber!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  reversedAt!: string | null;

  @ApiProperty({
    enum: REVERSE_REASONS,
    enumName: 'CofundingReverseReason',
    nullable: true,
    example: null,
  })
  reverseReason!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  refundedAt!: string | null;
}

export const CONTRIBUTION_EXAMPLE: CofundingContributionDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000f8001',
  offerId: OFFER_ID,
  promotionId: PROMOTION_ID,
  factory: FACTORY,
  orderCode: 'GP-2611-00123',
  jobNumber: 'JB-26-00456',
  discountAmount: '1200.00',
  shareAmount: '480.00',
  capped: false,
  status: 'netted',
  accruedAt: '2026-11-10T11:00:00+07:00',
  nettedAt: '2026-11-18T16:40:00+07:00',
  billingStatementNumber: 'BS-26-00088',
  reversedAt: null,
  reverseReason: null,
  refundedAt: null,
};

export class ContributionListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  promotionId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  offerId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  factoryId?: string;

  @ApiPropertyOptional({ enum: CONTRIBUTION_STATUSES, enumName: 'CofundingContributionStatus' })
  @IsOptional()
  @IsIn(CONTRIBUTION_STATUSES)
  status?: (typeof CONTRIBUTION_STATUSES)[number];

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-11-01',
    description: 'Accrued on or after (Bangkok day)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-11-30',
    description: 'Accrued on or before (Bangkok day)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

// --- the funding block of a capacity deal ------------------------------------------------------------------------

export class FundingOfferDto {
  @ApiProperty({ format: 'uuid', example: OFFER_ID })
  offerId!: string;

  @ApiProperty({ example: FACTORY.name })
  factoryName!: string;

  @ApiProperty({ enum: OFFER_STATUSES, enumName: 'CofundingOfferStatus', example: 'accepted' })
  status!: string;

  @ApiProperty({ example: '40 % ของส่วนลดดีล สูงสุด ฿20,000' })
  termsText!: string;

  @ApiProperty({ example: '20000.00' })
  capAmount!: string;

  @ApiProperty({ example: '4320.00' })
  accruedAmount!: string;
}

export class CapacityDealFundingDto {
  @ApiProperty({ enum: ['getpack'], enumName: 'CofundingDefaultFunder', example: 'getpack' })
  defaultFunder!: string;

  @ApiProperty({ type: FundingOfferDto, isArray: true })
  offers!: FundingOfferDto[];

  @ApiProperty({ type: 'integer', example: 1 })
  acceptedCount!: number;

  @ApiProperty({ example: '4320.00' })
  factoryShareSoFar!: string;
}

export const FUNDING_EXAMPLE: CapacityDealFundingDto = {
  defaultFunder: 'getpack',
  offers: [
    {
      offerId: OFFER_ID,
      factoryName: FACTORY.name,
      status: 'accepted',
      termsText: '40 % ของส่วนลดดีล สูงสุด ฿20,000',
      capAmount: '20000.00',
      accruedAmount: '4320.00',
    },
  ],
  acceptedCount: 1,
  factoryShareSoFar: '4320.00',
};
