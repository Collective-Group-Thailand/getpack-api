import { Can } from '@common/auth/can.decorator';
import { ApiEndpoint, ApiStandardErrors } from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { PageQuery } from '@common/pagination/pagination.dto';
import { toBangkokIso } from '@common/time/bangkok';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { SettingsService } from '@platform/settings/settings.service';

import { CapacityDealsService } from './capacity-deals.service';
import { CapacityDealFundingDto, FUNDING_EXAMPLE } from './cofunding/cofunding.dto';
import { fundingOf } from './cofunding/cofunding-views';
import { CapacityDealApprovalRefDto } from './promotions.dto';

export class CapacityDealDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000f3001' })
  promotionId!: string;

  @ApiProperty({ example: 'corrugated_rsc' })
  productTypeCode!: string;

  @ApiProperty({ example: 'กล่องลูกฟูก' })
  productTypeName!: string;

  @ApiProperty({ format: 'date', example: '2026-11-09' })
  weekStart!: string;

  @ApiProperty({ example: '41.50', description: 'Free share of that week, aggregated per product type only' })
  freePct!: string;

  @ApiProperty({ example: '5' })
  discountPct!: string;

  @ApiProperty({ enum: ['public', 'unlisted', 'hidden'], enumName: 'PromotionVisibility', example: 'hidden' })
  visibility!: string;

  @ApiProperty({
    example: 'draft',
    description:
      'The promotion status: `draft` until approved (no discount applies), then `active`, or `ended`',
  })
  status!: string;

  @ApiProperty({
    type: CapacityDealApprovalRefDto,
    nullable: true,
    description: 'Null until a person requests publication',
  })
  approval!: CapacityDealApprovalRefDto | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-04T07:20:00+07:00' })
  createdAt!: string;

  @ApiProperty({
    type: CapacityDealFundingDto,
    description:
      'D-506 getpack funds 100 % by default; each factory co-funding offer and the factory share to date',
  })
  funding!: CapacityDealFundingDto;
}

export const CAPACITY_DEAL_EXAMPLE: CapacityDealDto = {
  promotionId: '0192f3a0-7c1e-7d2a-9b1f-0000000f3001',
  productTypeCode: 'corrugated_rsc',
  productTypeName: 'กล่องลูกฟูก',
  weekStart: '2026-11-09',
  freePct: '41.50',
  discountPct: '5',
  visibility: 'hidden',
  status: 'draft',
  approval: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000a9001', status: 'pending' },
  createdAt: '2026-11-04T07:20:00+07:00',
  funding: FUNDING_EXAMPLE,
};

@ApiSurface('admin', 'capacityDeals')
@Controller('promotions/capacity-deals')
export class AdminCapacityDealsController {
  constructor(
    private readonly deals: CapacityDealsService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @Can('promotions.read')
  @ApiEndpoint({
    id: 'admin.capacityDeals.list',
    summary: 'List capacity-driven deal drafts',
    description:
      "Hidden automatic promotions the worker drafted from next week's free capacity per product type (D-502), with " +
      'their `capacity_deal_publish` approval. The response names the outlook provider; no factory, factory count or ' +
      'per-factory figure is returned.',
    implements: ['D-502'],
  })
  @ApiPaginated(CapacityDealDto, {
    example: CAPACITY_DEAL_EXAMPLE,
    description: '`meta.provider`: `capacity_bookings` or `disabled`',
  })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: PageQuery) {
    const [rows, total] = await this.deals.list(q);
    const setting = (await this.settings.at('promotions.capacity_deal')).value;
    return {
      data: rows.map((r): CapacityDealDto => ({
        promotionId: r.promotion.publicId,
        productTypeCode: r.productType.code,
        productTypeName: r.productType.nameTh,
        weekStart: r.weekStart.toISOString().slice(0, 10),
        freePct: r.freePct.toFixed(2),
        discountPct: String((r.promotion.benefit as { pct?: string }).pct ?? ''),
        visibility: r.promotion.visibility,
        status: r.promotion.status,
        approval: r.approvalRequest
          ? { id: r.approvalRequest.publicId, status: r.approvalRequest.status }
          : null,
        createdAt: toBangkokIso(r.createdAt),
        funding: fundingOf(r.promotion.cofundingOffers),
      })),
      meta: { page: q.page, perPage: q.perPage, total, provider: this.deals.provider(setting).name },
    };
  }
}
