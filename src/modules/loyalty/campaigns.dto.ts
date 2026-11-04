import { PageQuery } from '@common/pagination/pagination.dto';
import { PromotionAudienceDto } from '@modules/promotions/promotions.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import {
  IsArray,
  IsDateString,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Points campaigns (API-CHANGES-P2.md `store.loyalty.campaigns`, `admin.loyaltyCampaigns.list`; D-492). */

export const CAMPAIGN_KINDS = ['reorder_bonus', 'winback', 'admin', 'admin_rule', 'anniversary'] as const;
export const CAMPAIGN_STATUSES = ['active', 'ended', 'cancelled'] as const;

export class LoyaltyCampaignDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c2001' })
  id!: string;

  @ApiProperty({ enum: CAMPAIGN_KINDS, enumName: 'LoyaltyCampaignKind', example: 'reorder_bonus' })
  kind!: string;

  @ApiProperty({ example: '1.50' })
  multiplier!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-05T09:40:00+07:00' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-12T09:40:00+07:00' })
  endsAt!: string;

  @ApiProperty({ type: String, nullable: true, example: 'corrugated_rsc' })
  productTypeCode!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'กล่องลูกฟูก',
    description: 'In the request language',
  })
  productTypeName!: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: '0192f3a0-7c1e-7d2a-9b1f-0000000a0101',
    description: 'The order to reorder (D-153) to earn the bonus',
  })
  reorderOfOrderId!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'OR-2610-0042' })
  reorderOfOrderCode!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'The campaign name (admin rules, D-499); null for reorder and anniversary campaigns',
  })
  name!: string | null;

  @ApiProperty({
    type: [String],
    nullable: true,
    example: null,
    description: 'Product types the campaign covers; null = every product type',
  })
  productTypeCodes!: string[] | null;
}

export class LoyaltyCampaignListDto {
  @ApiProperty({ type: [LoyaltyCampaignDto] })
  items!: LoyaltyCampaignDto[];
}

export const CAMPAIGN_EXAMPLE: LoyaltyCampaignDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000c2001',
  kind: 'reorder_bonus',
  multiplier: '1.50',
  startsAt: '2026-11-05T09:40:00+07:00',
  endsAt: '2026-11-12T09:40:00+07:00',
  productTypeCode: 'corrugated_rsc',
  productTypeName: 'กล่องลูกฟูก',
  reorderOfOrderId: '0192f3a0-7c1e-7d2a-9b1f-0000000a0101',
  reorderOfOrderCode: 'OR-2610-0042',
  name: null,
  productTypeCodes: null,
};

export const ADMIN_RULE_CAMPAIGN_EXAMPLE: LoyaltyCampaignDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000c2101',
  kind: 'admin_rule',
  multiplier: '1.50',
  startsAt: '2026-12-01T00:00:00+07:00',
  endsAt: '2026-12-31T23:59:59+07:00',
  productTypeCode: null,
  productTypeName: null,
  reorderOfOrderId: null,
  reorderOfOrderCode: null,
  name: 'สะสมแต้มกล่องลูกฟูก ×1.5',
  productTypeCodes: ['corrugated_rsc'],
};

export class AdminLoyaltyCampaignDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c2001' })
  id!: string;

  @ApiProperty({ enum: CAMPAIGN_KINDS, enumName: 'LoyaltyCampaignKind', example: 'reorder_bonus' })
  kind!: string;

  @ApiProperty({ enum: CAMPAIGN_STATUSES, enumName: 'LoyaltyCampaignStatus', example: 'active' })
  status!: string;

  @ApiProperty({ example: '1.50' })
  multiplier!: string;

  @ApiProperty({ type: UserRefDto, nullable: true })
  customer!: UserRefDto | null;

  @ApiProperty({ type: String, nullable: true, example: 'corrugated_rsc' })
  productTypeCode!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-05T09:40:00+07:00' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-12T09:40:00+07:00' })
  endsAt!: string;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'The reorder that converted it' })
  convertedOrderCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'reorder_reminder' })
  reason!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Admin rules (D-499)' })
  name!: string | null;

  @ApiProperty({ type: [String], nullable: true, example: null, description: 'Null = every product type' })
  productTypeCodes!: string[] | null;

  @ApiProperty({ type: PromotionAudienceDto, nullable: true, description: 'Conditions v2 audience (D-494)' })
  audience!: Record<string, unknown> | null;

  @ApiProperty({ type: UserRefDto, nullable: true, description: 'Null for campaigns the system opened' })
  createdBy!: UserRefDto | null;
}

