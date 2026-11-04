import { CurrentActor, Public } from '@common/auth/auth.decorators';
import { Can } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { Idempotent } from '@common/idempotency/idempotent.decorator';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { PageQuery } from '@common/pagination/pagination.dto';
import { CustomersService } from '@modules/customers/customers.service';
import { ApiSurface } from '@modules/surfaces/surfaces';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiParam } from '@nestjs/swagger';

import {
  EarnTasksDto,
  PACKAGING_PROFILE_EXAMPLE,
  PackagingProfileDto,
  PutPackagingProfileDto,
  TASKS_EXAMPLE,
} from './activity-rewards.dto';
import { ActivityRewardsService } from './activity-rewards.service';
import {
  AdjustPointsDto,
  ADMIN_REVIEW_EXAMPLE,
  AdminReviewDto,
  ENTRY_EXAMPLE,
  LedgerQuery,
  LoyaltySummaryDto,
  PointsEntryDto,
  PUBLIC_REVIEW_EXAMPLE,
  PublicReviewDto,
  PublicReviewQuery,
  ReplyReviewDto,
  REVIEW_EXAMPLE,
  REVIEW_SUMMARY_EXAMPLE,
  ReviewDto,
  ReviewListQuery,
  ReviewSummaryDto,
  SubmitReviewDto,
  SUMMARY_EXAMPLE,
} from './loyalty.dto';
import { LoyaltyService } from './loyalty.service';
import { adminReviewDto, entryDto, publicReviewDto, reviewDto, summaryDto, tasksDto } from './loyalty-views';
import { packagingProfileDto, PackagingProfileService } from './packaging-profile.service';
import { ReviewsService } from './reviews.service';

const DECISIONS = ['D-130', 'D-131', 'D-132', 'D-133', 'D-134'];

function customer(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
  return actor;
}

@ApiSurface('store', 'loyalty')
@Controller('loyalty')
export class StoreLoyaltyController {
  constructor(
    private readonly loyalty: LoyaltyService,
    private readonly activityRewards: ActivityRewardsService,
    private readonly packagingProfiles: PackagingProfileService,
  ) {}

