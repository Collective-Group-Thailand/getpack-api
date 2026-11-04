import { DomainException } from '@common/errors/domain.exception';
import { PrismaService } from '@database/prisma.service';
import { grouped, type Lang, matchesProductType } from '@modules/promotions/deals';
import { shownWhere } from '@modules/promotions/deals.service';
import { Injectable } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';

import { currentQuantity, ladderRows, promoHint, UNIT_WORDS } from './quote-ladder';
import { type QuoteOwner, SavedQuotesService } from './saved-quotes.service';

export class LadderRowDto {
  @ApiProperty({ type: 'integer', example: 1000 })
  quantity!: number;

  @ApiProperty({
    example: '13.31',
    description: 'Per piece incl. VAT (D-220) — the quotation option’s own price',
  })
  unitPrice!: string;

  @ApiProperty({ example: false })
  current!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '10',
    description: 'Whole percent cheaper per piece than the current option (rounded down)',
  })
  savingPct!: string | null;
}

export class LadderPromoHintDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000d1501' })
  promotionId!: string;

  @ApiProperty({ example: 'ลดเพิ่ม 10% เมื่อสั่ง ≥ 1,000 ใบ' })
  text!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '11979.00',
    description:
      'Estimate incl. VAT: the product gross of the smallest option reaching the deal’s minimum less its percent ' +
      '(capped), before the checkout margin guard; the cart works out the real discount',
  })
  estimatedTotal!: string | null;
}

export class QuoteLadderDto {
  @ApiProperty({ example: 'ใบ' })
  unit!: string;

  @ApiProperty({ type: 'integer', example: 500 })
  current!: number;

  @ApiProperty({ type: [LadderRowDto] })
  rows!: LadderRowDto[];

  @ApiProperty({ type: LadderPromoHintDto, nullable: true })
  promoHint!: LadderPromoHintDto | null;
}

export const LADDER_EXAMPLE: QuoteLadderDto = {
  unit: 'ใบ',
  current: 500,
  rows: [
    { quantity: 300, unitPrice: '16.20', current: false, savingPct: null },
    { quantity: 500, unitPrice: '14.79', current: true, savingPct: null },
    { quantity: 1000, unitPrice: '13.31', current: false, savingPct: '10' },
  ],
  promoHint: {
    promotionId: '0192f3a0-7c1e-7d2a-9b1f-0000000d1501',
    text: 'ลดเพิ่ม 10% เมื่อสั่ง ≥ 1,000 ใบ',
    estimatedTotal: '11979.00',
  },
};

/** A quotation's volume ladder (P1.5): its own options, never a new price (D-452 (4), D-220). */
@Injectable()
export class QuoteLadderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: SavedQuotesService,
  ) {}

  async ladder(
    owner: QuoteOwner,
    quotePublicId: string,
    asked: number | undefined,
    lang: Lang,
    at = new Date(),
  ) {
    const quote = await this.quotes.get(owner, quotePublicId);
    if (!['saved', 'shared'].includes(quote.status) || quote.validUntil <= at)
      throw new DomainException('quotes.not_live');
    const options = quote.options.map((o) => ({
      quantity: o.quantity,
      unitPrice: o.unitPrice.toString(),
      productGross: o.grossAmount.sub(o.shippingAmount ?? 0).toFixed(2),
    }));
    const inCart =
      owner.kind === 'customer'
        ? (
            await this.prisma.cartItem.findFirst({
              where: { quoteId: quote.id, cart: { customerUserId: owner.userId, status: 'active' } },
              select: { quantity: true },
            })
          )?.quantity
        : undefined;
    const current = currentQuantity(options, asked, inCart);
    if (current === null)
      throw new DomainException('validation.failed', {
        errors: [{ path: 'quantity', code: 'option', message: 'not a quantity of this quotation' }],
      });
    const unitKey = quote.options[0]?.unit ?? 'piece';
    const unit = UNIT_WORDS[unitKey] ?? UNIT_WORDS['piece']!;
    const type = await this.prisma.productType.findUniqueOrThrow({
      where: { id: quote.productTypeId },
      include: { category: { select: { code: true } } },
    });
    const shown = (
      await this.prisma.promotion.findMany({
        where: shownWhere(at),
        select: { publicId: true, conditions: true, benefit: true, display: true },
      })
    ).filter((p) => matchesProductType(p.conditions, type.code, type.category.code));
    const hint = promoHint(
      shown.map((p) => ({
        publicId: p.publicId,
        minQuantity: ((p.conditions ?? {}) as { minQuantity?: number }).minQuantity ?? null,
        benefit: p.benefit,
      })),
      options,
      current,
    );
    const words = lang === 'th' ? unit.th : unit.en;
    return {
      unit: words,
      current,
      rows: ladderRows(options, current),
      promoHint: hint
        ? {
            promotionId: hint.promotionId,
            text:
              lang === 'th'
                ? `ลดเพิ่ม ${hint.pct}% เมื่อสั่ง ≥ ${grouped(hint.minQuantity)} ${words}`
                : `Extra ${hint.pct}% off from ${grouped(hint.minQuantity)} ${words}`,
            estimatedTotal: hint.estimatedTotal,
          }
        : null,
    } satisfies QuoteLadderDto;
  }
}
