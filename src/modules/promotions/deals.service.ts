import { type UserActor } from '@common/context/actor';
import { sha256 } from '@common/crypto/hashing';
import { DomainException } from '@common/errors/domain.exception';
import { formatMoney, MoneyDecimal, type MoneyValue } from '@common/money/money';
import { bangkokDate, toBangkokIso } from '@common/time/bangkok';
import { AppConfig } from '@config/app-config';
import { PrismaService, type Tx } from '@database/prisma.service';
import { REDIS } from '@database/redis.module';
import { type Prisma } from '@generated/prisma/client';
import { cartLimits } from '@modules/carts/cart-settings';
import { type CartActor, CartsService } from '@modules/carts/carts.service';
import { imageUrl } from '@modules/catalog/store/store-catalog.service';
import { type CheckoutDraft } from '@modules/checkout/checkout.extensions';
import { CheckoutService } from '@modules/checkout/checkout.service';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { RewardsService } from '@modules/loyalty/rewards.service';
import { SavedQuotesService } from '@modules/quotes/saved-quotes.service';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';
import { type Redis } from 'ioredis';

import { type Audience, type AudienceFacts, forYouOf, loadAudienceFacts, matchesAudience } from './audience';
import { BundlePricingService } from './bundle-pricing.service';
import {
  conflicts,
  dealBenefit,
  dealConditions,
  type DealConditionsV1,
  type DealTab,
  effectiveEnd,
  endingSoon,
  inTab,
  type Lang,
  matchesProductType,
  myStatusOf,
  NOT_YET_REASONS,
  notYetText,
  probeOutcome,
  tabCounts,
} from './deals';
import {
  type ApplicableCodeDto,
  type ApplicableCodesDto,
  type DealDetailDto,
  type DealDto,
  type DealListDto,
  type NotYetCodeDto,
} from './deals.dto';
import { couponReason, livePromotionWhere } from './promotion-checkout.extension';
import { MAX_CART_CODES } from './promotion-codes.service';
import { localised, readDisplay } from './promotion-display';
import { BUNDLE_STACK_GROUP } from './promotion-schemas';

const DEAL_INCLUDE = {
  campaign: true,
  heroImage: { select: { publicId: true } },
} as const satisfies Prisma.PromotionInclude;
type DealRow = Prisma.PromotionGetPayload<{ include: typeof DEAL_INCLUDE }>;

/** Anonymous list responses are cached this long (contract: 60 s; a deal appears within 60 s of activation). */
export const DEAL_LIST_CACHE_SECONDS = 60;
/** Held codes evaluated against one cart (each is one checkout preview). */
const MAX_PROBED_CODES = 10;

/** A visitor of the deals surface: the signed-in customer (if any) and the device id header (if any). */
export interface DealVisitor {
  customerUserId: bigint | null;
  deviceId: string | null;
}

/**
 * Promotions that a store surface may show at `at` (PLAN §3.5.1): visibility `public` (and `unlisted` when reached by
 * its link), active, inside its own and its campaign's window, a coupon or automatic promotion with a slug and not
 * owned by the system. A `hidden` promotion never matches — it is never served.
 */
export function shownWhere(at: Date, opts: { byLink?: boolean } = {}): Prisma.PromotionWhereInput {
  return {
    ...livePromotionWhere(at),
    visibility: opts.byLink ? { in: ['public', 'unlisted'] } : 'public',
    kind: { in: ['coupon', 'automatic'] },
    systemKey: null,
    slug: { not: null },
  };
}

interface CustomerFacts {
  saved: Set<bigint>;
  used: Map<bigint, number>;
  orderGroups: number;
  returning: boolean;
}

/**
 * The store's deals (P1.5, API-CHANGES-P15.md): public cards and the deal page, saving a deal's code to the wallet,
 * the agent `?ref=` attribution, deal views, and the codes a customer holds that the current cart accepts — evaluated
 * by the checkout itself so the saving shown is the discount the code gives once entered (gate 9).
 */
