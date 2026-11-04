import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';

import { BENEFIT_KINDS, DEAL_TABS, MY_STATUSES, NOT_ELIGIBLE_REASONS } from './deals';

/** The deals surface (P1.5, API-CHANGES-P15.md): public deal cards, the deal page, save, held codes for the cart. */

const DEAL_ID = '0192f3a0-7c1e-7d2a-9b1f-0000000d1501';

export class DealListQuery {
  @ApiPropertyOptional({ enum: DEAL_TABS, enumName: 'DealTab', example: 'all', default: 'all' })
  @IsOptional()
  @IsIn(DEAL_TABS)
  tab?: (typeof DEAL_TABS)[number];

  @ApiPropertyOptional({
    example: 'corrugated_rsc',
    description: 'Only deals that concern this product type (PDP badge)',
  })
  @IsOptional()
  @Matches(/^[a-z][a-z0-9_]*$/)
  productTypeCode?: string;

  @ApiPropertyOptional({
    example: 'AGT0042',
    description:
      "A sales agent's code from a share link: recorded as the visitor's attribution and echoed in `shareUrl`",
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{6,12}$/)
  ref?: string;
}

export class DealRefQuery {
  @ApiPropertyOptional({ example: 'AGT0042', description: "A sales agent's code from a share link" })
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{6,12}$/)
  ref?: string;
}

export class DealBenefitDto {
  @ApiProperty({ enum: BENEFIT_KINDS, enumName: 'DealBenefitKind', example: 'percent' })
  kind!: (typeof BENEFIT_KINDS)[number];

  @ApiProperty({
    type: String,
    nullable: true,
    example: '10',
    description: 'Percent, baht amount (decimal string), multiplier or perk value; null for free shipping',
  })
  value!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '1500.00' })
  maxDiscount!: string | null;

  @ApiProperty({ example: 'ลด 10% สูงสุด ฿1,500' })
  summary!: string;
}

export class DealConditionDto {
  @ApiProperty({ example: 'ขั้นต่ำ' })
  label!: string;

  @ApiProperty({ example: '1,000 ชิ้น' })
  value!: string;
}

export class DealFaqDto {
  @ApiProperty({ example: 'ใช้โค้ดนี้อย่างไร' })
  q!: string;

  @ApiProperty({ example: 'เก็บโค้ดไว้ในบัญชี แล้วเลือกใช้ในตะกร้าก่อนชำระเงิน' })
  a!: string;
}

/** A public deal card (D-481: no countdown, no factory, getpack's own promises only). */
export class DealDto {
  @ApiProperty({ format: 'uuid', example: DEAL_ID })
  id!: string;

  @ApiProperty({ example: 'box10-corrugated' })
  slug!: string;

  @ApiProperty({ example: true })
  featured!: boolean;

  @ApiProperty({ example: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%' })
  headline!: string;

  @ApiProperty({ type: String, nullable: true, example: 'เฉพาะกล่องลูกฟูกฝาชน' })
  subline!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'ดีลเด่น' })
  badge!: string | null;

  @ApiProperty({ type: DealBenefitDto })
  benefit!: DealBenefitDto;

  @ApiProperty({ type: [DealConditionDto] })
  conditions!: DealConditionDto[];

  @ApiProperty({ type: [String], example: ['corrugated_rsc'], description: 'Empty = every product type' })
  productTypeCodes!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'BOX10',
    description: 'Only for a deal with one shared code; automatic deals apply without a code',
  })
  code!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-01T00:00:00+07:00' })
  startsAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-30T23:59:59+07:00' })
  endsAt!: string | null;

  @ApiProperty({
    example: false,
    description: 'Less than 72 hours left — a static label, never a countdown (D-481)',
  })
  endingSoon!: boolean;

  @ApiProperty({ type: String, nullable: true, example: 'ใช้ได้ 1 ครั้งต่อบัญชี ราคารวม VAT แล้ว' })
  terms!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  heroImageUrl!: string | null;

  @ApiProperty({
    enum: MY_STATUSES,
    enumName: 'DealMyStatus',
    nullable: true,
    example: 'claimable',
    description: 'Signed-in customers only; null for visitors and for automatic deals with nothing to save',
  })
  myStatus!: (typeof MY_STATUSES)[number] | null;

  @ApiProperty({
    enum: NOT_ELIGIBLE_REASONS,
    enumName: 'DealNotEligibleReason',
    nullable: true,
    example: null,
  })
  notEligibleReason!: (typeof NOT_ELIGIBLE_REASONS)[number] | null;

  @ApiProperty({ example: 'https://getpack.co/deals/box10-corrugated' })
  shareUrl!: string;
}

export class DealDetailDto extends DealDto {
  @ApiProperty({ type: [DealFaqDto] })
  faq!: DealFaqDto[];
}

export class DealCountsDto {
  @ApiProperty({ type: 'integer', example: 6 })
  all!: number;

  @ApiProperty({ type: 'integer', example: 6, description: 'Every deal until audiences arrive (P2)' })
  for_you!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  ending_soon!: number;

  @ApiProperty({ type: 'integer', example: 0, description: 'Points rewards arrive in P3' })
  points!: number;
}

export class DealListDto {
  @ApiProperty({ type: [DealDto] })
  items!: DealDto[];

  @ApiProperty({ type: DealCountsDto })
  counts!: DealCountsDto;
}

