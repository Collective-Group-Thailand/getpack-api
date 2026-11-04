import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { IsIn, IsOptional, IsUUID } from 'class-validator';

/** Points campaigns (API-CHANGES-P2.md `store.loyalty.campaigns`, `admin.loyaltyCampaigns.list`; D-492). */

export const CAMPAIGN_KINDS = ['reorder_bonus', 'winback', 'admin'] as const;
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
