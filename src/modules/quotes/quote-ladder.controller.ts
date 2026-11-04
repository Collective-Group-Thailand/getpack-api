import { OptionalActor, Public } from '@common/auth/auth.decorators';
import { type Actor } from '@common/context/actor';
import { resolveLanguage } from '@common/i18n/language';
import { ApiEndpoint, ApiStandardErrors, ApiSuccess } from '@common/openapi/decorators';
import { ApiSurface } from '@modules/surfaces/surfaces';
import { Controller, Get, Headers, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiParam, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

import { LADDER_EXAMPLE, QuoteLadderDto, QuoteLadderService } from './quote-ladder.service';
import { ownerOf } from './quotes.controller';

export class LadderQuery {
  @ApiPropertyOptional({
    type: 'integer',
    example: 500,
    description:
      'The option in view; default the cart item’s quantity for this quotation, else the smallest option',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  quantity?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The configurator session that saved the quote, when not signed in',
  })
  @IsOptional()
  @IsUUID()
  anonymousId?: string;
}

/** `/v1/store/quotes/{quoteId}/ladder` (P1.5 volume ladder next to the price). */
@ApiSurface('store', 'savedQuotes')
@Controller('quotes')
export class StoreQuoteLadderController {
  constructor(private readonly ladder: QuoteLadderService) {}

  @Get(':quoteId/ladder')
  @Public()
  @ApiParam({ name: 'quoteId', format: 'uuid' })
  @ApiEndpoint({
    id: 'store.quotes.ladder',
    summary: 'Get the volume ladder of my quotation',
    description:
      "The quotation's own quantities with their VAT-inclusive price per piece (D-220), the one in view marked and how " +
      'much cheaper per piece each larger quantity is — the same options the cart’s tier hint uses, no new price ' +
      '(D-452 (4)). `promoHint` names a public deal for this product type that starts at a larger quantity, with an ' +
      'estimate before the checkout margin guard. The owner only (signed in, or the anonymous session that saved it); ' +
      '409 `quotes.not_live` once the price lock has ended (D-051).',
    implements: ['D-452', 'D-220', 'D-051'],
  })
  @ApiSuccess(200, { description: 'Ladder', type: QuoteLadderDto, example: LADDER_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed', 'quotes.not_live')
  get(
    @OptionalActor() actor: Actor | undefined,
    @Param('quoteId', ParseUUIDPipe) quoteId: string,
    @Query() q: LadderQuery,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<QuoteLadderDto> {
    return this.ladder.ladder(
      ownerOf(actor, q.anonymousId),
      quoteId,
      q.quantity,
      resolveLanguage(acceptLanguage),
    );
  }
}
