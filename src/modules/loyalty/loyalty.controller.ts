import { CurrentActor, Public } from '@common/auth/auth.decorators';
import { Can } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { IfMatch } from '@common/etag/etag.interceptor';
import { resolveLanguage } from '@common/i18n/language';
import { Idempotent } from '@common/idempotency/idempotent.decorator';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { PageQuery } from '@common/pagination/pagination.dto';
import { toBangkokIso } from '@common/time/bangkok';
import { CustomersService } from '@modules/customers/customers.service';
import { ApiSurface } from '@modules/surfaces/surfaces';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiParam } from '@nestjs/swagger';
import { type Response } from 'express';

import {
  EarnTasksDto,
  PACKAGING_PROFILE_EXAMPLE,
  PackagingProfileDto,
  PutPackagingProfileDto,
  TASKS_EXAMPLE,
} from './activity-rewards.dto';
import { ActivityRewardsService } from './activity-rewards.service';
import {
  ADMIN_CAMPAIGN_EXAMPLE,
  ADMIN_RULE_CAMPAIGN_EXAMPLE,
  ADMIN_RULE_EXAMPLE,
  AdminLoyaltyCampaignDto,
  CAMPAIGN_EXAMPLE,
  CancelLoyaltyCampaignDto,
  CREATE_CAMPAIGN_EXAMPLE,
  CreateLoyaltyCampaignDto,
  LoyaltyCampaignListDto,
  LoyaltyCampaignQuery,
  UpdateLoyaltyCampaignDto,
} from './campaigns.dto';
import { DataRefreshService } from './data-refresh.service';
import {
  ADMIN_SHOWCASE_EXAMPLE,
  AdminShowcaseConsentDto,
  ConfirmDataRefreshDto,
  DATA_REFRESH_EXAMPLE,
  DataRefreshDto,
  PutShowcaseConsentDto,
  SHOWCASE_CONSENT_EXAMPLE,
  ShowcaseConsentDto,
  ShowcaseListQuery,
} from './engagement.dto';
import { LoyaltyLifecycleService } from './lifecycle.service';
import {
  AddReviewPhotosDto,
  AdjustPointsDto,
  ADMIN_REVIEW_EXAMPLE,
  AdminPointsEntryDto,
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
import {
  FUNDING_ANALYTICS_EXAMPLE,
  FundingAnalyticsQuery,
  LOYALTY_ANALYTICS_EXAMPLE,
  LoyaltyAnalyticsDto,
  LoyaltyAnalyticsQuery,
  LoyaltyFundingDto,
} from './loyalty-analytics.dto';
import { LoyaltyAnalyticsService } from './loyalty-analytics.service';
import { campaignEtag, LoyaltyCampaignsService } from './loyalty-campaigns.service';
import { LoyaltySurface, LoyaltySurfacesService } from './loyalty-surfaces.service';
import {
  adminCampaignDto,
  adminEntryDto,
  adminReviewDto,
  adminShowcaseDto,
  dataRefreshDto,
  entryDto,
  publicReviewDto,
  reviewDto,
  showcaseDto,
  storeCampaignDto,
  summaryDto,
  tasksDto,
} from './loyalty-views';
import { packagingProfileDto, PackagingProfileService } from './packaging-profile.service';
import { ReviewsService } from './reviews.service';
import { RewardsService } from './rewards.service';
import { ShowcaseConsentService } from './showcase-consent.service';
import { TierPerksService } from './tier-perks.service';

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
    private readonly dataRefresh: DataRefreshService,
    private readonly showcase: ShowcaseConsentService,
    private readonly lifecycle: LoyaltyLifecycleService,
    private readonly campaignsP3: LoyaltyCampaignsService,
    private readonly perks: TierPerksService,
    private readonly rewards: RewardsService,
    private readonly surfaces: LoyaltySurfacesService,
  ) {}

  /** D-509 / D-510: no perks while `tierPerks` is off for me; outside the cohort only the tier multiplier. */
  private async summaryOf(userId: bigint): Promise<LoyaltySummaryDto> {
    const [open, inCohort] = await Promise.all([
      this.surfaces.effective(userId),
      this.surfaces.inCohort(userId),
    ]);
    return summaryWithExtras(
      { loyalty: this.loyalty, perks: this.perks, campaigns: this.campaignsP3, rewards: this.rewards },
      userId,
      { tierPerks: open.tierPerks, inCohort },
    );
  }

  @Get('campaigns')
  @ApiEndpoint({
    id: 'store.loyalty.campaigns',
    summary: 'List my active points campaigns',
    description:
      'Campaigns running now for me (and for companies where I may order): the reorder bonus the reorder reminder ' +
      'opened (D-492: ×1.5 points on a reorder of that product placed before `endsAt`; static date, no countdown); ' +
      'Marketing campaigns (`admin_rule`, D-499) whose audience I match — the audience itself is never disclosed — and ' +
      'my anniversary month as a virtual `anniversary` item. Only the best single admin campaign counts on an order; ' +
      'every factor is capped at ×3.00 together.',
    implements: ['D-492', 'D-495', 'D-499'],
  })
  @ApiSuccess(200, {
    description: 'Campaigns',
    type: LoyaltyCampaignListDto,
    example: { items: [CAMPAIGN_EXAMPLE, ADMIN_RULE_CAMPAIGN_EXAMPLE] },
  })
  @ApiStandardErrors('validation.failed')
  async campaigns(
    @CurrentActor() actor: Actor,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<LoyaltyCampaignListDto> {
    const lang = resolveLanguage(acceptLanguage);
    const me = customer(actor).userId;
    // D-510: no campaigns for an account outside the rollout cohort.
    if (!(await this.surfaces.inCohort(me))) return { items: [] };
    return {
      items: (await this.campaignsP3.storeCampaigns(me)).map((c) => storeCampaignDto(c, lang)),
    };
  }

  @Get()
  @ApiEndpoint({
    id: 'store.loyalty.get',
    summary: 'Get my points and tier',
    description:
      'Available points (redeemable at checkout with `redeemPoints`, D-133), pending points from completed ' +
      'orders (credited after the claim window, D-132), points expiring within 30 days, the point value ' +
      "(D-131) and my tier from 12-month spend (D-134; Platinum D-478); my tier perks and the next tier's (D-500), the " +
      'multipliers active now (informational, D-499), my anniversary month and the reward coupons I hold (D-498).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Points and tier', type: LoyaltySummaryDto, example: SUMMARY_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async summary(@CurrentActor() actor: Actor): Promise<LoyaltySummaryDto> {
    return this.summaryOf(customer(actor).userId);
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
  @LoyaltySurface('checklist')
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
  @ApiStandardErrors('validation.failed', 'loyalty.feature_disabled')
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

  @Get('data-refresh')
  @ApiEndpoint({
    id: 'store.loyalty.getDataRefresh',
    summary: 'Get my data refresh',
    description:
      'A read-only summary of my company, tax profiles and addresses to confirm once a year (D-490), whether it is ' +
      'due, and the points confirming earns now (THB 30 = 12 points; 0 when earned within 12 months or the D-476 cap ' +
      'is reached).',
    implements: ['D-490', 'D-476'],
  })
  @ApiSuccess(200, { description: 'Data refresh', type: DataRefreshDto, example: DATA_REFRESH_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async getDataRefresh(@CurrentActor() actor: Actor): Promise<DataRefreshDto> {
    return dataRefreshDto(await this.dataRefresh.get(customer(actor).userId));
  }

  @Post('data-refresh/actions/confirm')
  @HttpCode(200)
  @ApiEndpoint({
    id: 'store.loyalty.confirmDataRefresh',
    summary: 'Confirm my data is right',
    description:
      'Stamps the confirmation, emits `customer.data_refreshed` and earns the data refresh reward when the last one ' +
      'is more than `loyalty.data_refresh.monthsBetween` (12) months old — under the D-476 cap and the D-477 hold ' +
      '(D-490). Confirming again early is accepted and stamps the date, but earns nothing.',
    implements: ['D-490', 'D-476', 'D-477'],
  })
  @ApiBody({ type: ConfirmDataRefreshDto, examples: { default: { value: { confirmed: true } } } })
  @ApiSuccess(200, {
    description: 'Data refresh after confirming',
    type: DataRefreshDto,
    example: {
      ...DATA_REFRESH_EXAMPLE,
      due: false,
      lastConfirmedAt: '2026-11-04T15:00:00+07:00',
      nextDueAt: '2027-11-04T15:00:00+07:00',
      rewardPoints: 0,
    },
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'http.not_found', 'validation.failed')
  async confirmDataRefresh(
    @CurrentActor() actor: Actor,
    @Body() body: ConfirmDataRefreshDto,
  ): Promise<DataRefreshDto> {
    return dataRefreshDto(await this.dataRefresh.confirm(customer(actor), body.confirmed));
  }

  @Get('showcase-consent')
  @ApiEndpoint({
    id: 'store.loyalty.getShowcaseConsent',
    summary: 'Get my showcase consent',
    description:
      'Whether I let getpack show my brand name, logo, packaging photos or review quote (D-490): `none` until I ' +
      'grant it, `requested` while Marketing reviews it, then `approved` (reward THB 100 = 40 points, once) or ' +
      '`rejected`; `withdrawn` after I withdraw it.',
    implements: ['D-490'],
  })
  @ApiSuccess(200, {
    description: 'Showcase consent',
    type: ShowcaseConsentDto,
    example: SHOWCASE_CONSENT_EXAMPLE,
  })
  @ApiStandardErrors('validation.failed')
  async getShowcaseConsent(@CurrentActor() actor: Actor): Promise<ShowcaseConsentDto> {
    return showcaseDto(await this.showcase.get(customer(actor).userId));
  }

  @Put('showcase-consent')
  @ApiEndpoint({
    id: 'store.loyalty.updateShowcaseConsent',
    summary: 'Grant or withdraw my showcase consent',
    description:
      '`granted: true` with a scope and the consent text version shown opens a Marketing review ' +
      '(`showcase_consent_review`); approval earns the showcase reward once under the D-476 cap. `granted: false` ' +
      'withdraws it (Marketing sees "ห้ามใช้"); withdrawing never takes the reward back (D-490).',
    implements: ['D-490', 'D-476'],
  })
  @ApiBody({
    type: PutShowcaseConsentDto,
    examples: {
      grant: {
        value: { granted: true, scope: ['brand_name', 'packaging_photos'], consentTextVersion: '2026-11-v1' },
      },
      withdraw: { value: { granted: false } },
    },
  })
  @ApiSuccess(200, {
    description: 'Showcase consent',
    type: ShowcaseConsentDto,
    example: SHOWCASE_CONSENT_EXAMPLE,
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'validation.failed',
    'showcase.consent_pending',
    'showcase.text_outdated',
  )
  async putShowcaseConsent(
    @CurrentActor() actor: Actor,
    @Body() body: PutShowcaseConsentDto,
  ): Promise<ShowcaseConsentDto> {
    return showcaseDto(await this.showcase.put(customer(actor), body));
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
      'Once per order, after delivery; earns the review reward (D-490: THB 25 = 10 points, credited at once) and, ' +
      'with photos (up to 4, uploaded first with purpose `image`), the photo reward once (THB 25). Both are under the ' +
      'D-476 cap and refused whole over it; `rewardPoints` shows what was written.',
    implements: ['D-135', 'D-490', 'D-476', 'D-131'],
  })
  @ApiBody({
    type: SubmitReviewDto,
    examples: {
      default: {
        value: {
          rating: 5,
          comment: 'กล่องสวย ส่งตรงเวลา',
          photoFileIds: ['0192f3a0-7c1e-7d2a-9b1f-0000000f0301'],
        },
      },
    },
  })
  @ApiSuccess(201, { description: 'Review', type: ReviewDto, example: REVIEW_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'reviews.not_delivered',
    'reviews.exists',
    'reviews.photo_limit',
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

  @Post('photos')
  @orderParam
  @ApiEndpoint({
    id: 'store.reviews.addPhotos',
    summary: 'Add photos to my review',
    description:
      'Within 30 days of the review, up to 4 photos in total (purpose `image`, mine, metadata stripped). The first ' +
      'photo of a review earns the photo reward once (D-490: THB 25 = 10 points, under the D-476 cap).',
    implements: ['D-490', 'D-476', 'D-442'],
  })
  @ApiBody({
    type: AddReviewPhotosDto,
    examples: { default: { value: { photoFileIds: ['0192f3a0-7c1e-7d2a-9b1f-0000000f0302'] } } },
  })
  @ApiSuccess(201, { description: 'Review', type: ReviewDto, example: REVIEW_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'reviews.photo_limit',
    'reviews.photo_window_closed',
  )
  async addPhotos(
    @CurrentActor() actor: Actor,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: AddReviewPhotosDto,
  ): Promise<ReviewDto> {
    return reviewDto(await this.reviews.addPhotos(customer(actor), orderId, body.photoFileIds));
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
    private readonly perks: TierPerksService,
    private readonly campaignsP3: LoyaltyCampaignsService,
    private readonly rewards: RewardsService,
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
    return summaryWithExtras(
      { loyalty: this.loyalty, perks: this.perks, campaigns: this.campaignsP3, rewards: this.rewards },
      await this.customers.customerIdOf(customerId),
    );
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
  @ApiPaginated(AdminPointsEntryDto, { example: { ...ENTRY_EXAMPLE, companyClaim: null } })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async ledger(@Param('customerId', ParseUUIDPipe) customerId: string, @Query() q: LedgerQuery) {
    const [rows, total] = await this.loyalty.ledger(
      await this.customers.customerIdOf(customerId),
      q.page,
      q.perPage,
      q.entryType,
    );
    return { data: rows.map(adminEntryDto), meta: { page: q.page, perPage: q.perPage, total } };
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
    return entryDto({
      ...entry,
      order: null,
      orderGroup: null,
      rewardRedemption: null,
      rewardReversal: null,
    });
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

@ApiSurface('admin', 'showcaseConsents')
@Controller('showcase-consents')
export class AdminShowcaseConsentsController {
  constructor(private readonly showcase: ShowcaseConsentService) {}

  @Get()
  @Can('promotions.read')
  @ApiEndpoint({
    id: 'admin.showcaseConsents.list',
    summary: 'List showcase consents',
    description:
      'Approved and withdrawn customer consents with their scope, for Marketing before it uses any material (D-490). ' +
      'A withdrawn consent is flagged `doNotUse` ("ห้ามใช้"). Requests waiting for review are in the approvals inbox ' +
      '(`showcase_consent_review`).',
    implements: ['D-490'],
  })
  @ApiPaginated(AdminShowcaseConsentDto, { example: ADMIN_SHOWCASE_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: ShowcaseListQuery) {
    const [rows, total] = await this.showcase.list(q.page, q.perPage, q.status);
    return { data: rows.map(adminShowcaseDto), meta: { page: q.page, perPage: q.perPage, total } };
  }
}

@ApiSurface('admin', 'loyaltyCampaigns')
@Controller('loyalty/campaigns')
export class AdminLoyaltyCampaignsController {
  constructor(
    private readonly lifecycle: LoyaltyLifecycleService,
    private readonly customers: CustomersService,
    private readonly campaigns: LoyaltyCampaignsService,
  ) {}

  @Get()
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.loyaltyCampaigns.list',
    summary: 'List points campaigns',
    description:
      'The ×1.5 reorder campaigns the reorder reminder opened (D-492), with their customer, window and the reorder ' +
      'that converted them, and Marketing admin-rule campaigns (D-499) with name, product types, audience and author.',
    implements: ['D-492', 'D-495'],
  })
  @ApiPaginated(AdminLoyaltyCampaignDto, { example: ADMIN_CAMPAIGN_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async list(@Query() q: LoyaltyCampaignQuery) {
    const [rows, total] = await this.lifecycle.list({
      page: q.page,
      perPage: q.perPage,
      status: q.status,
      kind: q.kind,
      customerUserId: q.customerId ? await this.customers.customerIdOf(q.customerId) : undefined,
    });
    return { data: rows.map(adminCampaignDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post()
  @Can('promotions.manage')
  @ApiEndpoint({
    id: 'admin.loyaltyCampaigns.create',
    summary: 'Create a points campaign',
    description:
      'An `admin_rule` campaign (D-499): ×`multiplier` (1.01–5.00) on order points placed inside the window (≤ 92 ' +
      'days) for the product types (null = all) and the audience (conditions v2, D-494). Only the best single campaign ' +
      'counts on an order and the ×3.00 combined cap holds (D-495).',
    implements: ['D-499', 'D-495', 'D-494'],
  })
  @ApiBody({ type: CreateLoyaltyCampaignDto, examples: { default: { value: CREATE_CAMPAIGN_EXAMPLE } } })
  @ApiSuccess(201, { description: 'Campaign', type: AdminLoyaltyCampaignDto, example: ADMIN_RULE_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'validation.failed',
    'loyalty.budget_exhausted',
  )
  async create(
    @CurrentActor() actor: Actor,
    @Body() body: CreateLoyaltyCampaignDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminLoyaltyCampaignDto> {
    const row = await this.campaigns.create(staff(actor), body);
    res.setHeader('ETag', campaignEtag(row));
    return adminCampaignDto(row);
  }

  @Get(':campaignId')
  @Can('loyalty.read')
  @ApiParam({ name: 'campaignId', format: 'uuid' })
  @ApiEndpoint({
    id: 'admin.loyaltyCampaigns.get',
    summary: 'Get a points campaign',
    description: 'One campaign with its `ETag` (D-492, D-499).',
    implements: ['D-499'],
  })
  @ApiSuccess(200, { description: 'Campaign', type: AdminLoyaltyCampaignDto, example: ADMIN_RULE_EXAMPLE })
  @ApiStandardErrors('http.not_found')
  async get(
    @Param('campaignId', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminLoyaltyCampaignDto> {
    const row = await this.campaigns.get(id);
    res.setHeader('ETag', campaignEtag(row));
    return adminCampaignDto(row);
  }

  @Patch(':campaignId')
  @Can('promotions.manage')
  @ApiParam({ name: 'campaignId', format: 'uuid' })
  @ApiEndpoint({
    id: 'admin.loyaltyCampaigns.update',
    summary: 'Edit a points campaign before it starts',
    description:
      '`If-Match` required; an admin-rule campaign that has started is refused (`loyalty.campaign_started`, D-499).',
    implements: ['D-499'],
  })
  @ApiBody({ type: UpdateLoyaltyCampaignDto, examples: { default: { value: { multiplier: '1.30' } } } })
  @ApiSuccess(200, { description: 'Campaign', type: AdminLoyaltyCampaignDto, example: ADMIN_RULE_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'loyalty.campaign_started',
    'concurrency.stale',
  )
  async update(
    @CurrentActor() actor: Actor,
    @Param('campaignId', ParseUUIDPipe) id: string,
    @IfMatch() ifMatch: string | undefined,
    @Body() body: UpdateLoyaltyCampaignDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminLoyaltyCampaignDto> {
    const row = await this.campaigns.update(staff(actor), id, ifMatch, body);
    res.setHeader('ETag', campaignEtag(row));
    return adminCampaignDto(row);
  }

  @Post(':campaignId/actions/cancel')
  @HttpCode(200)
  @Can('promotions.manage')
  @ApiParam({ name: 'campaignId', format: 'uuid' })
  @ApiEndpoint({
    id: 'admin.loyaltyCampaigns.cancel',
    summary: 'Cancel a points campaign',
    description:
      'An admin-rule campaign stops counting at once; orders not yet earned do not get it (D-499).',
    implements: ['D-499'],
  })
  @ApiBody({
    type: CancelLoyaltyCampaignDto,
    required: false,
    examples: { default: { value: { reason: 'ยกเลิกตามแผนการตลาดใหม่' } } },
  })
  @ApiSuccess(200, {
    description: 'Campaign',
    type: AdminLoyaltyCampaignDto,
    example: { ...ADMIN_RULE_EXAMPLE, status: 'cancelled' },
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'http.not_found', 'validation.failed')
  async cancel(
    @CurrentActor() actor: Actor,
    @Param('campaignId', ParseUUIDPipe) id: string,
    @Body() body: CancelLoyaltyCampaignDto,
  ): Promise<AdminLoyaltyCampaignDto> {
    return adminCampaignDto(await this.campaigns.cancel(staff(actor), id, body?.reason ?? null));
  }
}

@ApiSurface('admin', 'loyaltyAnalytics')
@Controller('loyalty/analytics')
export class AdminLoyaltyAnalyticsController {
  constructor(private readonly analytics: LoyaltyAnalyticsService) {}

  @Get()
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.loyaltyAnalytics.get',
    summary: 'Loyalty analytics',
    description:
      'For the months `from`..`to` (≤ 24): the points liability at the expected redemption rate (D-480, ' +
      '`pending_cpa` until confirmed) reconciled to account 2330, the monthly movement with earnings by source (D-488: ' +
      'earnings count when credited, activity rewards included), breakage actual vs assumed (reliable from 12 months ' +
      'of data), earn vs redeem by source and tier, the repeat-order rate of redeemers vs non-redeemers and the ' +
      'conversion of the reorder reminder, win-back, quote recovery and surveys. Rates below 10 customers are null. ' +
      'Cached 5 minutes.',
    implements: ['D-495', 'D-480', 'D-488'],
  })
  @ApiSuccess(200, {
    description: 'Analytics',
    type: LoyaltyAnalyticsDto,
    example: LOYALTY_ANALYTICS_EXAMPLE,
  })
  @ApiStandardErrors('validation.failed')
  async get(@Query() q: LoyaltyAnalyticsQuery): Promise<LoyaltyAnalyticsDto> {
    const r = await this.analytics.get(q.from, q.to);
    return { ...r, asOf: toBangkokIso(new Date(r.asOf)) };
  }

  @Get('funding')
  @Can('loyalty.read')
  @ApiEndpoint({
    id: 'admin.loyaltyAnalytics.funding',
    summary: 'Funding split of capacity-deal discounts',
    description:
      'Per capacity deal for the months `from`..`to` (≤ 24, D-506): orders, the deal discount, the factory co-funding ' +
      'share (accrued + netted), getpack’s share and what was reversed or refunded; totals in `meta.totals`. Finance ' +
      'and the Finance Manager read it through `loyalty.read` (D-496, D-512), read-only. Capacity deals only. Cached ' +
      '5 minutes.',
    implements: ['D-506', 'D-512'],
  })
  @ApiSuccess(200, {
    description: 'Funding split',
    type: LoyaltyFundingDto,
    example: FUNDING_ANALYTICS_EXAMPLE,
  })
  @ApiStandardErrors('validation.failed')
  async funding(@Query() q: FundingAnalyticsQuery): Promise<LoyaltyFundingDto> {
    const r = await this.analytics.funding(q.from, q.to, q.page, q.perPage);
    return { ...r, asOf: toBangkokIso(new Date(r.asOf)) };
  }
}

/** The summary with the P3 blocks (perks, active multipliers, anniversary month, reward coupons). */
async function summaryWithExtras(
  s: {
    loyalty: LoyaltyService;
    perks: TierPerksService;
    campaigns: LoyaltyCampaignsService;
    rewards: RewardsService;
  },
  userId: bigint,
  gates: { tierPerks: boolean; inCohort: boolean } = { tierPerks: true, inCohort: true },
): Promise<LoyaltySummaryDto> {
  const summary = await s.loyalty.summary(userId);
  const [perks, multipliers, rewardCoupons] = await Promise.all([
    gates.tierPerks
      ? s.perks.view(userId, summary.tier, summary.nextTier)
      : Promise.resolve({ perks: [], nextTierPerks: [] }),
    s.campaigns.activeMultipliers(userId, summary.multiplier),
    s.rewards.openCount(userId),
  ]);
  const active = gates.inCohort
    ? multipliers
    : { ...multipliers, activeMultipliers: multipliers.activeMultipliers.filter((m) => m.source === 'tier') };
  return summaryDto(summary, { ...perks, ...active, rewardCoupons });
}
