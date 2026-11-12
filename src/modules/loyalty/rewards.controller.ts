import { CurrentActor, OptionalActor, Public } from '@common/auth/auth.decorators';
import { Can } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { IfMatch } from '@common/etag/etag.interceptor';
import { resolveLanguage } from '@common/i18n/language';
import { Idempotent } from '@common/idempotency/idempotent.decorator';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { CustomersService } from '@modules/customers/customers.service';
import { ApiSurface } from '@modules/surfaces/surfaces';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiParam } from '@nestjs/swagger';
import { type Response } from 'express';

import { LoyaltySurface } from './loyalty-surfaces.service';
import {
  ADMIN_REDEMPTION_EXAMPLE,
  ADMIN_REWARD_ITEM_EXAMPLE,
  AdminRedemptionDto,
  AdminRedemptionQuery,
  AdminRewardItemDto,
  CancelRedemptionDto,
  CREATE_REWARD_ITEM_EXAMPLE,
  CreateRewardItemDto,
  RedeemRewardDto,
  REDEMPTION_EXAMPLE,
  RedemptionListQuery,
  REWARD_ITEM_EXAMPLE,
  REWARD_PREVIEW_EXAMPLE,
  RewardItemQuery,
  RewardListDto,
  RewardPreviewDto,
  RewardRedemptionDto,
  UpdateRewardItemDto,
} from './rewards.dto';
import { rewardItemEtag, RewardsService } from './rewards.service';
import { adminRedemptionDto, adminRewardItemDto, redemptionDto, rewardItemDto } from './rewards-views';

const DECISIONS = ['D-498', 'D-479', 'D-497', 'D-133'];
const itemParam = ApiParam({ name: 'itemId', format: 'uuid' });
const redemptionParam = ApiParam({ name: 'redemptionId', format: 'uuid' });

function customer(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
  return actor;
}
function staff(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'staff') throw new DomainException('auth.forbidden');
  return actor;
}

@ApiSurface('store', 'rewards')
@Controller('rewards')
export class StoreRewardsController {
  constructor(private readonly rewards: RewardsService) {}

