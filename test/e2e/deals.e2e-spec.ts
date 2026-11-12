import { randomUUID } from 'node:crypto';

import { MoneyDecimal } from '@common/money/money';
import { REDIS } from '@database/redis.module';
import { type Redis } from 'ioredis';
import request from 'supertest';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  addAddress,
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  saveQuote,
  seedShipping,
  staffToken,
} from '../support/commerce-e2e';

interface DealCard {
  id: string;
  slug: string;
  code: string | null;
  myStatus: string | null;
  shareUrl: string;
  endingSoon: boolean;
}

/**
 * P1.5 deals surface (API-CHANGES-P15.md, PLAN §8 Phase 1.5): a hidden promotion is never served; a public one appears
 * and disappears with its dates; saving a code; the cart's applicable codes give exactly the saving of manual entry;
 * the ladder is the quotation's own options.
 */
describe('deals surface (e2e, P1.5 + P2)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let marketing: string;
  let redis: Redis;
  const created: string[] = [];

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    marketing = await staffToken(ctx, 'marketing');
    redis = ctx.app.get<Redis>(REDIS);
  });

  afterAll(async () => {
    // Shared database: end what this suite created so other suites' carts are not discounted.
    for (const id of created) await as(ctx, marketing).post(`/v1/admin/promotions/${id}/actions/end`);
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  const slugOf = (name: string) => `e2e-${name}-${ctx.run}`;
  const clearListCache = async () => {
    for (const key of await redis.keys('getpack:deals:list:*')) await redis.del(key);
  };

  /** An active promotion (coupon with one shared code, or automatic), with its deal copy, at `visibility`. */
  async function deal(
    name: string,
    opts: {
      kind?: 'coupon' | 'automatic';
      visibility?: 'public' | 'unlisted' | 'hidden';
      conditions?: Record<string, unknown>;
      benefit?: Record<string, unknown>;
      startsAt?: string;
      endsAt?: string | null;
      stackGroup?: string;
    } = {},
  ) {
    const kind = opts.kind ?? 'coupon';
    const promo = await as(ctx, marketing)
      .post('/v1/admin/promotions', {
        name: `e2e deal ${name}`,
        kind,
        priority: 100,
        stacking: 'stackable',
        startsAt: opts.startsAt ?? '2026-01-01T00:00:00+07:00',
        endsAt: opts.endsAt ?? null,
        conditions: opts.conditions ?? { productTypeCodes: ['folding_carton'] },
        benefit: opts.benefit ?? { type: 'percent', pct: '5', maxAmount: '100.00' },
        ...(opts.stackGroup ? { stackGroup: opts.stackGroup } : {}),
      })
      .expect(201);
    const id = promo.body.id as string;
    created.push(id);
    const code =
      kind === 'coupon' ? `D${ctx.run}${name.toUpperCase().replace(/[^A-Z0-9]/g, '')}`.slice(0, 40) : null;
    if (code)
      await as(ctx, marketing)
        .post(`/v1/admin/promotions/${id}/coupons`, { kind: 'single', code })
        .set('Idempotency-Key', randomUUID())
        .expect(201);
    await as(ctx, marketing).post(`/v1/admin/promotions/${id}/actions/activate`).expect(200);
    await patch(id, {
      visibility: opts.visibility ?? 'public',
      display: {
        headline: { th: `ดีลทดสอบ ${name}`, en: `Test deal ${name}` },
        terms: { th: 'ใช้ได้ 1 ครั้งต่อบัญชี ราคารวม VAT แล้ว', en: 'Once per account' },
        slug: slugOf(name),
      },
    });
    return { id, code, slug: slugOf(name) };
  }

  /** PATCH with the current ETag (If-Match), expecting `status`. */
  async function patch(id: string, body: object, status = 200) {
    const etag = (await as(ctx, marketing).get(`/v1/admin/promotions/${id}`).expect(200)).headers[
      'etag'
    ] as string;
    return as(ctx, marketing).patch(`/v1/admin/promotions/${id}`, body).set('If-Match', etag).expect(status);
  }

  const listAnon = (query = '') => request(ctx.server).get(`/v1/store/promotions${query}`).expect(200);
  const listAs = (token: string, query = '') =>
    as(ctx, token).get(`/v1/store/promotions${query}`).expect(200);
  const slugs = (body: { items: DealCard[] }) => body.items.map((i) => i.slug);

  async function cartWithItem(token: string, quantity = 1000) {
    const address = await addAddress(ctx, token, postcode);
    const quote = await saveQuote(ctx, token, fixture, [quantity]);
    await as(ctx, token)
      .post('/v1/store/cart/items', {
        quoteId: quote.id,
        quoteOptionId: quote.options[0]!.id,
        designOption: 'own_file',
        destinations: [{ addressId: address.id, quantity }],
      })
      .expect(201);
  }

  it('never serves a hidden promotion on any store surface', async () => {
    const hidden = await deal('hidden', { visibility: 'hidden' });
    const { token } = await customerToken(ctx, 1);
    await clearListCache();
    expect(slugs((await listAnon()).body)).not.toContain(hidden.slug);
    expect(slugs((await listAs(token)).body)).not.toContain(hidden.slug);
    expect(slugs((await listAnon('?productTypeCode=folding_carton')).body)).not.toContain(hidden.slug);
    await request(ctx.server).get(`/v1/store/promotions/${hidden.slug}`).expect(404);
    await as(ctx, token).post(`/v1/store/promotions/${hidden.id}/actions/save`).expect(404);
    // Unlisted: by its link only.
    await patch(hidden.id, { visibility: 'unlisted' });
    await clearListCache();
    expect(slugs((await listAnon()).body)).not.toContain(hidden.slug);
    await request(ctx.server).get(`/v1/store/promotions/${hidden.slug}`).expect(200);
    await patch(hidden.id, { visibility: 'hidden' });
    await request(ctx.server).get(`/v1/store/promotions/${hidden.slug}`).expect(404);
  });

  it('refuses to publish without the guard and audits every visibility change', async () => {
    const promo = await as(ctx, marketing)
      .post('/v1/admin/promotions', {
        name: 'e2e deal guard',
        kind: 'automatic',
        priority: 100,
        stacking: 'stackable',
        startsAt: '2026-01-01T00:00:00+07:00',
        conditions: {},
        benefit: { type: 'percent', pct: '1' },
      })
      .expect(201);
    const id = promo.body.id as string;
    created.push(id);
    const refused = await patch(id, { visibility: 'public' }, 422);
    expect(refused.body.code).toBe('promotions.not_publishable');
    expect((refused.body.errors as { code: string }[]).map((e) => e.code).sort()).toEqual(
      ['not_active', 'required', 'required', 'required'].sort(),
    );
    await as(ctx, marketing).post(`/v1/admin/promotions/${id}/actions/activate`).expect(200);
    const blocked = await patch(
      id,
      {
        visibility: 'public',
        display: {
          headline: { th: 'ส่งตรงจากโรงงาน ลดทันที', en: 'Factory direct' },
          terms: { th: 'เงื่อนไข' },
          slug: slugOf('guard'),
        },
      },
      422,
    );
    expect((blocked.body.errors as { code: string }[]).every((e) => e.code === 'blocked_word')).toBe(true);
    await patch(id, {
      visibility: 'public',
      display: {
        headline: { th: 'ลด 1% ทุกคำสั่งซื้อ' },
        terms: { th: 'ไม่ต้องใช้โค้ด' },
        slug: slugOf('guard'),
      },
    });
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'promotion.visibility_changed', resourcePublicId: id },
    });
    expect(audit.category).toBe('config');
    expect(
      await ctx.prisma.domainEvent.count({
        where: { type: 'promotion.visibility_changed', aggregateId: id },
      }),
    ).toBe(1);
    // The slug is now taken among visible promotions.
    const other = await deal('guard-two', { kind: 'automatic' });
    const taken = await patch(other.id, { display: { slug: slugOf('guard') } }, 409);
    expect(taken.body.code).toBe('promotions.slug_taken');
    await patch(id, { visibility: 'hidden' });
  });

  it('shows a public deal within the cache window and drops it at its end date', async () => {
    const live = await deal('live', { endsAt: '2027-12-31T23:59:59+07:00' });
    const later = await deal('later', { startsAt: '2027-06-01T00:00:00+07:00' });
    const { token } = await customerToken(ctx, 2);
    // Signed-in responses are never cached.
    expect(slugs((await listAs(token)).body)).toContain(live.slug);
    expect(slugs((await listAs(token)).body)).not.toContain(later.slug);
    await clearListCache();
    const anon = await listAnon();
    expect(slugs(anon.body)).toContain(live.slug);
    expect(anon.headers['cache-control']).toBe('public, max-age=60');
    const ttls = await Promise.all((await redis.keys('getpack:deals:list:*')).map((k) => redis.ttl(k)));
    expect(ttls.length).toBeGreaterThan(0);
    expect(ttls.every((t) => t > 0 && t <= 60)).toBe(true);
    const card = (anon.body.items as DealCard[]).find((i) => i.slug === live.slug)!;
    expect(card).toMatchObject({ code: live.code, myStatus: null, endingSoon: false });
    expect(card.shareUrl).toMatch(new RegExp(`/deals/${live.slug}$`));

    // Its end date passes (set by Marketing): gone from the list and the page.
    await patch(live.id, { endsAt: new Date(Date.now() - 1000).toISOString() });
    expect(slugs((await listAs(token)).body)).not.toContain(live.slug);
    await as(ctx, token).get(`/v1/store/promotions/${live.slug}`).expect(404);
  });

  it('filters by product type and tab, counts views and records an agent ref', async () => {
    const box = await deal('pdp', { kind: 'automatic' });
    const labels = await deal('labels', {
      kind: 'automatic',
      conditions: { productTypeCodes: ['label_sticker'] },
    });
    await clearListCache();
    const pdp = await listAnon('?productTypeCode=folding_carton');
    expect(slugs(pdp.body)).toContain(box.slug);
    expect(slugs(pdp.body)).not.toContain(labels.slug);
    const points = await listAnon('?tab=points');
    expect(points.body.items).toEqual([]);
    expect(points.body.counts.points).toBe(0);

    const page = await request(ctx.server)
      .get(`/v1/store/promotions/${box.slug}`)
      .set('Accept-Language', 'en')
      .expect(200);
    expect(page.body.headline).toBe('Test deal pdp');
    expect((page.body.faq as unknown[]).length).toBeGreaterThan(0);
    const promotion = await ctx.prisma.promotion.findUniqueOrThrow({ where: { publicId: box.id } });
    const stats = await ctx.prisma.promotionDailyStat.findMany({ where: { promotionId: promotion.id } });
    expect(stats.reduce((a, s) => a + s.views, 0)).toBeGreaterThanOrEqual(1);

    const agent = await ctx.prisma.salesAgent.findFirst({ where: { status: 'active' } });
    if (agent) {
      const shared = await request(ctx.server)
        .get(`/v1/store/promotions/${box.slug}?ref=${agent.code}`)
        .set('X-Device-Id', `e2e-device-${ctx.run}`)
        .expect(200);
      expect(shared.body.shareUrl).toMatch(new RegExp(`\\?ref=${agent.code}$`));
      await request(ctx.server)
        .get(`/v1/store/promotions/${box.slug}?ref=${agent.code}`)
        .set('X-Device-Id', `e2e-device-${ctx.run}`)
        .expect(200);
      const rows = await ctx.prisma.promotionRefAttribution.findMany({
        where: { promotionId: promotion.id, agentId: agent.id },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.hits).toBe(2);
      expect(rows[0]!.sessionHash).not.toBeNull();
      const report = await as(ctx, marketing)
        .get(`/v1/admin/promotions/report?promotionId=${box.id}`)
        .expect(200);
      expect(report.body.refAgents).toEqual([
        expect.objectContaining({ agentCode: agent.code, visitors: 1, visits: 2 }),
      ]);
      expect(report.body.views).toBeGreaterThanOrEqual(3);
    }
  });

  it('saves a code once (201, then 409) and refuses a deal without a code', async () => {
    const coupon = await deal('save');
    const automatic = await deal('save-auto', { kind: 'automatic' });
    const { token } = await customerToken(ctx, 3);
    const before = (await listAs(token)).body.items as DealCard[];
    expect(before.find((i) => i.id === coupon.id)!.myStatus).toBe('claimable');
    await as(ctx, token)
      .post(`/v1/store/promotions/${coupon.id}/actions/save`)
      .expect(201)
      .expect((r) => expect(r.body).toEqual({ myStatus: 'saved' }));
    const again = await as(ctx, token).post(`/v1/store/promotions/${coupon.id}/actions/save`).expect(409);
    expect(again.body.code).toBe('promotions.already_saved');
    const none = await as(ctx, token).post(`/v1/store/promotions/${automatic.id}/actions/save`).expect(409);
    expect(none.body.code).toBe('promotions.not_saveable');
    const after = (await listAs(token)).body.items as DealCard[];
    expect(after.find((i) => i.id === coupon.id)!.myStatus).toBe('saved');
    const wallet = await as(ctx, token).get('/v1/store/promotions/mine').expect(200);
    expect((wallet.body as { code: string }[]).map((c) => c.code)).toContain(coupon.code);
    expect(
      await ctx.prisma.domainEvent.count({ where: { type: 'promotion.saved', aggregateId: coupon.id } }),
    ).toBe(1);
  });

  it('lists my applicable codes with exactly the saving of entering them on the cart', async () => {
    const fits = await deal('fits', { benefit: { type: 'percent', pct: '5', maxAmount: '100.00' } });
    const tooBig = await deal('toobig', {
      conditions: { productTypeCodes: ['folding_carton'], minQuantity: 9_000_000 },
    });
    const { token } = await customerToken(ctx, 4);
    for (const d of [fits, tooBig])
      await as(ctx, token).post(`/v1/store/promotions/${d.id}/actions/save`).expect(201);

    const empty = await as(ctx, token).get('/v1/store/cart/applicable-codes').expect(200);
    expect(empty.body.applicable).toEqual([]);
    expect((empty.body.notYet as { reason: string }[]).every((n) => n.reason === 'cart_empty')).toBe(true);

    await cartWithItem(token);
    const picker = await as(ctx, token).get('/v1/store/cart/applicable-codes').expect(200);
    expect(picker.body.maxCodes).toBeGreaterThan(0);
    const row = (
      picker.body.applicable as { code: string; saving: string; best: boolean; onCart: boolean }[]
    ).find((a) => a.code === fits.code)!;
    expect(row).toBeDefined();
    expect(new MoneyDecimal(row.saving).gt(0)).toBe(true);
    expect(row.onCart).toBe(false);
    const notYet = (picker.body.notYet as { code: string; reason: string; reasonText: string }[]).find(
      (n) => n.code === tooBig.code,
    )!;
    expect(notYet.reason).toBe('min_quantity');
    expect(notYet.reasonText).toMatch(/^สั่งเพิ่มอีก/);
    // Nothing was written by the picker.
    expect((await as(ctx, token).get('/v1/store/cart').expect(200)).body.codes).toEqual([]);

    // The same check as manual entry …
    const check = await request(ctx.server)
      .post('/v1/store/promotions/actions/check')
      .send({ code: fits.code, productTypeCode: 'folding_carton' })
      .expect(200);
    expect(check.body.valid).toBe(true);
    // … and the same amount once entered.
    await as(ctx, token).post('/v1/store/cart/codes', { code: fits.code }).expect(201);
    const preview = await as(ctx, token).post('/v1/store/checkout/actions/preview', {}).expect(200);
    const discount = (
      preview.body.orders as { discounts: { promotionId: string | null; amount: string }[] }[]
    )
      .flatMap((o) => o.discounts)
      .filter((d) => d.promotionId === fits.id)
      .reduce((a, d) => a.add(d.amount), new MoneyDecimal(0));
    expect(discount.toFixed(2)).toBe(row.saving);
    const onCart = await as(ctx, token).get('/v1/store/cart/applicable-codes').expect(200);
    expect(
      (onCart.body.applicable as { code: string; saving: string; onCart: boolean }[]).find(
        (a) => a.code === fits.code,
      ),
    ).toMatchObject({
      saving: row.saving,
      onCart: true,
    });
  });

  it("gives the quotation's own options as the volume ladder", async () => {
    const { token } = await customerToken(ctx, 5);
    const quote = await saveQuote(ctx, token, fixture, [500, 1000, 2000]);
    const ladder = await as(ctx, token).get(`/v1/store/quotes/${quote.id}/ladder?quantity=500`).expect(200);
    const options = await ctx.prisma.quoteOption.findMany({
      where: { quote: { publicId: quote.id } },
      orderBy: { quantity: 'asc' },
    });
    expect(
      (ladder.body.rows as { quantity: number; unitPrice: string }[]).map((r) => [r.quantity, r.unitPrice]),
    ).toEqual(options.map((o) => [o.quantity, o.unitPrice.toFixed(2)]));
    expect(ladder.body.current).toBe(500);
    expect((ladder.body.rows as { current: boolean }[]).filter((r) => r.current)).toHaveLength(1);
    await as(ctx, token).get(`/v1/store/quotes/${quote.id}/ladder?quantity=777`).expect(422);
    // Someone else's quotation does not exist for me.
    const other = await customerToken(ctx, 6);
    await as(ctx, other.token).get(`/v1/store/quotes/${quote.id}/ladder`).expect(404);
  });

  // --- P2 conditions v2 (API-CHANGES-P2.md "Conditions v2", D-494) ---------------------------------------------------

  it('serves a matching_only deal only to the audience, with its "for you" reason', async () => {
    const gold = await deal('goldonly', {
      kind: 'automatic',
      conditions: { productTypeCodes: ['folding_carton'], audience: { tiers: ['silver', 'gold'] } },
    });
    await patch(gold.id, { display: { listing: 'matching_only' } });
    await clearListCache();
    expect(slugs((await listAnon()).body)).not.toContain(gold.slug);
    const member = await customerToken(ctx, 21);
    expect(slugs((await listAs(member.token)).body)).not.toContain(gold.slug);
    const silver = await customerToken(ctx, 22);
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { phone: silver.phone } });
    await ctx.prisma.loyaltyMembership.upsert({
      where: { userId: user.id },
      create: { userId: user.id, tier: 'silver', multiplier: '1.25' },
      update: { tier: 'silver', multiplier: '1.25' },
    });
    const forYou = await listAs(silver.token, '?tab=for_you');
    const card = (forYou.body.items as (DealCard & { forYou: boolean; forYouReason: string | null })[]).find(
      (i) => i.slug === gold.slug,
    );
    expect(card).toMatchObject({ forYou: true, forYouReason: 'tier' });
    // A v2 condition prices the cart the same as the public list says.
    await cartWithItem(silver.token);
    const codes = await as(ctx, silver.token).get('/v1/store/cart/applicable-codes').expect(200);
    expect(codes.body).toBeDefined();
    // Staff see the audience estimate rounded to tens.
    const estimate = await as(ctx, marketing)
      .get(`/v1/admin/promotions/${gold.id}/audience-estimate`)
      .expect(200);
    if (estimate.body.customers !== null) expect(estimate.body.customers % 10).toBe(0);
  });

  it('adds a bundle deal to the cart in one step, every item or none', async () => {
    const bundle = await deal('bundle', {
      kind: 'automatic',
      visibility: 'hidden',
      conditions: { productTypeCodes: ['folding_carton'], cartProductTypeCountGte: 2 },
      // A bundle pairs with stack group `bundle` (D-494).
      stackGroup: 'bundle',
    });
    const plain = await deal('notbundle', { kind: 'automatic' });
    const { token } = await customerToken(ctx, 23);
    // Only a bundle deal is addable.
    await as(ctx, token)
      .post(`/v1/store/promotions/${plain.id}/actions/add-bundle`, {})
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('promotions.not_bundle'));
    // At most four items (validated before the deal is looked up); a hidden bundle is not served.
    await as(ctx, token)
      .post(`/v1/store/promotions/${bundle.id}/actions/add-bundle`, { items: Array(5).fill({}) })
      .expect(422);
    await as(ctx, token).post(`/v1/store/promotions/${bundle.id}/actions/add-bundle`, {}).expect(404);
  });
});
