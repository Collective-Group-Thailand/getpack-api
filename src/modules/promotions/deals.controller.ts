import { CurrentActor, OptionalActor, Public } from '@common/auth/auth.decorators';
import { type Actor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { IfMatch } from '@common/etag/etag.interceptor';
import { resolveLanguage } from '@common/i18n/language';
import {
  ApiConcurrency,
  ApiEndpoint,
  ApiEtag,
  ApiStandardErrors,
  ApiSuccess,
} from '@common/openapi/decorators';
import { CART_EXAMPLE, CartDto } from '@modules/carts/carts.dto';
import { type CartActor, cartEtag } from '@modules/carts/carts.service';
import { CartFigures } from '@modules/checkout/cart-figures.service';
import { LoyaltySurface } from '@modules/loyalty/loyalty-surfaces.service';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import { type Response } from 'express';

import {
  AddBundleDto,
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

const DECISIONS = ['D-481', 'D-053', 'D-486', 'D-494'];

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
  constructor(
    private readonly deals: DealsService,
    private readonly figures: CartFigures,
  ) {}

  @Get()
  @Public()
  @LoyaltySurface('deals')
  @deviceHeader
  @ApiEndpoint({
    id: 'store.promotions.listPublic',
    summary: 'List public deals',
    description:
      'Promotions Marketing made public that are active and inside their dates (a hidden promotion is never served), ' +
      'as cards: headline, benefit in words, main conditions, end date with a static "ending soon" label under 72 h ' +
      '(no countdown, D-481), the code when the deal has one shared code. `tab` filters (`for_you`: the deals whose ' +
      'audience I match and deals for product types I ordered — signed out: new-customer deals and deals with no ' +
      'audience, D-494; `points`: the reward catalogue as `kind: reward` cards with a `reward` block linking to ' +
      '`/account/points/redeem#<code>`, D-498 — other tabs never contain rewards and `counts.points` is their number); ' +
      '`matching_only` deals are left out for anonymous and non-matching ' +
      'callers; bundle deals carry `bundle` (items priced today, VAT incl.); `productTypeCode` keeps the deals that ' +
      'concern a product type (PDP badge); `ref` ' +
      "records a sales agent's share-link attribution and is echoed in `shareUrl`. Visitors get a response cached up " +
      'to 60 s; a signed-in customer gets `myStatus` per deal. Text in the `Accept-Language` language (Thai fallback). 404 `loyalty.feature_disabled` while the deals ' +
      'surface is off for the caller (D-509, D-510); `tab=points` is empty while `redeem` is off.',
    implements: [...DECISIONS, 'D-498', 'D-509'],
  })
  @ApiSuccess(200, { description: 'Deals', type: DealListDto, example: DEAL_LIST_EXAMPLE })
  @ApiStandardErrors('validation.failed', 'loyalty.feature_disabled')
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
  @LoyaltySurface('deals')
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
  @ApiStandardErrors('http.not_found', 'validation.failed', 'loyalty.feature_disabled')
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
  @LoyaltySurface('deals')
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
    'loyalty.feature_disabled',
  )
  save(
    @CurrentActor() actor: Actor,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
  ): Promise<DealSavedDto> {
    if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
    return this.deals.save(actor, promotionId);
  }

  @Post(':promotionId/actions/add-bundle')
  @ApiParam({ name: 'promotionId', format: 'uuid' })
  @ApiEndpoint({
    id: 'store.promotions.addBundle',
    summary: 'Add a bundle deal to my cart',
    description:
      'Saves one quotation per bundle item from its preset (the same engine as `store.quotes.save`) and adds every ' +
      'option to my cart in one transaction (D-494, "เพิ่มชุดนี้ลงตะกร้า"); `items` gives the design option per item ' +
      '(default `own_file`). The engine decides the bundle discount at checkout — no price is promised by the add. ' +
      '`X-Added-Item-Ids` lists the cart items added. 404 when the deal is not shown to me (hidden, ended, ' +
      '`matching_only` and I do not match); `promotions.bundle_unavailable` names the items that no longer price.',
    implements: ['D-494', 'D-153', 'D-051'],
  })
  @ApiConcurrency({ optional: true })
  @ApiEtag()
  @ApiBody({
    type: AddBundleDto,
    examples: {
      default: {
        value: {
          items: [{ designOption: 'own_file' }, { designOption: 'hired_design', designNote: 'ใช้โลโก้เดิม' }],
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Cart',
    headers: {
      'X-Added-Item-Ids': {
        description: 'Comma-separated ids of the cart items added',
        schema: { type: 'string' },
      },
    },
  })
  @ApiSuccess(201, { description: 'Cart', type: CartDto, example: CART_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'promotions.not_bundle',
    'promotions.bundle_unavailable',
    'cart.item_exists',
    'cart.design_option_unavailable',
    'cart.mockup_price_unavailable',
    'quotes.not_live',
  )
  async addBundle(
    @CurrentActor() actor: Actor,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
    @IfMatch() ifMatch: string | undefined,
    @Body() body: AddBundleDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CartDto> {
    if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
    const who: CartActor = { actor, customerUserId: actor.userId, channel: 'web', csUserId: null };
    const { cart, itemIds } = await this.deals.addBundle(who, promotionId, ifMatch, body.items ?? []);
    res.setHeader('ETag', cartEtag(cart));
    res.setHeader('X-Added-Item-Ids', itemIds.join(','));
    return this.figures.view(cart);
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