@Injectable()
export class DealsService {
  private readonly logger = new Logger(DealsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly carts: CartsService,
    private readonly checkout: CheckoutService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly bundles: BundlePricingService,
    private readonly quotes: SavedQuotesService,
    private readonly rewards: RewardsService,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
  ) {}

  // --- public list and page --------------------------------------------------------------------------------------

  async list(
    visitor: DealVisitor,
    q: { tab?: DealTab; productTypeCode?: string; ref?: string },
    lang: Lang,
    at = new Date(),
  ): Promise<DealListDto> {
    if (q.ref) await this.attribute(q.ref, null, visitor);
    let cards: DealDto[];
    if (visitor.customerUserId === null) {
      const key = `getpack:deals:list:${lang}:${q.productTypeCode ?? '*'}`;
      const cached = await this.redis.get(key).catch(() => null);
      if (cached) cards = JSON.parse(cached) as DealDto[];
      else {
        cards = await this.cards(await this.shownRows(at, q.productTypeCode), lang, null, at);
        await this.redis
          .set(key, JSON.stringify(cards), 'EX', DEAL_LIST_CACHE_SECONDS)
          .catch(() => undefined);
      }
    } else {
      cards = await this.cards(await this.shownRows(at, q.productTypeCode), lang, visitor.customerUserId, at);
    }
    // D-494: `matching_only` deals were left out by `cards` for anonymous and non-matching callers (also in `all`).
    const withRef = cards.map((c) => ({ ...c, shareUrl: this.shareUrl(c.slug, q.ref) }));
    // P3 (D-498): the points tab lists the reward catalogue the caller may see (costs for visitors, status signed in).
    // D-509: no reward cards (and `counts.points` 0) while the redeem surface is off for the caller.
    const redeemOpen = this.surfaces ? await this.surfaces.openFor(visitor.customerUserId, 'redeem') : true;
    const rewards = redeemOpen ? await this.rewardCards(visitor.customerUserId, lang, at) : [];
    const tab = q.tab ?? 'all';
    return {
      items: tab === 'points' ? rewards : inTab(withRef, tab),
      counts: tabCounts(withRef, rewards.length),
    };
  }

  async detail(visitor: DealVisitor, slug: string, ref: string | undefined, lang: Lang, at = new Date()) {
    const row = await this.prisma.promotion.findFirst({
      where: { ...shownWhere(at, { byLink: true }), slug },
      include: DEAL_INCLUDE,
    });
    if (!row) throw new DomainException('http.not_found');
    // D-494: a matching-only deal answers 404 to anonymous and non-matching callers (no sitemap, no JSON-LD).
    const [card] = await this.cards([row], lang, visitor.customerUserId, at);
    if (!card) throw new DomainException('http.not_found');
    if (ref) await this.attribute(ref, row.id, visitor);
    await this.countView(row.id, at);
    const dto: DealDetailDto = {
      ...card,
      shareUrl: this.shareUrl(row.slug!, ref),
      faq: this.faq(card, lang),
    };
    return dto;
  }

  // --- save to the wallet ----------------------------------------------------------------------------------------