export class DealSavedDto {
  @ApiProperty({ enum: ['saved'], enumName: 'DealSavedStatus', example: 'saved' })
  myStatus!: 'saved';
}

export class ApplicableCodeDto {
  @ApiProperty({ example: 'BOX10' })
  code!: string;

  @ApiProperty({ format: 'uuid', example: DEAL_ID })
  promotionId!: string;

  @ApiProperty({ example: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%' })
  headline!: string;

  @ApiProperty({ example: 'ลด 10% สูงสุด ฿1,500' })
  benefitSummary!: string;

  @ApiProperty({
    example: '1331.00',
    description:
      'The discount this code gives on the current cart (before VAT) — exactly the checkout preview after entering it',
  })
  saving!: string;

  @ApiProperty({ type: String, nullable: true, example: 'product' })
  stackGroup!: string | null;

  @ApiProperty({
    enum: ['exclusive', 'stackable', 'best_of'],
    enumName: 'StackingMode',
    example: 'stackable',
  })
  stacking!: string;

  @ApiProperty({
    type: [String],
    example: ['LABEL8'],
    description: 'Other applicable codes it cannot be used with',
  })
  conflictsWith!: string[];

  @ApiProperty({ example: true, description: 'The highest saving' })
  best!: boolean;

  @ApiProperty({ example: false, description: 'Already entered on the cart' })
  onCart!: boolean;
}

export class NotYetCodeDto {
  @ApiProperty({ example: 'MATTEFREE' })
  code!: string;

  @ApiProperty({ format: 'uuid', example: DEAL_ID })
  promotionId!: string;

  @ApiProperty({ example: 'เคลือบด้านฟรี เมื่อสั่ง 2,000 ใบ' })
  headline!: string;

  @ApiProperty({
    example: 'min_quantity',
    description:
      '`min_quantity`, `min_order_value`, `product_type`, `first_order_only`, `segment`, `channel`, `zone`, ' +
      '`payment_method`, `not_combinable`, `used_up`, `too_many_codes`, `capped`, `cart_empty`, `cart_unavailable`',
  })
  reason!: string;

  @ApiProperty({ example: 'สั่งเพิ่มอีก 1,000 ชิ้น' })
  reasonText!: string;
}

export class ApplicableCodesDto {
  @ApiProperty({ type: [ApplicableCodeDto] })
  applicable!: ApplicableCodeDto[];

  @ApiProperty({ type: [NotYetCodeDto] })
  notYet!: NotYetCodeDto[];

  @ApiProperty({ type: 'integer', example: 3, description: '`promotions.max_codes_per_cart` (D-452)' })
  maxCodes!: number;
}

export const DEAL_EXAMPLE: DealDto = {
  id: DEAL_ID,
  slug: 'box10-corrugated',
  featured: true,
  headline: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%',
  subline: 'เฉพาะกล่องลูกฟูกฝาชน',
  badge: 'ดีลเด่น',
  benefit: { kind: 'percent', value: '10', maxDiscount: '1500.00', summary: 'ลด 10% สูงสุด ฿1,500' },
  conditions: [
    { label: 'สินค้า', value: 'กล่องลูกฟูกฝาชน' },
    { label: 'ขั้นต่ำ', value: '1,000 ชิ้น' },
    { label: 'ใช้ร่วมกับ', value: 'ใช้ร่วมกับโปรอื่นได้' },
  ],
  productTypeCodes: ['corrugated_rsc'],
  code: 'BOX10',
  startsAt: '2026-11-01T00:00:00+07:00',
  endsAt: '2026-11-30T23:59:59+07:00',
  endingSoon: false,
  terms: 'ใช้ได้ 1 ครั้งต่อบัญชี ราคารวม VAT แล้ว',
  heroImageUrl: null,
  myStatus: 'claimable',
  notEligibleReason: null,
  shareUrl: 'https://getpack.co/deals/box10-corrugated',
};

export const DEAL_DETAIL_EXAMPLE: DealDetailDto = {
  ...DEAL_EXAMPLE,
  faq: [
    { q: 'ใช้โค้ดนี้อย่างไร', a: 'เก็บโค้ดไว้ในบัญชี แล้วเลือกใช้ในตะกร้าก่อนชำระเงิน' },
    { q: 'เงื่อนไขของดีลนี้', a: 'ใช้ได้ 1 ครั้งต่อบัญชี ราคารวม VAT แล้ว' },
  ],
};

export const DEAL_LIST_EXAMPLE: DealListDto = {
  items: [DEAL_EXAMPLE],
  counts: { all: 1, for_you: 1, ending_soon: 0, points: 0 },
};

export const APPLICABLE_CODES_EXAMPLE: ApplicableCodesDto = {
  applicable: [
    {
      code: 'BOX10',
      promotionId: DEAL_ID,
      headline: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%',
      benefitSummary: 'ลด 10% สูงสุด ฿1,500',
      saving: '1331.00',
      stackGroup: 'product',
      stacking: 'stackable',
      conflictsWith: ['LABEL8'],
      best: true,
      onCart: false,
    },
  ],
  notYet: [
    {
      code: 'MATTEFREE',
      promotionId: '0192f3a0-7c1e-7d2a-9b1f-0000000d1502',
      headline: 'เคลือบด้านฟรี เมื่อสั่ง 2,000 ใบ',
      reason: 'min_quantity',
      reasonText: 'สั่งเพิ่มอีก 1,000 ชิ้น',
    },
  ],
  maxCodes: 3,
};
