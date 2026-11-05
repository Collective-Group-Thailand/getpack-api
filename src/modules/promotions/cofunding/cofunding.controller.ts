import { CurrentActor } from '@common/auth/auth.decorators';
import { Can, CanAny } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { IfMatch } from '@common/etag/etag.interceptor';
import { Idempotent } from '@common/idempotency/idempotent.decorator';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBody, ApiParam } from '@nestjs/swagger';
import { type Response } from 'express';

import {
  CofundingCandidateDto,
  CofundingContributionDto,
  CofundingOfferDto,
  CofundingOfferPartnerDetailDto,
  CofundingOfferPartnerDto,
  CONTRIBUTION_EXAMPLE,
  ContributionListQuery,
  CreateCofundingOfferDto,
  DeclineOfferDto,
  OFFER_EXAMPLE,
  OfferListQuery,
  PARTNER_OFFER_DETAIL_EXAMPLE,
  PARTNER_OFFER_EXAMPLE,
  PartnerOfferListQuery,
  WithdrawOfferDto,
} from './cofunding.dto';
import { CofundingContributionsService } from './cofunding-contributions.service';
import { CofundingOffersService, offerEtag } from './cofunding-offers.service';
import { contributionDto, offerDto, partnerOfferDto, partnerOrderDto } from './cofunding-views';

const DECISIONS = ['D-506'];
const promotionParam = ApiParam({ name: 'promotionId', format: 'uuid' });
const offerParam = ApiParam({ name: 'offerId', format: 'uuid' });

function staff(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'staff') throw new DomainException('auth.forbidden');
  return actor;
}
function partner(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'partner') throw new DomainException('auth.forbidden');
  return actor;
}

@ApiSurface('admin', 'cofundingOffers')
@Controller()
export class AdminCofundingOffersController {
  constructor(private readonly offers: CofundingOffersService) {}

  @Get('promotions/:promotionId/cofunding-candidates')
  @Can('promotions.manage')
  @promotionParam
  @ApiEndpoint({
    id: 'admin.cofundingOffers.candidates',
    summary: 'List the factories a capacity deal can be co-funded by',
    description:
      'Active factories with an active capability for the deal’s product type (D-506), and whether each already has a ' +
      'live offer. No capacity, utilisation or price figure.',
    implements: DECISIONS,
  })
  @ApiPaginated(CofundingCandidateDto, {
    example: {
      factoryId: '0192f3a0-7c1e-7d2a-9b1f-000000000f01',
      name: 'โรงงาน ตัวอย่าง',
      hasLiveOffer: false,
    },
  })
  @ApiStandardErrors(
    'http.not_found',
    'validation.failed',
    'cofunding.deal_not_eligible',
    'loyalty.feature_disabled',
  )
  candidates(@Param('promotionId', ParseUUIDPipe) promotionId: string, @Query() q: PageQuery) {
    return this.offers.candidates(promotionId, q);
  }

