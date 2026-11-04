import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { FOR_YOU_REASONS } from './audience';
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
export class DealBundleItemDto {
  @ApiProperty({ example: 'corrugated_rsc' })
  productTypeCode!: string;

  @ApiProperty({ example: 'กล่องลูกฟูก' })
  productTypeName!: string;

  @ApiProperty({ example: '30 × 20 × 15 ซม. · ลอน B · พิมพ์ 1 สี' })
  summary!: string;

  @ApiProperty({ type: 'integer', example: 500 })
  quantity!: number;

  @ApiProperty({ example: 'ใบ' })
  unit!: string;

  @ApiProperty({ example: '14.79', description: 'VAT-inclusive (D-220), priced today from the preset' })
  unitPrice!: string;
}

export class DealBundleDto {
  @ApiProperty({ type: [DealBundleItemDto] })
  items!: DealBundleItemDto[];

  @ApiProperty({
    example: '640.00',
    description: 'VAT-exclusive, before the margin guard (the engine decides at checkout)',
  })
  estimatedSaving!: string;
}

export class DealRewardDto {
  @ApiProperty({ example: 'free_shipping' })
  code!: string;

  @ApiProperty({ type: 'integer', example: 60 })
  costPoints!: number;

  @ApiProperty({
    enum: ['member', 'silver', 'gold', 'platinum'],
    enumName: 'LoyaltyTier',
    nullable: true,
    example: null,
  })
  tierRequired!: string | null;

  @ApiProperty({ type: Boolean, nullable: true, example: true, description: 'Null for visitors' })
  canRedeem!: boolean | null;

  @ApiProperty({
    enum: ['insufficient_points', 'tier', 'frequency', 'open_limit', 'held'],
    enumName: 'RewardBlockedReason',
    nullable: true,
    example: null,
  })
  blockedReason!: string | null;
}

export class DealDto {
  @ApiProperty({
    enum: ['promotion', 'reward'],
    enumName: 'DealCardKind',
    example: 'promotion',
    description: '`reward` cards (tab `points`, D-498) are reward-catalogue items bought with points',
  })
  kind!: 'promotion' | 'reward';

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

  @ApiProperty({
    example: true,
    description:
      'In my "สำหรับคุณ" tab (D-494): signed in, the deals whose audience I match and deals for product types I ' +
      'ordered; signed out, new-customer deals and deals with no audience',
  })
  forYou!: boolean;

  @ApiProperty({
    enum: FOR_YOU_REASONS,
    enumName: 'DealForYouReason',
    nullable: true,
    example: 'ordered_product_type',
    description:
      'The reason the card may show; null when it is not disclosed (never inactivity or business type)',
  })
  forYouReason!: (typeof FOR_YOU_REASONS)[number] | null;

  @ApiProperty({
    type: DealBundleDto,
    nullable: true,
    description: "A bundle deal's items (D-494); null otherwise",
  })
  bundle!: DealBundleDto | null;

  @ApiProperty({ example: 'ลด 10% สูงสุด ฿1,500', description: 'The benefit in words (= `benefit.summary`)' })
  benefitText!: string;

  @ApiProperty({ type: DealRewardDto, nullable: true, description: 'Reward cards only (D-498)' })
  reward!: DealRewardDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Reward cards link to `/account/points/redeem#<code>`; null for promotions (their page is `/deals/{slug}`)',
  })
  href!: string | null;
}

export class DealDetailDto extends DealDto {
  @ApiProperty({ type: [DealFaqDto] })
  faq!: DealFaqDto[];
}

export class DealCountsDto {
  @ApiProperty({ type: 'integer', example: 6 })
  all!: number;

  @ApiProperty({ type: 'integer', example: 4, description: 'Deals for the caller (P2, D-494)' })
  for_you!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  ending_soon!: number;

  @ApiProperty({ type: 'integer', example: 8, description: 'Reward-catalogue items (P3, D-498)' })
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
      '`payment_method`, `not_combinable`, `used_up`, `too_many_codes`, `capped`, `cart_empty`, `cart_unavailable`, ' +
      '`audience`, `product_type_count` (P2), `no_sample_line`, `addon_not_selected`, `rush_unavailable`, ' +
      '`no_design_service`, `points_cap` (P3, D-497)',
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
  forYou: true,
  forYouReason: 'ordered_product_type',
  bundle: null,
  kind: 'promotion',
  benefitText: 'ลด 10% สูงสุด ฿1,500',
  reward: null,
  href: null,
};

export const REWARD_DEAL_EXAMPLE: DealDto = {
  kind: 'reward',
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0001',
  slug: 'reward-free_shipping',
  featured: false,
  headline: 'ส่งฟรี 1 คำสั่งซื้อ',
  subline: 'ใช้กับคำสั่งซื้อขั้นต่ำ ฿2,000',
  badge: null,
  benefit: { kind: 'free_shipping', value: null, maxDiscount: null, summary: 'ส่งฟรี' },
  conditions: [{ label: 'เงื่อนไข', value: 'ขั้นต่ำ ฿2,000' }],
  productTypeCodes: [],
  code: null,
  startsAt: '2026-11-01T00:00:00+07:00',
  endsAt: null,
  endingSoon: false,
  terms: null,
  heroImageUrl: null,
  myStatus: null,
  notEligibleReason: null,
  shareUrl: 'https://getpack.co/account/points/redeem#free_shipping',
  forYou: false,
  forYouReason: null,
  bundle: null,
  benefitText: 'ส่งฟรี',
  reward: { code: 'free_shipping', costPoints: 60, tierRequired: null, canRedeem: true, blockedReason: null },
  href: '/account/points/redeem#free_shipping',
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

export class AddBundleItemDto {
  @ApiPropertyOptional({
    enum: ['own_file', 'online_designer', 'hired_design', 'free_design'],
    enumName: 'DesignOption',
    example: 'own_file',
    default: 'own_file',
  })
  @IsOptional()
  @IsIn(['own_file', 'online_designer', 'hired_design', 'free_design'])
  designOption?: 'own_file' | 'online_designer' | 'hired_design' | 'free_design';

  @ApiPropertyOptional({ example: 'ใช้โลโก้เดิม', maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  designNote?: string;
}

export class AddBundleDto {
  @ApiPropertyOptional({
    type: [AddBundleItemDto],
    maxItems: 4,
    description: 'One per bundle item, in order (default `own_file` for each)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => AddBundleItemDto)
  items?: AddBundleItemDto[];
}

export const BUNDLE_DEAL_EXAMPLE: DealDto = {
  ...DEAL_EXAMPLE,
  forYouReason: null,
  bundle: {
    items: [
      {
        productTypeCode: 'corrugated_rsc',
        productTypeName: 'กล่องลูกฟูก',
        summary: '30 × 20 × 15 ซม. · ลอน B · พิมพ์ 1 สี',
        quantity: 500,
        unit: 'ใบ',
        unitPrice: '14.79',
      },
      {
        productTypeCode: 'sticker_label',
        productTypeName: 'สติกเกอร์',
        summary: 'วงกลม 5 ซม. · PP ขาว',
        quantity: 1000,
        unit: 'ดวง',
        unitPrice: '1.20',
      },
    ],
    estimatedSaving: '640.00',
  },
};
