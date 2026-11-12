import { bangkokDate, startOfBangkokDay } from '@common/time/bangkok';
import { PromotionsJobs } from '@modules/promotions/promotions.jobs';
import { QuoteRecoveryService } from '@modules/promotions/quote-recovery.service';
import { SCHEDULED_JOB } from '@platform/maintenance/scheduled-job.decorator';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  saveQuote,
  setSetting,
} from '../support/commerce-e2e';
import { marketingConsentText } from '../support/loyalty-e2e';

const DAY_MS = 86_400_000;
const ENABLED = { day1: 3, day2: 6, coupon: 'free_shipping', couponValidityDays: 7, enabled: true };

/**
 * Saved-quotation recovery (D-484, PLAN §3.5.4, API-CHANGES-P15.md): day 3 and day 6 messages, a single-use
 * free-shipping code with the second, at most two per quotation, none after an order, expiry or opt-out, nothing while
 * disabled. The worker runs at a chosen instant (`run(at)`) instead of waiting days.
 */
describe('quote recovery (e2e, P1.5)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let recovery: QuoteRecoveryService;
  /**
   * `days` Bangkok days after today, at 10:00 Bangkok (+ `hours`): whole days whatever the time the suite runs (the
   * quotations are saved today; a run that crosses Bangkok midnight would shift them by a day).
   */
  const today = startOfBangkokDay(bangkokDate(new Date())).getTime();
  const at = (days: number, hours = 0) => new Date(today + days * DAY_MS + (3 + hours) * 3_600_000);

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    recovery = ctx.app.get(QuoteRecoveryService);
    await marketingConsentText(ctx);
  });

  afterAll(async () => {
    await setSetting(ctx, 'promotions.quote_recovery', { ...ENABLED, enabled: false });
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  /** A customer who accepted marketing e-mail (PDPA, D-144) with one saved quotation. */
  async function customerWithQuote(n: number, consent = true) {
    const { token } = await customerToken(ctx, n);
    if (consent)
      await as(ctx, token)
        .post('/v1/store/me/consents', { purpose: 'marketing_email', granted: true })
        .expect(201);
    const quote = await saveQuote(ctx, token, fixture, [1000]);
    return { token, quoteId: quote.id };
  }

  const events = (quoteId: string) =>
    ctx.prisma.domainEvent.findMany({
      where: { aggregateId: quoteId, type: { startsWith: 'quotation.recovery_' } },
      orderBy: { occurredAt: 'asc' },
    });
  const state = async (quoteId: string) =>
    ctx.prisma.quoteRecoveryState.findFirst({
      where: { quote: { publicId: quoteId } },
      include: { couponCode: true },
    });

  it('is a daily scheduled job', () => {
    const meta = Reflect.getMetadata(SCHEDULED_JOB, PromotionsJobs.prototype.recoverQuotes) as {
      name: string;
      cron: string;
    };
    expect(meta).toMatchObject({ name: 'promotions.quote_recovery', cron: '0 10 * * *' });
  });

  it('sends nothing while the setting is disabled (the default outside UAT)', async () => {
    await setSetting(ctx, 'promotions.quote_recovery', { ...ENABLED, enabled: false });
    const { quoteId } = await customerWithQuote(1);
    expect(await recovery.run(at(3, 1))).toBe(0);
    expect(await events(quoteId)).toEqual([]);
  });

  it('sends day 3, then day 6 with a single-use free-shipping code, and never a third', async () => {
    await setSetting(ctx, 'promotions.quote_recovery', ENABLED);
    const { token, quoteId } = await customerWithQuote(2);

    await recovery.run(at(2, 1));
    expect(await events(quoteId)).toEqual([]);

    await recovery.run(at(3, 1));
    await recovery.run(at(3, 2));
    let sent = await events(quoteId);
    expect(sent.map((e) => e.type)).toEqual(['quotation.recovery_1']);
    expect(sent[0]!.payload).toMatchObject({ quoteId, message: 1, couponCode: null });
    expect(JSON.stringify(sent[0]!.payload)).not.toMatch(/factory|โรงงาน/i);
    expect(await state(quoteId)).toMatchObject({ sends: 1, stoppedAt: null });

    await recovery.run(at(6, 1));
    sent = await events(quoteId);
    expect(sent.map((e) => e.type)).toEqual(['quotation.recovery_1', 'quotation.recovery_2']);
    const s = (await state(quoteId))!;
    expect(s.sends).toBe(2);
    const coupon = s.couponCode!;
    expect(sent[1]!.payload).toMatchObject({ message: 2, couponCode: coupon.code });
    expect(coupon.usageLimit).toBe(1);
    expect(coupon.expiresAt!.getTime()).toBe(at(6, 1).getTime() + 7 * DAY_MS);
    const promotion = await ctx.prisma.promotion.findUniqueOrThrow({ where: { id: coupon.promotionId } });
    expect(promotion).toMatchObject({
      systemKey: 'quote_recovery.free_shipping',
      visibility: 'hidden',
      kind: 'coupon',
    });
    expect(promotion.benefit).toEqual({ type: 'free_shipping' });
    // It is the customer's own code (wallet) and nobody else's.
    const wallet = await as(ctx, token).get('/v1/store/promotions/mine').expect(200);
    expect(
      (wallet.body as { code: string; status: string }[]).find((c) => c.code === coupon.code),
    ).toMatchObject({
      status: 'usable',
    });
    const stranger = await customerToken(ctx, 9);
    const check = await as(ctx, stranger.token)
      .post('/v1/store/promotions/actions/check', { code: coupon.code })
      .expect(200);
    expect(check.body).toMatchObject({ valid: false, reason: 'not_yours', offer: null });

    await recovery.run(at(7, 1));
    await recovery.run(at(9, 1));
    expect(await events(quoteId)).toHaveLength(2);
    expect(await state(quoteId)).toMatchObject({ sends: 2, stoppedReason: 'completed' });
  });

  it('stops once the quotation is ordered', async () => {
    const { quoteId } = await customerWithQuote(3);
    await recovery.run(at(3, 3));
    expect((await events(quoteId)).map((e) => e.type)).toEqual(['quotation.recovery_1']);
    await ctx.prisma.quote.update({
      where: { publicId: quoteId },
      data: { status: 'converted', convertedAt: new Date() },
    });
    await recovery.run(at(6, 3));
    expect(await events(quoteId)).toHaveLength(1);
    expect(await state(quoteId)).toMatchObject({ sends: 1, stoppedReason: 'ordered' });
  });

  it('stops when the price lock ends', async () => {
    const { quoteId } = await customerWithQuote(4);
    await recovery.run(at(3, 4));
    const quote = await ctx.prisma.quote.findUniqueOrThrow({ where: { publicId: quoteId } });
    await recovery.run(new Date(quote.validUntil.getTime() + 3_600_000));
    expect(await events(quoteId)).toHaveLength(1);
    expect(await state(quoteId)).toMatchObject({ sends: 1, stoppedReason: 'expired' });
  });

  it('sends nothing to a customer who opted out of marketing', async () => {
    const silent = await customerWithQuote(5, false);
    await recovery.run(at(3, 5));
    expect(await events(silent.quoteId)).toEqual([]);
    expect(await state(silent.quoteId)).toMatchObject({ sends: 0, stoppedReason: 'opted_out' });

    // Consent given, then marketing switched off on every channel.
    const off = await customerWithQuote(6);
    await as(ctx, off.token)
      .put('/v1/store/me/notification-preferences', {
        items: [
          { channel: 'email', category: 'marketing', enabled: false },
          { channel: 'line', category: 'marketing', enabled: false },
        ],
      })
      .expect(200);
    await recovery.run(at(3, 6));
    expect(await events(off.quoteId)).toEqual([]);
    expect(await state(off.quoteId)).toMatchObject({ stoppedReason: 'opted_out' });
  });
});