  @Get('promotions/:promotionId/cofunding-offers')
  @Can('promotions.read')
  @promotionParam
  @ApiEndpoint({
    id: 'admin.cofundingOffers.list',
    summary: 'List the co-funding offers of a capacity deal',
    description:
      'Every offer with its terms in Thai (`termsText`), status, accrued / cap and orders counted (D-506).',
    implements: DECISIONS,
  })
  @ApiPaginated(CofundingOfferDto, { example: OFFER_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async list(@Param('promotionId', ParseUUIDPipe) promotionId: string, @Query() q: OfferListQuery) {
    const [rows, total] = await this.offers.list(promotionId, q);
    return { data: rows.map(offerDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post('promotions/:promotionId/cofunding-offers')
  @Idempotent()
  @Can('promotions.manage')
  @promotionParam
  @ApiEndpoint({
    id: 'admin.cofundingOffers.create',
    summary: 'Offer a factory to co-fund a capacity deal',
    description:
      'A voluntary offer (D-506): % of the deal discount (1–100) or a fixed amount per order, a total cap and a window ' +
      'inside the deal’s; the factory answers by `respondBy` in the partner portal (`cofunding.offer_proposed` to its ' +
      'owners). One live offer per deal × factory. Only accepted offers count, on the deal’s orders whose job that ' +
      'factory accepted; the share is netted from that order’s payout on its own billing-statement line. Routing never ' +
      'reads offers.',
    implements: DECISIONS,
  })
  @ApiBody({
    type: CreateCofundingOfferDto,
    examples: {
      default: {
        value: {
          factoryId: '0192f3a0-7c1e-7d2a-9b1f-000000000f01',
          mode: 'pct_of_discount',
          sharePct: '40.00',
          fixedAmount: null,
          capAmount: '20000.00',
          validFrom: '2026-11-09T00:00:00+07:00',
          validTo: '2026-11-15T23:59:59+07:00',
          respondBy: '2026-11-07T23:59:59+07:00',
          note: 'ช่วงโรงงานว่างสัปดาห์ที่ 2 ของเดือน',
        },
      },
    },
  })
  @ApiSuccess(201, {
    description: 'Offer',
    type: CofundingOfferDto,
    example: {
      ...OFFER_EXAMPLE,
      status: 'proposed',
      answeredAt: null,
      answeredBy: null,
      accruedAmount: '0.00',
    },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'cofunding.deal_not_eligible',
    'cofunding.offer_exists',
    'cofunding.disabled',
    'loyalty.feature_disabled',
  )
  async create(
    @CurrentActor() actor: Actor,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
    @Body() body: CreateCofundingOfferDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CofundingOfferDto> {
    const row = await this.offers.create(staff(actor), promotionId, body);
    res.setHeader('ETag', offerEtag(row));
    return offerDto(row);
  }

  @Post('cofunding-offers/:offerId/actions/withdraw')
  @HttpCode(200)
  @Can('promotions.manage')
  @offerParam
  @ApiEndpoint({
    id: 'admin.cofundingOffers.withdraw',
    summary: 'Withdraw a co-funding offer',
    description:
      'From `proposed` or `accepted`, with a reason (≥ 10 characters) and `If-Match` (D-506). Orders placed after now no ' +
      'longer count; shares already accrued stay and follow their orders. The factory is told.',
    implements: DECISIONS,
  })
  @ApiBody({
    type: WithdrawOfferDto,
    examples: { default: { value: { reason: 'ดีลถูกยกเลิก ไม่ต้องร่วมสนับสนุน' } } },
  })
  @ApiSuccess(200, {
    description: 'Offer',
    type: CofundingOfferDto,
    example: { ...OFFER_EXAMPLE, status: 'withdrawn', withdrawReason: 'ดีลถูกยกเลิก ไม่ต้องร่วมสนับสนุน' },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'cofunding.invalid_transition',
    'concurrency.stale',
  )
  async withdraw(
    @CurrentActor() actor: Actor,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @IfMatch() ifMatch: string | undefined,
    @Body() body: WithdrawOfferDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CofundingOfferDto> {
    const row = await this.offers.withdraw(staff(actor), offerId, ifMatch, body.reason);
    res.setHeader('ETag', offerEtag(row));
    return offerDto(row);
  }
}

@ApiSurface('admin', 'cofundingContributions')
@Controller('cofunding-contributions')
export class AdminCofundingContributionsController {
  constructor(private readonly contributions: CofundingContributionsService) {}

  @Get()
  @CanAny('promotions.read', 'payables.read')
  @ApiEndpoint({
    id: 'admin.cofundingContributions.list',
    summary: 'List factory co-funding shares',
    description:
      'One row per order × deal (D-506): the deal discount on the lines the job produced, the share, whether a cap cut ' +
      'it, and where it stands — accrued, netted on a billing statement, reversed before netting, refunded after. ' +
      'Read-only for Marketing (`promotions.read`) and Finance (`payables.read`): the shares are netted from factory ' +
      'payouts (D-512).',
    implements: ['D-506', 'D-512'],
  })
  @ApiPaginated(CofundingContributionDto, { example: CONTRIBUTION_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: ContributionListQuery) {
    const [rows, total] = await this.contributions.list(q);
    return { data: rows.map(contributionDto), meta: { page: q.page, perPage: q.perPage, total } };
  }
}

@ApiSurface('partner', 'cofundingOffers')
@Controller('cofunding-offers')
export class PartnerCofundingOffersController {
  constructor(private readonly offers: CofundingOffersService) {}

  @Get()
  @Can('factory_cofunding.read')
  @ApiEndpoint({
    id: 'partner.cofundingOffers.list',
    summary: 'List co-funding offers to my factory',
    description:
      'The offers getpack made to my factories (D-506): the deal, the terms in Thai, the cap and what accrued, the ' +
      'answer window. Voluntary: not answering has no effect on receiving jobs.',
    implements: DECISIONS,
  })
  @ApiPaginated(CofundingOfferPartnerDto, { example: PARTNER_OFFER_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@CurrentActor() actor: Actor, @Query() q: PartnerOfferListQuery) {
    const [rows, total] = await this.offers.listForPartner(actor, q);
    const decide = await this.offers.canDecide(actor);
    return {
      data: rows.map((o) => partnerOfferDto(o, this.offers.nextActions(o, decide))),
      meta: { page: q.page, perPage: q.perPage, total },
    };
  }

  @Get(':offerId')
  @Can('factory_cofunding.read')
  @offerParam
  @ApiEndpoint({
    id: 'partner.cofundingOffers.get',
    summary: 'Get a co-funding offer',
    description:
      'With the latest 50 orders it counted (order and job codes I already see on my jobs, the discount and my share, ' +
      'where it stands, the billing statement it was netted on). No customer, address or price data (D-506).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Offer',
    type: CofundingOfferPartnerDetailDto,
    example: PARTNER_OFFER_DETAIL_EXAMPLE,
  })
  @ApiStandardErrors('http.not_found')
  async get(
    @CurrentActor() actor: Actor,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ): Promise<CofundingOfferPartnerDetailDto> {
    const { offer, orders } = await this.offers.getForPartner(actor, offerId);
    const decide = await this.offers.canDecide(actor);
    return {
      ...partnerOfferDto(offer, this.offers.nextActions(offer, decide)),
      orders: orders.map(partnerOrderDto),
    };
  }

  @Post(':offerId/actions/accept')
  @HttpCode(200)
  @Idempotent()
  @Can('factory_cofunding.decide')
  @offerParam
  @ApiEndpoint({
    id: 'partner.cofundingOffers.accept',
    summary: 'Accept a co-funding offer',
    description:
      'Only while proposed and before `respondBy` (D-506). From then, orders of the deal placed inside the window count ' +
      'when my factory accepts their job; my share is netted from that order’s payout.',
    implements: DECISIONS,
  })
  @ApiBody({
    required: false,
    schema: { type: 'object', properties: {} },
    examples: { default: { value: {} } },
  })
  @ApiSuccess(200, {
    description: 'Offer',
    type: CofundingOfferPartnerDto,
    example: { ...PARTNER_OFFER_EXAMPLE, status: 'accepted', nextActions: [] },
  })
  @ApiStandardErrors(
    'http.not_found',
    'auth.forbidden',
    'cofunding.invalid_transition',
    'cofunding.response_closed',
  )
  async accept(
    @CurrentActor() actor: Actor,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ): Promise<CofundingOfferPartnerDto> {
    return partnerOfferDto(await this.offers.answer(partner(actor), offerId, 'accept'), []);
  }

  @Post(':offerId/actions/decline')
  @HttpCode(200)
  @Idempotent()
  @Can('factory_cofunding.decide')
  @offerParam
  @ApiEndpoint({
    id: 'partner.cofundingOffers.decline',
    summary: 'Decline a co-funding offer',
    description: 'Only while proposed and before `respondBy`, with a reason (≥ 5 characters, D-506).',
    implements: DECISIONS,
  })
  @ApiBody({
    type: DeclineOfferDto,
    examples: { default: { value: { reason: 'ช่วงนี้ต้นทุนวัตถุดิบสูง ขอไม่ร่วมรอบนี้' } } },
  })
  @ApiSuccess(200, {
    description: 'Offer',
    type: CofundingOfferPartnerDto,
    example: { ...PARTNER_OFFER_EXAMPLE, status: 'declined', nextActions: [] },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'auth.forbidden',
    'cofunding.invalid_transition',
    'cofunding.response_closed',
  )
  async decline(
    @CurrentActor() actor: Actor,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() body: DeclineOfferDto,
  ): Promise<CofundingOfferPartnerDto> {
    return partnerOfferDto(await this.offers.answer(partner(actor), offerId, 'decline', body.reason), []);
  }
}