  @Get()
  @Public()
  @LoyaltySurface('redeem')
  @ApiEndpoint({
    id: 'store.rewards.list',
    summary: 'List the reward catalogue',
    description:
      'Active rewards a customer may buy with points (D-498): name, cost, the value in words, condition lines and — ' +
      'signed in — my balance, `canRedeem` and the blocked reason (`insufficient_points` with `missingPoints`, `tier`, ' +
      '`frequency` with `nextAvailableAt`, `open_limit`, `held`). Visitors see costs only (cached 60 s). Never cash-out ' +
      'or transfer. Text in the `Accept-Language` language.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Catalogue',
    type: RewardListDto,
    example: { balance: 214, items: [REWARD_ITEM_EXAMPLE] },
  })
  @ApiStandardErrors('validation.failed', 'loyalty.feature_disabled')
  async list(
    @OptionalActor() actor: Actor | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RewardListDto> {
    const userId = actor?.type === 'user' && actor.audience === 'customer' ? actor.userId : null;
    res.setHeader('Cache-Control', userId === null ? 'public, max-age=60' : 'private, no-store');
    res.setHeader('Vary', 'Authorization, Accept-Language');
    const r = await this.rewards.list(userId, resolveLanguage(acceptLanguage));
    return { balance: r.balance, items: r.items.map(rewardItemDto) };
  }

  @Get(':itemId/preview')
  @LoyaltySurface('redeem')
  @itemParam
  @ApiEndpoint({
    id: 'store.rewards.preview',
    summary: 'Preview a redemption',
    description:
      'What redeeming the item now would do (D-498), computed by the API so the confirm sheet never subtracts: the ' +
      'current `costPoints`, my available balance after it (`balanceAfter`, null when it cannot be redeemed), ' +
      '`eligible` and the blocked `reason` (as `store.rewards.list`). Writes nothing.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Preview', type: RewardPreviewDto, example: REWARD_PREVIEW_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed', 'loyalty.feature_disabled')
  async preview(
    @CurrentActor() actor: Actor,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RewardPreviewDto> {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.rewards.preview(customer(actor).userId, itemId);
  }

  @Post(':itemId/actions/redeem')
  @Idempotent()
  @LoyaltySurface('redeem')
  @itemParam
  @ApiEndpoint({
    id: 'store.rewards.redeem',
    summary: 'Redeem a reward with points',
    description:
      'In one transaction (D-498): row-locks my lots, writes a `redeem` entry of the cost (FIFO by expiry), issues one ' +
      'single-use coupon valid `validityDays` (end of that Bangkok day), records the redemption and posts P11 ' +
      '(catalogue). Cancellable for its points within 7 days while unused. `expectedCostPoints` guards a cost change.',
    implements: DECISIONS,
  })
  @ApiBody({
    type: RedeemRewardDto,
    required: false,
    examples: { default: { value: { expectedCostPoints: 60 } } },
  })
  @ApiSuccess(201, { description: 'Redemption', type: RewardRedemptionDto, example: REDEMPTION_EXAMPLE })
  @ApiStandardErrors(
    'http.not_found',
    'validation.failed',
    'rewards.insufficient_points',
    'rewards.tier_required',
    'rewards.frequency_limit',
    'rewards.open_limit',
    'rewards.account_held',
    'rewards.cost_changed',
    'loyalty.feature_disabled',
  )
  async redeem(
    @CurrentActor() actor: Actor,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: RedeemRewardDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<RewardRedemptionDto> {
    const me = customer(actor);
    const row = await this.rewards.redeem(me, itemId, {
      idempotencyKey: idempotencyKey ?? null,
      expectedCostPoints: body?.expectedCostPoints ?? null,
    });
    const balance = await this.rewards.balance(me.userId);
    return redemptionDto(row, resolveLanguage(acceptLanguage), balance);
  }

  @Get('redemptions')
  @ApiEndpoint({
    id: 'store.rewards.listMine',
    summary: 'List my reward coupons',
    description:
      'My catalogue and tier-perk coupons (D-498, D-500), newest first: code, end date, status (`issued`, `used`, ' +
      '`cancelled`, `expired`), the order it was used on, and until when a catalogue coupon may be cancelled. Tier ' +
      'perks spend 0 points and carry their quarter (`perkPeriod`).',
    implements: [...DECISIONS, 'D-500'],
  })
  @ApiPaginated(RewardRedemptionDto, { example: { ...REDEMPTION_EXAMPLE, balanceAfter: null } })
  @ApiStandardErrors('validation.failed')
  async listMine(
    @CurrentActor() actor: Actor,
    @Query() q: RedemptionListQuery,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    const lang = resolveLanguage(acceptLanguage);
    const [rows, total] = await this.rewards.listMine(customer(actor).userId, q);
    return {
      data: rows.map((r) => redemptionDto(r, lang)),
      meta: { page: q.page, perPage: q.perPage, total },
    };
  }

  @Post('redemptions/:redemptionId/actions/cancel')
  @HttpCode(200)
  @redemptionParam
  @ApiEndpoint({
    id: 'store.rewards.cancel',
    summary: 'Cancel an unused reward coupon',
    description:
      'An unused catalogue coupon within 7 days of its redemption (D-498): the coupon is disabled and a ' +
      '`redeem_reversal` gives the points back to the lots they came from (lots that expired meanwhile are not revived), ' +
      'P11R. Tier-perk coupons cannot be cancelled.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Redemption',
    type: RewardRedemptionDto,
    example: { ...REDEMPTION_EXAMPLE, status: 'cancelled', balanceAfter: null },
  })
  @ApiStandardErrors(
    'http.not_found',
    'rewards.cancel_window_closed',
    'rewards.coupon_used',
    'rewards.not_cancellable',
  )
  async cancel(
    @CurrentActor() actor: Actor,
    @Param('redemptionId', ParseUUIDPipe) id: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<RewardRedemptionDto> {
    const row = await this.rewards.cancel(customer(actor), id, { staff: false });
    return redemptionDto(row, resolveLanguage(acceptLanguage));
  }
}

@ApiSurface('admin', 'rewardCatalog')
@Controller('loyalty/rewards')
export class AdminRewardCatalogController {
  constructor(private readonly rewards: RewardsService) {}

  @Get()
  @Can('promotions.read')
  @ApiEndpoint({
    id: 'admin.rewardCatalog.list',
    summary: 'List reward catalogue items',
    description: 'Every item with its status, cost, tier and redemptions in the last 30 days (D-498).',
    implements: DECISIONS,
  })
  @ApiPaginated(AdminRewardItemDto, { example: ADMIN_REWARD_ITEM_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: RewardItemQuery) {
    const [rows, total] = await this.rewards.listItems(q);
    const counts = await this.rewards.recentCounts(rows.map((r) => r.id));
    return {
      data: rows.map((r) => adminRewardItemDto(r, counts.get(r.id) ?? 0)),
      meta: { page: q.page, perPage: q.perPage, total },
    };
  }

  @Post()
  @Can('promotions.manage')
  @ApiEndpoint({
    id: 'admin.rewardCatalog.create',
    summary: 'Create a reward catalogue item',
    description:
      'A draft item and its hidden system promotion (`reward.<code>`, coupon, per customer, stack group ' +
      '`reward:<kind>`, D-498). `value` is a benefit v2 of the kind (D-497); a cash-off item needs a minimum order of ' +
      'at least 5 × its amount (`cap_floor`, D-133).',
    implements: DECISIONS,
  })
  @ApiBody({ type: CreateRewardItemDto, examples: { default: { value: CREATE_REWARD_ITEM_EXAMPLE } } })
  @ApiSuccess(201, {
    description: 'Item',
    type: AdminRewardItemDto,
    example: { ...ADMIN_REWARD_ITEM_EXAMPLE, status: 'draft', redemptions30d: 0 },
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'validation.failed', 'rewards.code_taken')
  async create(
    @CurrentActor() actor: Actor,
    @Body() body: CreateRewardItemDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminRewardItemDto> {
    const row = await this.rewards.createItem(staff(actor), body);
    res.setHeader('ETag', rewardItemEtag(row));
    return adminRewardItemDto(row);
  }

  @Get(':itemId')
  @Can('promotions.read')
  @itemParam
  @ApiEndpoint({
    id: 'admin.rewardCatalog.get',
    summary: 'Get a reward catalogue item',
    description: 'One item with its backing promotion id (D-498); `ETag` for `If-Match`.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Item', type: AdminRewardItemDto, example: ADMIN_REWARD_ITEM_EXAMPLE })
  @ApiStandardErrors('http.not_found')
  async get(
    @Param('itemId', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminRewardItemDto> {
    const row = await this.rewards.item(id);
    res.setHeader('ETag', rewardItemEtag(row));
    return adminRewardItemDto(row, (await this.rewards.recentCounts([row.id])).get(row.id) ?? 0);
  }

  @Patch(':itemId')
  @Can('promotions.manage')
  @itemParam
  @ApiEndpoint({
    id: 'admin.rewardCatalog.update',
    summary: 'Update a reward catalogue item',
    description:
      '`If-Match` required. Code and kind are frozen while active (`rewards.item_active`). A new value or constraints ' +
      'writes a new backing promotion, so coupons already issued keep what they were bought with (D-498).',
    implements: DECISIONS,
  })
  @ApiBody({ type: UpdateRewardItemDto, examples: { default: { value: { costPoints: 120 } } } })
  @ApiSuccess(200, { description: 'Item', type: AdminRewardItemDto, example: ADMIN_REWARD_ITEM_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'rewards.code_taken',
    'rewards.item_active',
    'concurrency.stale',
  )
  async update(
    @CurrentActor() actor: Actor,
    @Param('itemId', ParseUUIDPipe) id: string,
    @IfMatch() ifMatch: string | undefined,
    @Body() body: UpdateRewardItemDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminRewardItemDto> {
    const row = await this.rewards.updateItem(staff(actor), id, ifMatch, body);
    res.setHeader('ETag', rewardItemEtag(row));
    return adminRewardItemDto(row);
  }

  @Post(':itemId/actions/:action')
  @HttpCode(200)
  @Can('promotions.manage')
  @itemParam
  @ApiParam({ name: 'action', enum: ['activate', 'pause', 'archive'], enumName: 'RewardItemAction' })
  @ApiEndpoint({
    id: 'admin.rewardCatalog.action',
    summary: 'Activate, pause or archive a reward item',
    description:
      'activate (draft / paused → active; its promotion goes live), pause and archive stop new redemptions; coupons ' +
      'already issued stay usable until they end (D-498).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Item', type: AdminRewardItemDto, example: ADMIN_REWARD_ITEM_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed', 'concurrency.stale', 'loyalty.budget_exhausted')
  async action(
    @CurrentActor() actor: Actor,
    @Param('itemId', ParseUUIDPipe) id: string,
    @Param('action') action: string,
    @IfMatch() ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminRewardItemDto> {
    const row = await this.rewards.itemAction(staff(actor), id, action, ifMatch);
    res.setHeader('ETag', rewardItemEtag(row));
    return adminRewardItemDto(row);
  }
}

@ApiSurface('admin', 'rewardRedemptions')
@Controller('loyalty/reward-redemptions')
export class AdminRewardRedemptionsController {
  constructor(
    private readonly rewards: RewardsService,
    private readonly customers: CustomersService,
  ) {}

  @Get()
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.rewardRedemptions.list',
    summary: 'List reward redemptions',
    description: 'Catalogue and tier-perk coupons with their customer, status and value (D-498, D-500).',
    implements: [...DECISIONS, 'D-500'],
  })
  @ApiPaginated(AdminRedemptionDto, { example: ADMIN_REDEMPTION_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async list(@Query() q: AdminRedemptionQuery) {
    const [rows, total] = await this.rewards.listRedemptions({
      ...q,
      customerUserId: q.customerId ? await this.customers.customerIdOf(q.customerId) : undefined,
    });
    return { data: rows.map(adminRedemptionDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post(':redemptionId/actions/cancel')
  @HttpCode(200)
  @Can('loyalty.adjust')
  @redemptionParam
  @ApiEndpoint({
    id: 'admin.rewardRedemptions.cancel',
    summary: 'Cancel a reward coupon for its points',
    description:
      'Any unused catalogue coupon, any time, with a reason (≥ 10 characters); audited; the same reversal as the ' +
      'store cancel (D-498, P11R).',
    implements: DECISIONS,
  })
  @ApiBody({
    type: CancelRedemptionDto,
    examples: { default: { value: { reason: 'ลูกค้าขอยกเลิก — แลกผิดรายการ' } } },
  })
  @ApiSuccess(200, {
    description: 'Redemption',
    type: AdminRedemptionDto,
    example: {
      ...ADMIN_REDEMPTION_EXAMPLE,
      status: 'cancelled',
      cancelReason: 'ลูกค้าขอยกเลิก — แลกผิดรายการ',
    },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'rewards.coupon_used',
    'rewards.not_cancellable',
  )
  async cancel(
    @CurrentActor() actor: Actor,
    @Param('redemptionId', ParseUUIDPipe) id: string,
    @Body() body: CancelRedemptionDto,
  ): Promise<AdminRedemptionDto> {
    return adminRedemptionDto(
      await this.rewards.cancel(staff(actor), id, { staff: true, reason: body.reason }),
    );
  }
}
