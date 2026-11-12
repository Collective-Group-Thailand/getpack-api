import { createHash } from 'node:crypto';

import { LoyaltyLifecycleService } from '@modules/loyalty/lifecycle.service';
import { ReorderRemindersService } from '@modules/loyalty/reorder-reminders.service';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  seedShipping,
  staffToken,
} from '../support/commerce-e2e';
import {
  approvedProof,
  backdateOrder,
  cartWith,
  checkout,
  complete,
  DAY,
  grantMarketing,
  payAll,
  userOf,
} from '../support/loyalty-e2e';

/**
 * Reorder reminder and campaign (API-CHANGES-P2.md "Lifecycle", D-493, D-288): two orders of the same SKU predict a
 * stock-out, the reminder is sent N days before it, opens a ×1.5 campaign for 14 days, and D-288's own reminder does
 * not repeat the cycle.
 */
describe('reorder reminder (e2e)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let reminders: ReorderRemindersService;

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    reminders = ctx.app.get(ReorderRemindersService);
  });

  afterAll(async () => {
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  it('predicts, reminds once and opens a campaign the customer sees', async () => {
    const { token, phone } = await customerToken(ctx, 401);
    const user = await userOf(ctx, phone);
    await grantMarketing(ctx, user.id);
    const orders: string[] = [];
    // One SKU: the same product and configuration with the same approved artwork (D-288).
    const artwork = createHash('sha256').update(`reorder-reminder-${ctx.run}`).digest();
    for (let i = 0; i < 2; i++) {
      await cartWith(ctx, fixture, token, postcode);
      const { groupId, orderId } = await checkout(ctx, token);
      await payAll(ctx, groupId);
      await approvedProof(ctx, orderId, artwork);
      await complete(ctx, orderId);
      orders.push(orderId);
    }
    // Space the orders 30 days apart so the cycle is due now.
    await backdateOrder(ctx, orders[0]!, {
      createdAt: new Date(Date.now() - 60 * DAY),
      deliveredAt: new Date(Date.now() - 58 * DAY),
    });
    await backdateOrder(ctx, orders[1]!, {
      createdAt: new Date(Date.now() - 30 * DAY),
      deliveredAt: new Date(Date.now() - 28 * DAY),
    });
    const now = new Date();
    await reminders.run(now);
    const sent = await ctx.prisma.reorderReminder.findMany({ where: { customerUserId: user.id } });
    expect(sent).toEqual([expect.objectContaining({ status: 'sent' })]);
    await reminders.run(now);
    expect(
      await ctx.prisma.reorderReminder.count({ where: { customerUserId: user.id, status: 'sent' } }),
    ).toBe(1);

    const campaigns = await as(ctx, token).get('/v1/store/loyalty/campaigns').expect(200);
    expect(campaigns.body.items).toEqual([
      expect.objectContaining({ kind: 'reorder_bonus', multiplier: '1.50' }),
    ]);
    // The D-288 suggestion (and with it the P2 prediction and bonus on `store.reorderSuggestions.list`) needs a third
    // order of the SKU; two orders are enough for the reminder (D-492).
    await as(ctx, token).get('/v1/store/reorder-suggestions').expect(200);
    const marketing = await staffToken(ctx, 'marketing');
    const listed = await as(ctx, marketing).get('/v1/admin/loyalty/campaigns?kind=reorder_bonus').expect(200);
    expect(listed.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it('ends campaigns after their window', async () => {
    const lifecycle = ctx.app.get(LoyaltyLifecycleService);
    expect(await lifecycle.endCampaigns(new Date(Date.now() + 15 * DAY))).toBeGreaterThanOrEqual(1);
  });
});