export const ADMIN_CAMPAIGN_EXAMPLE: AdminLoyaltyCampaignDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000c2001',
  kind: 'reorder_bonus',
  status: 'active',
  multiplier: '1.50',
  customer: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0009', displayName: 'คุณสมชาย' },
  productTypeCode: 'corrugated_rsc',
  startsAt: '2026-11-05T09:40:00+07:00',
  endsAt: '2026-11-12T09:40:00+07:00',
  convertedOrderCode: null,
  reason: 'reorder_reminder',
  name: null,
  productTypeCodes: null,
  audience: null,
  createdBy: null,
};

export const ADMIN_RULE_EXAMPLE: AdminLoyaltyCampaignDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000c2101',
  kind: 'admin_rule',
  status: 'active',
  multiplier: '1.50',
  customer: null,
  productTypeCode: null,
  startsAt: '2026-12-01T00:00:00+07:00',
  endsAt: '2026-12-31T23:59:59+07:00',
  convertedOrderCode: null,
  reason: 'year_end_2026',
  name: 'สะสมแต้มกล่องลูกฟูก ×1.5',
  productTypeCodes: ['corrugated_rsc'],
  audience: { tiers: ['silver', 'gold', 'platinum'] },
  createdBy: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0002', displayName: 'ทีมการตลาด' },
};

export class CreateLoyaltyCampaignDto {
  @ApiProperty({ example: 'สะสมแต้มกล่องลูกฟูก ×1.5' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: ['admin_rule'], example: 'admin_rule' })
  @IsIn(['admin_rule'])
  kind!: 'admin_rule';

  @ApiProperty({
    example: '1.50',
    description: '1.01–5.00; the ×3.00 combined cap applies at earning (D-495)',
  })
  @Matches(/^\d(\.\d{1,2})?$/)
  multiplier!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-01T00:00:00+07:00' })
  @IsDateString()
  startsAt!: string;

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-31T23:59:59+07:00',
    description: 'After startsAt, ≤ 92 days',
  })
  @IsDateString()
  endsAt!: string;

  @ApiPropertyOptional({
    type: [String],
    nullable: true,
    example: ['corrugated_rsc'],
    description: 'Null = all',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productTypeCodes?: string[] | null;

  @ApiPropertyOptional({ type: PromotionAudienceDto, nullable: true })
  @IsOptional()
  @IsObject()
  audience?: Record<string, unknown> | null;

  @ApiProperty({ example: 'year_end_2026', pattern: '^[a-z0-9_]{3,40}$' })
  @Matches(/^[a-z0-9_]{3,40}$/)
  reason!: string;
}

export class UpdateLoyaltyCampaignDto {
  @ApiPropertyOptional({ example: 'สะสมแต้มกล่องลูกฟูก ×1.5' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: '1.50' })
  @IsOptional()
  @Matches(/^\d(\.\d{1,2})?$/)
  multiplier?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional({ type: [String], nullable: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productTypeCodes?: string[] | null;

  @ApiPropertyOptional({ type: PromotionAudienceDto, nullable: true })
  @IsOptional()
  @IsObject()
  audience?: Record<string, unknown> | null;

  @ApiPropertyOptional({ example: 'year_end_2026' })
  @IsOptional()
  @Matches(/^[a-z0-9_]{3,40}$/)
  reason?: string;
}

export class CancelLoyaltyCampaignDto {
  @ApiPropertyOptional({ example: 'ยกเลิกตามแผนการตลาดใหม่' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const CREATE_CAMPAIGN_EXAMPLE = {
  name: 'สะสมแต้มกล่องลูกฟูก ×1.5',
  kind: 'admin_rule',
  multiplier: '1.50',
  startsAt: '2026-12-01T00:00:00+07:00',
  endsAt: '2026-12-31T23:59:59+07:00',
  productTypeCodes: ['corrugated_rsc'],
  audience: { tiers: ['silver', 'gold', 'platinum'] },
  reason: 'year_end_2026',
};

export class LoyaltyCampaignQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CAMPAIGN_STATUSES, enumName: 'LoyaltyCampaignStatus' })
  @IsOptional()
  @IsIn(CAMPAIGN_STATUSES)
  status?: (typeof CAMPAIGN_STATUSES)[number];

  @ApiPropertyOptional({ enum: CAMPAIGN_KINDS, enumName: 'LoyaltyCampaignKind' })
  @IsOptional()
  @IsIn(CAMPAIGN_KINDS)
  kind?: (typeof CAMPAIGN_KINDS)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  customerId?: string;
}
