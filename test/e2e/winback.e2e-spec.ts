import { LoyaltyLifecycleService } from '@modules/loyalty/lifecycle.service';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  seedShipping,
} from '../support/commerce-e2e';
import { cartWith, checkout, complete, DAY, grantMarketing, payAll, userOf } from '../support/loyalty-e2e';

/**
 * Win-back (API-CHANGES-P2.md "Lifecycle", D-493): a customer silent for 90 days with marketing consent gets a
 * +40-point lot (THB 100) that expires after 30 days, once per 180 days; no consent, no lot.
 */
describe('win-back (e2e)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let lifecycle: LoyaltyLifecycleService;

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    lifecycle = ctx.app.get(LoyaltyLifecycleService);
  });

  afterAll(async () => {
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  async function silentCustomer(n: number, consent: boolean) {
    const { token, phone } = await customerToken(ctx, n);
    const user = await userOf(ctx, phone);
    if (consent) await grantMarketing(ctx, user.id);
    await cartWith(ctx, fixture, token, postcode);
    const { groupId, orderId } = await checkout(ctx, token);
    await payAll(ctx, groupId);
    await complete(ctx, orderId);
    await ctx.prisma.order.update({
      where: { publicId: orderId },
      data: { createdAt: new Date(Date.now() - 100 * DAY), completedAt: new Date(Date.now() - 95 * DAY) },
    });
    return user;
  }

  it('grants one expiring lot per 180 days to a consenting silent customer', async () => {
    const user = await silentCustomer(501, true);
    const other = await silentCustomer(502, false);
    await lifecycle.winback();
    await lifecycle.winback();
    const lots = await ctx.prisma.pointsEntry.findMany({
      where: { userId: user.id, entryType: 'earn_bonus' },
    });
    expect(lots).toEqual([
      expect.objectContaining({ points: 40, status: 'available', expiresAt: expect.any(Date) }),
    ]);
    expect((lots[0]!.meta as { reason: string }).reason).toBe('winback');
    const days = (lots[0]!.expiresAt!.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(32);
    expect(await ctx.prisma.pointsEntry.count({ where: { userId: other.id, entryType: 'earn_bonus' } })).toBe(
      0,
    );
    // 100 days later, still silent: inside 180 days, no second lot.
    await lifecycle.winback(new Date(Date.now() + 100 * DAY));
    expect(await ctx.prisma.pointsEntry.count({ where: { userId: user.id, entryType: 'earn_bonus' } })).toBe(
      1,
    );
  });
});
