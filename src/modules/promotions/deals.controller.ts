import { CurrentActor, OptionalActor, Public } from '@common/auth/auth.decorators';
import { type Actor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { resolveLanguage } from '@common/i18n/language';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { type CartActor } from '@modules/carts/carts.service';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiHeader, ApiParam } from '@nestjs/swagger';
import { type Response } from 'express';

import {
  APPLICABLE_CODES_EXAMPLE,
  ApplicableCodesDto,
  DEAL_DETAIL_EXAMPLE,
  DEAL_LIST_EXAMPLE,
  DealDetailDto,
  DealListDto,
  DealListQuery,
  DealRefQuery,
  DealSavedDto,
} from './deals.dto';
import { DEAL_LIST_CACHE_SECONDS, DealsService, type DealVisitor } from './deals.service';
import { RESERVED_SLUGS, SLUG_PATTERN } from './promotion-display';

const DECISIONS = ['D-481', 'D-053', 'D-486'];

const deviceHeader = ApiHeader({
  name: 'X-Device-Id',
  required: false,
  description:
    'App or browser install id; ties a `?ref=` attribution to this visitor before sign-in (stored hashed)',
});

function customerOf(actor: Actor | undefined): bigint | null {
  return actor?.type === 'user' && actor.audience === 'customer' ? actor.userId : null;
}

/**
 * `/v1/store/promotions` deals surface (P1.5, PLAN §3.5.2): public deal cards (60 s cache for visitors), the deal
 * page by slug, saving a deal's code. Registered after `StorePromotionsController` so `mine` keeps its route.
 */
@ApiSurface('store', 'promotions')
@Controller('promotions')
export class StoreDealsController {
  constructor(private readonly deals: DealsService) {}

  @Get()
  @Public()
  @deviceHeader
  @ApiEndpoint({
    id: 'store.promotions.listPublic',
    summary: 'List public deals',
    description:
      'Promotions Marketing made public that are active and inside their dates (a hidden promotion is never served), ' +
      'as cards: headline, benefit in words, main conditions, end date with a static "ending soon" label under 72 h ' +
      '(no countdown, D-481), the code when the deal has one shared code. `tab` filters (`for_you` = all until P2, ' +
      '`points` is empty until P3); `productTypeCode` keeps the deals that concern a product type (PDP badge); `ref` ' +
      "records a sales agent's share-link attribution and is echoed in `shareUrl`. Visitors get a response cached up " +
      'to 60 s; a signed-in customer gets `myStatus` per deal. Text in the `Accept-Language` language (Thai fallback).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Deals', type: DealListDto, example: DEAL_LIST_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(
    @OptionalActor() actor: Actor | undefined,
    @Query() q: DealListQuery,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Headers('x-device-id') deviceId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DealListDto> {
    const visitor: DealVisitor = {
      customerUserId: customerOf(actor),
      deviceId: deviceId?.slice(0, 128) ?? null,
    };
    res.setHeader(
      'Cache-Control',
      visitor.customerUserId === null && !q.ref
        ? `public, max-age=${DEAL_LIST_CACHE_SECONDS}`
        : 'private, no-store',
    );
    res.setHeader('Vary', 'Authorization, Accept-Language');
    return this.deals.list(visitor, q, resolveLanguage(acceptLanguage));
  }

  @Get(':slug')
  @Public()
  @deviceHeader
  @ApiParam({
    name: 'slug',
    schema: { type: 'string', pattern: SLUG_PATTERN.source, example: 'box10-corrugated' },
  })
  @ApiEndpoint({
    id: 'store.promotions.getPublic',
    summary: 'Get a deal page',
    description:
      'One deal by its slug — public, or unlisted when reached by its link — with an FAQ built from its terms and ' +
      "getpack's own wording (AEO). 404 when it is hidden, not active or outside its dates. Each call counts a view " +
      "for the promotion report; `ref` records a sales agent's share-link attribution (D-481).",
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Deal', type: DealDetailDto, example: DEAL_DETAIL_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async get(
    @OptionalActor() actor: Actor | undefined,
    @Param('slug') slug: string,
    @Query() q: DealRefQuery,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Headers('x-device-id') deviceId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DealDetailDto> {
    if (!SLUG_PATTERN.test(slug) || slug.length > 80 || RESERVED_SLUGS.has(slug))
      throw new DomainException('http.not_found');
    const visitor: DealVisitor = {
      customerUserId: customerOf(actor),
      deviceId: deviceId?.slice(0, 128) ?? null,
    };
    res.setHeader('Cache-Control', 'private, no-store');
    return this.deals.detail(visitor, slug, q.ref, resolveLanguage(acceptLanguage));
  }

  @Post(':promotionId/actions/save')
  @ApiParam({ name: 'promotionId', format: 'uuid' })
  @ApiEndpoint({
    id: 'store.promotions.save',
    summary: "Save a deal's code to my wallet",
    description:
      "Keeps the deal's shared code in my wallet (`customer_saved_coupons`) so the cart can offer it " +
      '(`store.cart.applicableCodes`). 409 `promotions.already_saved` when it is there already; 409 ' +
      '`promotions.not_saveable` when the deal has no single shared code, the code cannot be used now, or I may not ' +
      'use it (used, first order only…). 404 when the deal is not shown (D-053, D-481).',
    implements: DECISIONS,
  })
  @ApiSuccess(201, { description: 'Saved', type: DealSavedDto, example: { myStatus: 'saved' } })
  @ApiStandardErrors(
    'http.not_found',
    'validation.failed',
    'promotions.already_saved',
    'promotions.not_saveable',
  )
  save(
    @CurrentActor() actor: Actor,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
  ): Promise<DealSavedDto> {
    if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
    return this.deals.save(actor, promotionId);
  }
}

/** `/v1/store/cart/applicable-codes`: the codes I hold that this cart accepts (P1.5 cart coupon picker). */
@ApiSurface('store', 'cart')
@Controller('cart')
export class StoreApplicableCodesController {
  constructor(private readonly deals: DealsService) {}

  @Get('applicable-codes')
  @ApiEndpoint({
    id: 'store.cart.applicableCodes',
    summary: 'List my codes that this cart accepts',
    description:
      'The codes I hold — saved from deals or assigned to me — that pass the same checks as entering them on the ' +
      'cart, each with the saving the checkout preview gives once it is entered (the checkout prices the cart with the ' +
      'code added; nothing is written and no attempt is counted). `best` marks the highest saving, `conflictsWith` the ' +
      'other codes it cannot be combined with. Codes that do not apply yet come in `notYet` with the reason in words. ' +
      'Expired, disabled, used-up codes are left out. `maxCodes` is `promotions.max_codes_per_cart` (D-452).',
    implements: ['D-053', 'D-452', 'D-481'],
  })
  @ApiSuccess(200, {
    description: 'Codes for this cart',
    type: ApplicableCodesDto,
    example: APPLICABLE_CODES_EXAMPLE,
  })
  @ApiStandardErrors('validation.failed')
  applicable(
    @CurrentActor() actor: Actor,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<ApplicableCodesDto> {
    if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
    const who: CartActor = { actor, customerUserId: actor.userId, channel: 'web', csUserId: null };
    return this.deals.applicableCodes(who, resolveLanguage(acceptLanguage));
  }
}