  async save(actor: UserActor, promotionPublicId: string, at = new Date()): Promise<{ myStatus: 'saved' }> {
    return this.prisma.withTx(async (tx) => {
      const row = await tx.promotion.findFirst({
        where: { ...shownWhere(at, { byLink: true }), publicId: promotionPublicId },
        include: DEAL_INCLUDE,
      });
      if (!row) throw new DomainException('http.not_found');
      const codes = await this.singleCodes(tx, [row.id]);
      const code = codes.get(row.id);
      if (!code) throw new DomainException('promotions.not_saveable', { params: { reason: 'no_code' } });
      const coupon = await tx.couponCode.findUniqueOrThrow({
        where: { id: code.id },
        include: { promotion: { include: { campaign: true } } },
      });
      const reason = couponReason(coupon, actor.userId, at);
      if (reason) throw new DomainException('promotions.not_saveable', { params: { reason } });
      const facts = await this.customerFacts(tx, actor.userId, [row.id], [code.id]);
      if (facts.saved.has(code.id)) throw new DomainException('promotions.already_saved');
      const audience = (row.conditions as { audience?: Audience } | null)?.audience;
      const audienceMatch = audience
        ? matchesAudience(audience, await loadAudienceFacts(tx, actor.userId, at))
        : true;
      if (!audienceMatch && readDisplay(row.display).listing === 'matching_only')
        throw new DomainException('http.not_found');
      const status = myStatusOf({
        hasCode: true,
        saved: false,
        usedCount: facts.used.get(row.id) ?? 0,
        usageLimitPerCustomer: row.usageLimitPerCustomer,
        conditions: row.conditions,
        customer: facts,
        audienceMatch,
      });
      if (status.status !== 'claimable')
        throw new DomainException('promotions.not_saveable', {
          params: { reason: status.reason ?? status.status ?? 'not_claimable' },
        });
      await tx.customerSavedCoupon.create({
        data: { userId: actor.userId, couponCodeId: code.id, savedAt: at },
      });
      const event = await this.events.record(
        tx,
        {
          type: 'promotion.saved',
          aggregateType: 'promotion',
          aggregateId: row.publicId,
          payload: { promotionId: row.publicId, customerId: actor.publicId },
        },
        actor,
      );
      await this.activity.record(tx, {
        aggregateType: 'promotion',
        aggregatePublicId: row.publicId,
        action: 'promotion.saved',
        messageKey: 'activity.promotion.saved',
        messageParams: { promotionId: row.publicId },
        visibility: ['internal'],
        domainEventId: event.id,
        actor,
      });
      return { myStatus: 'saved' as const };
    });
  }

  // --- held codes against the cart ---------------------------------------------------------------------------------

  /**
   * The codes I hold (saved or assigned to me) that the current cart accepts, each with the saving the checkout
   * preview gives once it is entered: every code is priced by `CheckoutService.price` with the code added as if
   * entered (`probeCouponCodeIds`) — the same candidates, code checks, usage limits, engine and margin guard as manual
   * entry. Codes that are expired, disabled, used up or someone else's are not listed.
   */
  async applicableCodes(who: CartActor, lang: Lang, at = new Date()): Promise<ApplicableCodesDto> {
    const maxCodes = (await cartLimits(this.settings, at)).maxCodes ?? MAX_CART_CODES;
    const userId = who.customerUserId;
    const held = await this.prisma.couponCode.findMany({
      where: { OR: [{ assignedUserId: userId }, { savedBy: { some: { userId } } }] },
      include: { promotion: { include: DEAL_INCLUDE } },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
    });
    const usable = held.filter((c) => couponReason(c, userId, at) === null).slice(0, MAX_PROBED_CODES);
    const headline = (p: DealRow) => localised(readDisplay(p.display).headline, lang) ?? p.name;
    const notYet = (c: (typeof usable)[number], reason: string, gap = {}): NotYetCodeDto => ({
      code: c.code,
      promotionId: c.promotion.publicId,
      headline: headline(c.promotion),
      reason,
      reasonText: notYetText(reason, lang, gap),
    });
    const cart = await this.carts.get(who);
    if (usable.length === 0) return { applicable: [], notYet: [], maxCodes };
    if (cart.items.length === 0)
      return { applicable: [], notYet: usable.map((c) => notYet(c, 'cart_empty')), maxCodes };
    const onCart = new Set(cart.codes.map((c) => c.couponCodeId).filter((id): id is bigint => id !== null));
    const applicable: (ApplicableCodeDto & { amount: MoneyValue })[] = [];
    const rejected: NotYetCodeDto[] = [];
    for (const c of usable) {
      if (!onCart.has(c.id) && cart.codes.length >= maxCodes) {
        rejected.push(notYet(c, 'too_many_codes'));
        continue;
      }
      let draft: CheckoutDraft;
      try {
        draft = await this.checkout.price(who, {}, at, { couponCodeIds: [c.id] });
      } catch (error) {
        if (!(error instanceof DomainException)) throw error;
        rejected.push(notYet(c, 'cart_unavailable'));
        continue;
      }
      const outcome = probeOutcome(draft, c.promotion.publicId, c.code);
      if (outcome.applied) {
        applicable.push({
          code: c.code,
          promotionId: c.promotion.publicId,
          headline: headline(c.promotion),
          benefitSummary: dealBenefit(c.promotion.benefit, lang).summary,
          saving: formatMoney(outcome.amount),
          stackGroup: c.promotion.stackGroup,
          stacking: c.promotion.stacking,
          conflictsWith: [],
          best: false,
          onCart: onCart.has(c.id),
          amount: outcome.amount,
        });
      } else {
        const reason = NOT_YET_REASONS[outcome.reason] ?? outcome.reason;
        rejected.push(notYet(c, reason, gapOf(reason, c.promotion.conditions, draft)));
      }
    }
    for (const a of applicable)
      a.conflictsWith = applicable.filter((b) => b !== a && conflicts(a, b)).map((b) => b.code);
    const top = applicable.reduce<(typeof applicable)[number] | null>(
      (best, a) => (best === null || a.amount.gt(best.amount) ? a : best),
      null,
    );
    if (top && top.amount.gt(0)) top.best = true;
    return {
      applicable: applicable.map(({ amount: _amount, ...dto }) => dto),
      notYet: rejected,
      maxCodes,
    };
  }

