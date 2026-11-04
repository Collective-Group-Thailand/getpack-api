import { formatMoney, MoneyDecimal } from '@common/money/money';
import { PrismaService } from '@database/prisma.service';
import { REDIS } from '@database/redis.module';
import { CALCULATOR_SALES_UNIT } from '@modules/pricing/quotes/configurations';
import { specLinesFor } from '@modules/quotes/line-summary';
import { SavedQuotesService } from '@modules/quotes/saved-quotes.service';
import { specLabel } from '@modules/quotes/spec-label';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Redis } from 'ioredis';

import { type CartLine, type PromotionBenefit, type PromotionCandidate, standalone } from './promotion-engine';
import { type BundleItem } from './promotion-display';

const D = (v: { toString(): string } | string) => new MoneyDecimal(v.toString());
/** Priced bundle cards are cached this long per promotion version and language. */
const CACHE_SECONDS = 600;
/** Owner of a preview priced for the deals surface (no customer, nothing saved or logged). */
const PREVIEW_OWNER = { kind: 'anonymous', anonymousId: 'deals-bundle-preview' } as const;

const UNIT_WORDS: Record<string, { th: string; en: string }> = {
  piece: { th: 'ชิ้น', en: 'pcs' },
  pouch: { th: 'ใบ', en: 'pouches' },
  job: { th: 'งาน', en: 'jobs' },
};

export interface PricedBundleItem {
  productTypeCode: string;
  productTypeName: string;
  summary: string;
  quantity: number;
  unit: string;
  /** VAT-inclusive (D-220), priced today from the preset. */
  unitPrice: string;
  /** VAT-exclusive product amount (for the saving estimate). */
  net: string;
  vatPct: string;
}

export interface PricedBundle {
  items: PricedBundleItem[];
  /** VAT-exclusive, before the margin guard. */
  estimatedSaving: string;
}

/**
 * D-494 bundle presets priced with the quotation engine (the same pricing as `store.quotes.calculate`): each item's
 * VAT-inclusive unit price and spec summary for the deal card, the saving the promotion's benefit would give on them
 * (VAT-exclusive, before the margin guard: the engine's standalone discount) and, for the publish guard, the items that
 * do not price today. Nothing is saved.
 */
@Injectable()
export class BundlePricingService {
  private readonly logger = new Logger(BundlePricingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: SavedQuotesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** One preset priced, or the reason it does not price. */
  async priceItem(item: BundleItem, lang: 'th' | 'en'): Promise<PricedBundleItem | { error: string }> {
    try {
      const type = await this.prisma.productType.findFirst({
        where: { code: item.productTypeCode, status: 'active' },
        select: { code: true, nameTh: true, nameEn: true, calculatorKey: true },
      });
      if (!type?.calculatorKey) return { error: 'product_type' };
      const configuration = { ...item.configuration, quantities: [item.quantity] };
      const view = await this.quotes.preview(PREVIEW_OWNER, 'web', {
        productTypeCode: item.productTypeCode,
        configuration,
      });
      const step = view.steps.find((s) => s.quantity === item.quantity && s.instant);
      if (!step?.unitPrice || !step.productAmount) return { error: step?.reason ?? 'not_instant' };
      const vatPct = view.vatRatePct ?? '7';
      const lines = await specLinesFor(this.prisma, type.calculatorKey, configuration, view.dimensions);
      const label = lines ? specLabel(lines, type.calculatorKey) : { th: '', en: '' };
      const unitCode = CALCULATOR_SALES_UNIT[type.calculatorKey as keyof typeof CALCULATOR_SALES_UNIT] ?? 'piece';
      const words = UNIT_WORDS[unitCode] ?? { th: unitCode, en: unitCode };
      return {
        productTypeCode: type.code,
        productTypeName: lang === 'en' ? type.nameEn : type.nameTh,
        summary: lang === 'en' ? label.en : label.th,
        quantity: item.quantity,
        unit: lang === 'en' ? words.en : words.th,
        unitPrice: D(step.unitPrice).toFixed(2),
        net: formatMoney(D(step.productAmount).mul(100).div(D(100).add(vatPct))),
        vatPct,
      };
    } catch (error) {
      return { error: (error as { code?: string }).code ?? 'not_priced' };
    }
  }

  /** Indexes of the presets that do not price today (publish guard `bundle_unpriceable`). */
  async unpriceable(items: readonly BundleItem[]): Promise<number[]> {
    const out: number[] = [];
    for (const [i, item] of items.entries())
      if ('error' in (await this.priceItem(item, 'th'))) out.push(i);
    return out;
  }

  /**
   * The bundle as a deal card shows it, cached per promotion version and language; null when an item does not price
   * (the card then shows no bundle and `addBundle` answers `promotions.bundle_unavailable`).
   */
  async card(
    promotion: { publicId: string; rowVersion: number; benefit: unknown; stacking: string; priority: number },
    items: readonly BundleItem[],
    lang: 'th' | 'en',
  ): Promise<PricedBundle | null> {
    const key = `getpack:deals:bundle:${promotion.publicId}:${promotion.rowVersion}:${lang}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as PricedBundle | null;
    const priced: PricedBundleItem[] = [];
    for (const item of items) {
      const p = await this.priceItem(item, lang);
      if ('error' in p) {
        this.logger.warn(`bundle ${promotion.publicId}: ${item.productTypeCode} does not price (${p.error})`);
        return null;
      }
      priced.push(p);
    }
    const bundle = { items: priced, estimatedSaving: estimatedSaving(promotion, priced) };
    await this.redis.set(key, JSON.stringify(bundle), 'EX', CACHE_SECONDS).catch(() => undefined);
    return bundle;
  }
}

/** The promotion's standalone discount on the priced presets (VAT-exclusive, before the margin guard). */
export function estimatedSaving(
  promotion: { publicId: string; benefit: unknown; stacking: string; priority: number },
  items: readonly Pick<PricedBundleItem, 'productTypeCode' | 'quantity' | 'net' | 'vatPct'>[],
): string {
  const lines: CartLine[] = items.map((it, i) => ({
    order: i,
    line: 0,
    lineType: 'product',
    productTypeCode: it.productTypeCode,
    categoryCode: null,
    catalogProductId: null,
    quantity: it.quantity,
    net: it.net,
    vatPct: it.vatPct,
  }));
  const candidate: PromotionCandidate = {
    id: promotion.publicId,
    kind: 'automatic',
    priority: promotion.priority,
    stacking: promotion.stacking as PromotionCandidate['stacking'],
    stackGroup: 'bundle',
    // The saving of the benefit on every item of the bundle (its product condition is the bundle itself).
    conditions: {},
    benefit: promotion.benefit as PromotionBenefit,
    budgetLeft: null,
  };
  return formatMoney([...standalone(candidate, lines).values()].reduce((a, v) => a.add(v), D(0)));
}