  @Get()
  @ApiEndpoint({
    id: 'store.loyalty.get',
    summary: 'Get my points and tier',
    description:
      'Available points (redeemable at checkout with `redeemPoints`, D-133), pending points from completed ' +
      'orders (credited after the claim window, D-132), points expiring within 30 days, the point value ' +
      '(D-131) and my tier from 12-month spend (D-134).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Points and tier', type: LoyaltySummaryDto, example: SUMMARY_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async summary(@CurrentActor() actor: Actor): Promise<LoyaltySummaryDto> {
    return summaryDto(await this.loyalty.summary(customer(actor).userId));
  }

  @Get('ledger')
  @ApiEndpoint({
    id: 'store.loyalty.ledger',
    summary: 'List my points history',
    description: 'Every earning, redemption, reversal and expiry, newest first (D-130…D-133).',
    implements: DECISIONS,
  })
  @ApiPaginated(PointsEntryDto, { example: ENTRY_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async ledger(@CurrentActor() actor: Actor, @Query() q: PageQuery) {
    const [rows, total] = await this.loyalty.ledger(customer(actor).userId, q.page, q.perPage);
    return { data: rows.map(entryDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Get('tasks')
  @ApiEndpoint({
    id: 'store.loyalty.tasks',
    summary: 'List my earn checklist',
    description:
      'The onboarding rewards I can still earn and the ones I earned (D-475), derived from the reward settings and ' +
      'my points ledger. `todo` and `held` tasks come first by points, then `done` ones, newest first; exactly one ' +
      'todo task is `recommended`. A task is `held` while Marketing reviews it (D-477: the reward matched another ' +
      'account; the UI shows only "รอตรวจสอบ"). Activity and bonus rewards are capped at 600 points (THB 1,500) per ' +
      'rolling 365 days (D-476): `remainingPoints` is the todo total within `capRemainingPoints`. Tasks worth 0 ' +
      'points are omitted, and `line_oa_friend` when the LINE OA is not configured. No titles or links: the web ' +
      'owns the copy and routes per `code`.',
    implements: ['D-475', 'D-476', 'D-477', 'D-131'],
  })
  @ApiSuccess(200, { description: 'Earn checklist', type: EarnTasksDto, example: TASKS_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async tasks(@CurrentActor() actor: Actor): Promise<EarnTasksDto> {
    return tasksDto(await this.activityRewards.tasks(customer(actor).userId));
  }

  @Get('packaging-profile')
  @ApiEndpoint({
    id: 'store.loyalty.getPackagingProfile',
    summary: 'Get my packaging profile',
    description:
      'Monthly box volume, product categories, ship-to regions and peak months I shared for demand planning ' +
      '(D-475 packaging profile reward). Never 404: every field is null until the first save. Internal data, shown ' +
      'only to its owner here (PDPA purpose on the form).',
    implements: ['D-475'],
  })
  @ApiSuccess(200, {
    description: 'Packaging profile (null fields before the first save)',
    type: PackagingProfileDto,
    example: PACKAGING_PROFILE_EXAMPLE,
  })
  @ApiStandardErrors('validation.failed')
  async packagingProfile(@CurrentActor() actor: Actor): Promise<PackagingProfileDto> {
    return packagingProfileDto(await this.packagingProfiles.get(customer(actor).userId));
  }

  @Put('packaging-profile')
  @ApiEndpoint({
    id: 'store.loyalty.updatePackagingProfile',
    summary: 'Save my packaging profile',
    description:
      'Replaces the whole profile. `purposeAccepted` must be `true` (the PDPA purpose shown on the form). The first ' +
      'save sets `completedAt`, emits `customer.packaging_profile_completed` and earns the packaging profile reward ' +
      'once (D-475: THB 100 = 40 points, subject to the D-476 cap and the D-477 hold); later saves only update it.',
    implements: ['D-475', 'D-476', 'D-477'],
  })
  @ApiBody({
    type: PutPackagingProfileDto,
    examples: {
      default: {
        value: {
          monthlyBoxVolume: '500_2000',
          productCategories: ['food', 'cosmetics'],
          shipToRegions: ['bangkok_metro', 'north'],
          peakMonths: [11, 12],
          purposeAccepted: true,
        },
      },
    },
  })
  @ApiSuccess(200, {
    description: 'Packaging profile',
    type: PackagingProfileDto,
    example: PACKAGING_PROFILE_EXAMPLE,
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'validation.failed')
  async putPackagingProfile(
    @CurrentActor() actor: Actor,
    @Body() body: PutPackagingProfileDto,
  ): Promise<PackagingProfileDto> {
    return packagingProfileDto(await this.packagingProfiles.put(customer(actor), body));
  }
}

const orderParam = ApiParam({ name: 'orderId', format: 'uuid' });

@ApiSurface('store', 'reviews')
@Controller('orders/:orderId/review')
export class StoreReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @orderParam
  @ApiEndpoint({
    id: 'store.reviews.submit',
    summary: 'Review my delivered order',
    description:
      'Once per order, after delivery; earns the review reward (D-135: THB 10 in points at the point value, ' +
      'credited at once).',
    implements: ['D-135', 'D-131'],
  })
  @ApiBody({
    type: SubmitReviewDto,
    examples: { default: { value: { rating: 5, comment: 'กล่องสวย ส่งตรงเวลา' } } },
  })
  @ApiSuccess(201, { description: 'Review', type: ReviewDto, example: REVIEW_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'reviews.not_delivered',
    'reviews.exists',
  )
  async submit(
    @CurrentActor() actor: Actor,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: SubmitReviewDto,
  ): Promise<ReviewDto> {
    return reviewDto(await this.reviews.submit(customer(actor), orderId, body));
  }

  @Get()
  @orderParam
  @ApiEndpoint({
    id: 'store.reviews.get',
    summary: 'Get my review of an order',
    description: 'With the points it earned (D-135).',
    implements: ['D-135'],
  })
  @ApiSuccess(200, { description: 'Review', type: ReviewDto, example: REVIEW_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async get(
    @CurrentActor() actor: Actor,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<ReviewDto> {
    return reviewDto(await this.reviews.forOrder(customer(actor).userId, orderId));
  }
}

function staff(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'staff') throw new DomainException('auth.forbidden');
  return actor;
}

const customerParam = ApiParam({ name: 'customerId', format: 'uuid' });

@ApiSurface('admin', 'loyalty')
@Controller('customers/:customerId/loyalty')
export class AdminLoyaltyController {
  constructor(
    private readonly loyalty: LoyaltyService,
    private readonly customers: CustomersService,
  ) {}

  @Get()
  @Can('loyalty.read')
  @customerParam
  @ApiEndpoint({
    id: 'admin.loyalty.get',
    summary: 'Get a customer’s points and tier',
    description: 'Available, pending and expiring points, point value and tier (D-130…D-134).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Points and tier', type: LoyaltySummaryDto, example: SUMMARY_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async summary(@Param('customerId', ParseUUIDPipe) customerId: string): Promise<LoyaltySummaryDto> {
    return summaryDto(await this.loyalty.summary(await this.customers.customerIdOf(customerId)));
  }

  @Get('ledger')
  @Can('loyalty.read')
  @customerParam
  @ApiEndpoint({
    id: 'admin.loyalty.ledger',
    summary: 'List a customer’s points history',
    description: 'Newest first, with staff adjustments and their reasons.',
    implements: DECISIONS,
  })
  @ApiPaginated(PointsEntryDto, { example: ENTRY_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async ledger(@Param('customerId', ParseUUIDPipe) customerId: string, @Query() q: LedgerQuery) {
    const [rows, total] = await this.loyalty.ledger(
      await this.customers.customerIdOf(customerId),
      q.page,
      q.perPage,
      q.entryType,
    );
    return { data: rows.map(entryDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post('adjustments')
  @Can('loyalty.adjust')
  @Idempotent()
  @customerParam
  @ApiEndpoint({
    id: 'admin.loyalty.adjust',
    summary: 'Adjust a customer’s points',
    description:
      'Adds points (a lot expiring after `loyalty.points_expiry`) or removes them (FIFO from the lots, never ' +
      'below zero) with a reason; audited as a finance action. Needs `Idempotency-Key`.',
    implements: ['D-131', 'D-132'],
  })
  @ApiBody({
    type: AdjustPointsDto,
    examples: { default: { value: { points: 40, reason: 'ชดเชยงานล่าช้า' } } },
  })
  @ApiSuccess(201, {
    description: 'Ledger entry',
    type: PointsEntryDto,
    example: {
      ...ENTRY_EXAMPLE,
      entryType: 'adjust',
      points: 40,
      bahtValue: '100.00',
      status: 'available',
      availableAt: null,
      orderCode: null,
      groupCode: null,
      reason: 'ชดเชยงานล่าช้า',
    },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'loyalty.insufficient_points',
  )
  async adjust(
    @CurrentActor() actor: Actor,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() body: AdjustPointsDto,
  ): Promise<PointsEntryDto> {
    const entry = await this.loyalty.adjust(
      staff(actor),
      await this.customers.customerIdOf(customerId),
      body.points,
      body.reason,
    );
    return entryDto({ ...entry, order: null, orderGroup: null });
  }
}

@ApiSurface('admin', 'reviews')
@Controller('reviews')
export class AdminReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @Can('orders.read')
  @ApiEndpoint({
    id: 'admin.reviews.list',
    summary: 'List order reviews',
    description: 'Newest first; filter by status (D-135).',
    implements: ['D-135'],
  })
  @ApiPaginated(AdminReviewDto, { example: ADMIN_REVIEW_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: ReviewListQuery) {
    const [rows, total] = await this.reviews.list(q.status ? { status: q.status } : {}, q.page, q.perPage);
    return { data: rows.map(adminReviewDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post(':reviewId/actions/:action')
  @HttpCode(200)
  @Can('reviews.moderate')
  @ApiParam({ name: 'reviewId', format: 'uuid' })
  @ApiParam({ name: 'action', enum: ['hide', 'publish'], enumName: 'ReviewAction' })
  @ApiEndpoint({
    id: 'admin.reviews.moderate',
    summary: 'Hide or re-publish a review',
    description: 'Marketing moderation (D-202, D-265); the customer keeps the review reward (D-135).',
    implements: ['D-135', 'D-202', 'D-265'],
  })
  @ApiSuccess(200, { description: 'Review', type: AdminReviewDto, example: ADMIN_REVIEW_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async moderate(
    @CurrentActor() actor: Actor,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Param('action') action: string,
  ): Promise<AdminReviewDto> {
    if (action !== 'hide' && action !== 'publish') throw new DomainException('http.not_found');
    return adminReviewDto(await this.reviews.moderate(staff(actor), reviewId, action));
  }

  @Put(':reviewId/reply')
  @Can('reviews.reply')
  @ApiParam({ name: 'reviewId', format: 'uuid' })
  @ApiEndpoint({
    id: 'admin.reviews.reply',
    summary: 'Reply to a review',
    description:
      'CS writes the one reply shown under the review, or edits it (an edit is audited) (D-202, D-265).',
    implements: ['D-202', 'D-265'],
  })
  @ApiBody({
    type: ReplyReviewDto,
    examples: { default: { value: { body: 'ขอบคุณที่ไว้วางใจ getpack ครับ' } } },
  })
  @ApiSuccess(200, {
    description: 'Review',
    type: AdminReviewDto,
    example: { ...ADMIN_REVIEW_EXAMPLE, reply: PUBLIC_REVIEW_EXAMPLE.reply },
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'http.not_found', 'validation.failed')
  async reply(
    @CurrentActor() actor: Actor,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() body: ReplyReviewDto,
  ): Promise<AdminReviewDto> {
    return adminReviewDto(await this.reviews.reply(staff(actor), reviewId, body.body));
  }
}

@ApiSurface('store', 'publicReviews')
@Controller('reviews')
export class StorePublicReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiEndpoint({
    id: 'store.reviews.listPublic',
    summary: 'Customer reviews',
    description:
      'Published reviews of delivered orders, newest first, with the product type, getpack’s reply and an abbreviated ' +
      'name — never fabricated, never an order or a contact (D-202, D-265, D-181).',
    implements: ['D-202', 'D-265', 'D-181'],
  })
  @ApiPaginated(PublicReviewDto, { example: PUBLIC_REVIEW_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: PublicReviewQuery) {
    const [rows, total] = await this.reviews.listPublic(q.productTypeCode, q.page, q.perPage);
    return { data: rows.map(publicReviewDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Get('summary')
  @Public()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiEndpoint({
    id: 'store.reviews.getSummary',
    summary: 'Review ratings at a glance',
    description:
      'Count, average and distribution of published reviews, overall and per product type (D-202, D-265).',
    implements: ['D-202', 'D-265'],
  })
  @ApiSuccess(200, { description: 'Summary', type: ReviewSummaryDto, example: REVIEW_SUMMARY_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  summary(@Query() q: PublicReviewQuery): Promise<ReviewSummaryDto> {
    return this.reviews.summary(q.productTypeCode);
  }
}