  // --- bundles (D-494) ---------------------------------------------------------------------------------------------

  /**
   * `store.promotions.addBundle`: saves one quotation per bundle item from its preset (the quotation engine, as
   * `store.quotes.save`) and adds every option to my cart in one transaction (`If-Match` of the cart). The engine
   * decides the discount at checkout; nothing is promised here.
   */
  async addBundle(
    who: CartActor,
    promotionPublicId: string,
    ifMatch: string | undefined,
    choices: {
      designOption?: 'own_file' | 'online_designer' | 'hired_design' | 'free_design';
      designNote?: string;
    }[],
    at = new Date(),
  ) {
    const row = await this.prisma.promotion.findFirst({
      where: { ...shownWhere(at, { byLink: true }), publicId: promotionPublicId },
      include: DEAL_INCLUDE,
    });
    if (!row) throw new DomainException('http.not_found');
    const display = readDisplay(row.display);
    const conditions = (row.conditions ?? {}) as DealConditionsV1;
    if (display.listing === 'matching_only') {
      const facts = await loadAudienceFacts(this.prisma, who.customerUserId, at);
      if (!matchesAudience(conditions.audience, facts)) throw new DomainException('http.not_found');
    }
    const items = display.bundle?.items ?? [];
    if (
      (conditions.cartProductTypeCountGte ?? 0) < 2 ||
      row.stackGroup !== BUNDLE_STACK_GROUP ||
      items.length === 0
    )
      throw new DomainException('promotions.not_bundle');
    const saved: { quoteId: string; quoteOptionId: string }[] = [];
    const errors: { path: string; code: string; message: string }[] = [];
    for (const [i, item] of items.entries()) {
      try {
        const quote = await this.quotes.save({ kind: 'customer', userId: who.customerUserId }, 'web', {
          productTypeCode: item.productTypeCode,
          configuration: { ...item.configuration, quantities: [item.quantity] },
        });
        const option = quote.options.find((o) => o.quantity === item.quantity) ?? quote.options[0];
        if (!option) throw new DomainException('quotes.nothing_to_save');
        saved.push({ quoteId: quote.publicId, quoteOptionId: option.publicId });
      } catch (error) {
        if (!(error instanceof DomainException)) throw error;
        errors.push({
          path: `items[${i}]`,
          code: error.code,
          message: 'this item cannot be priced right now',
        });
      }
    }
    if (errors.length) throw new DomainException('promotions.bundle_unavailable', { errors });
    return this.carts.addItems(
      who,
      ifMatch,
      saved.map((s, i) => ({
        quoteId: s.quoteId,
        quoteOptionId: s.quoteOptionId,
        designOption: choices[i]?.designOption ?? 'own_file',
        designNote: choices[i]?.designNote ?? null,
      })),
    );
  }

  // --- attribution and views ---------------------------------------------------------------------------------------

  /**
   * Records an agent's `?ref=` code seen by this visitor (PLAN §3.5.3 "Agent"): one row per agent × deal × visitor,
   * counted on repeat. An unknown or inactive agent code, or a visitor with neither an account nor a device id, records
   * nothing. The raw device id is never stored (SHA-256). Never fails the page.
   */
  async attribute(ref: string, promotionId: bigint | null, visitor: DealVisitor): Promise<boolean> {
    try {
      const agent = await this.prisma.salesAgent.findUnique({ where: { code: ref.toUpperCase() } });
      if (!agent || agent.status !== 'active') return false;
      const session = visitor.deviceId ? sha256(`deal-session:${visitor.deviceId}`) : null;
      if (visitor.customerUserId === null && session === null) return false;
      await this.prisma.$executeRaw`
        INSERT INTO promotion_ref_attributions (promotion_id, agent_id, agent_code, customer_user_id, session_hash)
        VALUES (${promotionId}, ${agent.id}, ${agent.code}, ${visitor.customerUserId}, ${session})
        ON CONFLICT (agent_id, (COALESCE(promotion_id, 0)), (COALESCE(customer_user_id, 0)), (COALESCE(session_hash, ''::bytea)))
        DO UPDATE SET hits = promotion_ref_attributions.hits + 1, last_seen_at = now()`;
      return true;
    } catch (error) {
      this.logger.warn(`deal attribution not recorded: ${(error as Error).message}`);
      return false;
    }
  }

  private async countView(promotionId: bigint, at: Date): Promise<void> {
    const day = bangkokDate(at);
    await this.prisma.$executeRaw`
      INSERT INTO promotion_daily_stats (promotion_id, day, views) VALUES (${promotionId}, ${day}::date, 1)
      ON CONFLICT (promotion_id, day) DO UPDATE SET views = promotion_daily_stats.views + 1`.catch(
      (error: Error) => this.logger.warn(`deal view not counted: ${error.message}`),
    );
  }

  // --- helpers -----------------------------------------------------------------------------------------------------

  private async shownRows(at: Date, productTypeCode?: string): Promise<DealRow[]> {
    const rows = await this.prisma.promotion.findMany({
      where: shownWhere(at),
      include: DEAL_INCLUDE,
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    if (!productTypeCode) return rows;
    const type = await this.prisma.productType.findUnique({
      where: { code: productTypeCode },
      include: { category: { select: { code: true } } },
    });
    if (!type) return [];
    return rows.filter((r) => matchesProductType(r.conditions, type.code, type.category.code));
  }

  /** The one shared code of each single-code coupon promotion (none for bulk or per-customer codes). */
  private async singleCodes(
    db: Tx,
    promotionIds: bigint[],
  ): Promise<Map<bigint, { id: bigint; code: string }>> {
    const rows = await db.couponCode.findMany({
      where: {
        promotionId: { in: promotionIds },
        promotion: { kind: 'coupon' },
        assignedUserId: null,
        status: 'active',
        OR: [{ batchId: null }, { batch: { kind: 'single' } }],
      },
      select: { id: true, code: true, promotionId: true },
    });
    const byPromotion = new Map<bigint, { id: bigint; code: string }[]>();
    for (const r of rows) byPromotion.set(r.promotionId, [...(byPromotion.get(r.promotionId) ?? []), r]);
    return new Map(
      [...byPromotion].filter(([, list]) => list.length === 1).map(([id, list]) => [id, list[0]!] as const),
    );
  }

  private async customerFacts(
    db: Tx,
    userId: bigint,
    promotionIds: bigint[],
    couponIds: bigint[],
  ): Promise<CustomerFacts> {
    const [saved, counters, groups] = await Promise.all([
      couponIds.length
        ? db.customerSavedCoupon.findMany({ where: { userId, couponCodeId: { in: couponIds } } })
        : Promise.resolve([]),
      db.promotionUsageCounter.findMany({
        where: { promotionId: { in: promotionIds }, customerKey: userId },
      }),
      db.orderGroup.findMany({
        where: { customerUserId: userId, status: { not: 'cancelled' } },
        select: { status: true },
      }),
    ]);
    return {
      saved: new Set(saved.map((s) => s.couponCodeId)),
      used: new Map(counters.map((c) => [c.promotionId, c.usedCount])),
      orderGroups: groups.length,
      // As the checkout's promotion context counts a returning customer.
      returning: groups.some((g) => !['waiting_payment', 'pending_company_approval'].includes(g.status)),
    };
  }

  private async cards(
    rows: DealRow[],
    lang: Lang,
    customerUserId: bigint | null,
    at: Date,
  ): Promise<DealDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const codes = await this.singleCodes(this.prisma, ids);
    const typeCodes = [
      ...new Set(rows.flatMap((r) => ((r.conditions ?? {}) as DealConditionsV1).productTypeCodes ?? [])),
    ];
    const types = typeCodes.length
      ? await this.prisma.productType.findMany({
          where: { code: { in: typeCodes } },
          select: { code: true, nameTh: true, nameEn: true },
        })
      : [];
    const names = new Map(types.map((t) => [t.code, { th: t.nameTh, en: t.nameEn }]));
    const facts =
      customerUserId === null
        ? null
        : await this.customerFacts(
            this.prisma,
            customerUserId,
            ids,
            [...codes.values()].map((c) => c.id),
          );
    const audienceFacts: AudienceFacts | null =
      customerUserId === null ? null : await loadAudienceFacts(this.prisma, customerUserId, at);
    // D-494: a matching-only deal is never shown to anonymous or non-matching callers.
    const visible = rows.filter((r) => {
      if (readDisplay(r.display).listing !== 'matching_only') return true;
      const audience = (r.conditions as DealConditionsV1 | null)?.audience as Audience | undefined;
      return audienceFacts !== null && audience !== undefined && matchesAudience(audience, audienceFacts);
    });
    const bundles = new Map<bigint, DealDto['bundle']>();
    for (const r of visible) {
      const display = readDisplay(r.display);
      const c = (r.conditions ?? {}) as DealConditionsV1;
      if (!display.bundle?.items.length || (c.cartProductTypeCountGte ?? 0) < 2) continue;
      const priced = await this.bundles.card(r, display.bundle.items, lang);
      bundles.set(
        r.id,
        priced
          ? {
              items: priced.items.map(({ net: _net, vatPct: _vat, ...item }) => item),
              estimatedSaving: priced.estimatedSaving,
            }
          : null,
      );
    }
    const cards = visible.map((r): DealDto & { priority: number } => {
      const display = readDisplay(r.display);
      const code = codes.get(r.id) ?? null;
      const ends = effectiveEnd(r);
      const conditions = (r.conditions ?? {}) as DealConditionsV1;
      const audience = conditions.audience as Audience | undefined;
      const forYou = forYouOf({ audience, productTypeCodes: conditions.productTypeCodes }, audienceFacts);
      const status = facts
        ? myStatusOf({
            hasCode: code !== null,
            saved: code !== null && facts.saved.has(code.id),
            usedCount: facts.used.get(r.id) ?? 0,
            usageLimitPerCustomer: r.usageLimitPerCustomer,
            conditions: r.conditions,
            customer: facts,
            audienceMatch: audience ? matchesAudience(audience, audienceFacts) : true,
          })
        : { status: null, reason: null };
      return {
        id: r.publicId,
        slug: r.slug!,
        featured: display.featured,
        headline: localised(display.headline, lang) ?? r.name,
        subline: localised(display.subline, lang),
        badge: localised(display.badge, lang),
        benefit: dealBenefit(r.benefit, lang),
        conditions: dealConditions(r.conditions, r.stacking, lang, names),
        productTypeCodes: ((r.conditions ?? {}) as DealConditionsV1).productTypeCodes ?? [],
        code: code?.code ?? null,
        startsAt: toBangkokIso(r.startsAt),
        endsAt: ends ? toBangkokIso(ends) : null,
        endingSoon: endingSoon(ends, at),
        terms: localised(display.terms, lang),
        heroImageUrl: imageUrl(r.heroImage?.publicId),
        myStatus: status.status,
        notEligibleReason: status.reason,
        shareUrl: this.shareUrl(r.slug!),
        forYou: forYou.forYou,
        forYouReason: forYou.reason,
        bundle: bundles.get(r.id) ?? null,
        kind: 'promotion',
        benefitText: dealBenefit(r.benefit, lang).summary,
        reward: null,
        href: null,
        priority: r.priority,
      };
    });
    cards.sort(
      (a, b) =>
        Number(b.featured) - Number(a.featured) ||
        a.priority - b.priority ||
        (a.endsAt ?? '9999').localeCompare(b.endsAt ?? '9999'),
    );
    return cards.map(({ priority: _priority, ...card }) => card);
  }

  /** Reward-catalogue items as deal cards (`kind: reward`), linking to the redeem page; never a factory word. */
  private async rewardCards(customerUserId: bigint | null, lang: Lang, at: Date): Promise<DealDto[]> {
    const { items } = await this.rewards.list(customerUserId, lang, at);
    const web = (this.config.get('STOREFRONT_BASE_URL') ?? 'https://www.getpack.invalid').replace(/\/$/, '');
    const rows = await this.prisma.rewardCatalogItem.findMany({
      where: { publicId: { in: items.map((i) => i.id) } },
      select: { publicId: true, value: true, activeFrom: true, activeTo: true },
    });
    const byId = new Map(rows.map((r) => [r.publicId, r]));
    return items.map((i): DealDto => {
      const row = byId.get(i.id);
      const href = `/account/points/redeem#${i.code}`;
      return {
        kind: 'reward',
        id: i.id,
        slug: `reward-${i.code}`,
        featured: false,
        headline: i.name,
        subline: i.description,
        badge: null,
        benefit: dealBenefit(row?.value ?? {}, lang),
        conditions: i.conditions.map((value) => ({ label: lang === 'th' ? 'เงื่อนไข' : 'Condition', value })),
        productTypeCodes: [],
        code: null,
        startsAt: toBangkokIso(row?.activeFrom ?? at),
        endsAt: row?.activeTo ? toBangkokIso(row.activeTo) : null,
        endingSoon: false,
        terms: null,
        heroImageUrl: null,
        myStatus: null,
        notEligibleReason: null,
        shareUrl: `${web}${href}`,
        forYou: false,
        forYouReason: null,
        bundle: null,
        benefitText: i.valueText,
        reward: {
          code: i.code,
          costPoints: i.costPoints,
          tierRequired: i.tierRequired,
          canRedeem: i.canRedeem,
          blockedReason: i.blockedReason,
        },
        href,
      };
    });
  }

  private shareUrl(slug: string, ref?: string): string {
    const web = (this.config.get('STOREFRONT_BASE_URL') ?? 'https://www.getpack.invalid').replace(/\/$/, '');
    return `${web}/deals/${slug}${ref ? `?ref=${encodeURIComponent(ref.toUpperCase())}` : ''}`;
  }

  /** The deal page's FAQ (AEO block): how to use it, its terms, until when, VAT — getpack's own words only. */
  private faq(card: DealDto, lang: Lang): { q: string; a: string }[] {
    const th = lang === 'th';
    const until = card.endsAt
      ? new Intl.DateTimeFormat(th ? 'th-TH' : 'en-GB', {
          dateStyle: 'long',
          timeZone: 'Asia/Bangkok',
        }).format(new Date(card.endsAt))
      : null;
    const conditions = card.conditions.map((c) => `${c.label}: ${c.value}`).join(th ? ' · ' : ' · ');
    return [
      {
        q: th ? 'ใช้ดีลนี้อย่างไร' : 'How do I use this deal?',
        a: card.code
          ? th
            ? `กดเก็บโค้ด ${card.code} ไว้ในบัญชี แล้วเลือกใช้ในตะกร้า หรือกรอกโค้ดเองก่อนชำระเงิน`
            : `Save the code ${card.code} to your account and pick it in your cart, or enter it before you pay`
          : th
            ? 'ไม่ต้องใช้โค้ด ส่วนลดคำนวณให้ในตะกร้าเมื่อสินค้าตรงเงื่อนไข'
            : 'No code needed: the discount is worked out in your cart when the items qualify',
      },
      { q: th ? 'เงื่อนไขของดีลนี้' : 'What are the conditions?', a: card.terms ?? conditions },
      {
        q: th ? 'ดีลนี้ใช้ได้ถึงเมื่อไร' : 'Until when is it valid?',
        a: until
          ? th
            ? `ใช้ได้ถึง ${until}`
            : `Until ${until}`
          : th
            ? 'ใช้ได้จนกว่า getpack จะประกาศสิ้นสุดดีล'
            : 'Until getpack announces the end of the deal',
      },
      {
        q: th ? 'ราคาที่เห็นรวม VAT แล้วหรือไม่' : 'Do the prices include VAT?',
        a: th
          ? 'ราคาสินค้าบน getpack รวม VAT แล้ว ยอดส่วนลดแสดงในตะกร้าก่อนชำระเงิน'
          : 'Prices on getpack include VAT; the discount is shown in your cart before you pay',
      },
    ];
  }
}

/** How far the cart is from a quantity or value condition (for the reason text). */
function gapOf(
  reason: string,
  conditions: unknown,
  draft: CheckoutDraft,
): { quantity?: number; amount?: string; productTypes?: number } {
  const c = (conditions ?? {}) as DealConditionsV1;
  if (reason === 'product_type_count' && c.cartProductTypeCountGte) {
    const have = new Set(draft.orders.map((o) => o.productTypeCode)).size;
    return { productTypes: Math.max(c.cartProductTypeCountGte - have, 1) };
  }
  const matching = draft.orders.filter(
    (o) => !c.productTypeCodes?.length || c.productTypeCodes.includes(o.productTypeCode),
  );
  if (reason === 'min_quantity' && c.minQuantity) {
    const most = Math.max(0, ...matching.map((o) => o.quantity));
    return c.minQuantity > most ? { quantity: c.minQuantity - most } : {};
  }
  if (reason === 'min_order_value' && c.minOrderValue) {
    const gross = matching
      .flatMap((o) => o.lines)
      .filter((l) => l.lineType === 'product')
      .reduce((a, l) => a.add(l.grossAmount), new MoneyDecimal(0));
    const gap = new MoneyDecimal(c.minOrderValue).sub(gross);
    return gap.gt(0) ? { amount: formatMoney(gap) } : {};
  }
  return {};
}
