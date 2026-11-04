import { randomUUID } from 'node:crypto';

import { systemActor } from '@common/context/actor';
import { OrdersService } from '@modules/orders/orders.service';
import { PaymentSchedulesService } from '@modules/payment-schedules/payment-schedules.service';
import { type DomainEventEnvelope, envelopeFromRow } from '@platform/domain-events/domain-event';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import { addAddress, as, type CommerceApp, saveQuote } from './commerce-e2e';

/** Shared steps of the P2 loyalty e2e suites (API-CHANGES-P2.md): cart, checkout, payment, completion, events. */

export const DAY = 86_400_000;

export const userOf = (ctx: CommerceApp, phone: string) =>
  ctx.prisma.user.findFirstOrThrow({ where: { phone } });

/** Runs a subscriber on every event of a type for an aggregate (oldest first); returns how many. */
export async function deliver(
  ctx: CommerceApp,
  type: string,
  aggregateId: string,
  handler: (e: DomainEventEnvelope, tx: never) => Promise<unknown>,
) {
  const events = await ctx.prisma.domainEvent.findMany({
    where: { type, aggregateId },
    orderBy: { occurredAt: 'asc' },
  });
  for (const e of events) await ctx.prisma.withTx((tx) => handler(envelopeFromRow(e), tx as never));
  return events.length;
}

/** One folding-carton quotation option in the cart, delivered to `postcode`. */
export async function cartWith(
  ctx: CommerceApp,
  fixture: DevFolding,
  token: string,
  postcode: string,
  quantity = 1000,
) {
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
  return quote;
}

export async function checkout(ctx: CommerceApp, token: string) {
  const placed = await as(ctx, token)
    .post('/v1/store/checkout', {})
    .set('Idempotency-Key', randomUUID())
    .expect(201);
  return { groupId: placed.body.id as string, orderId: placed.body.orders[0].id as string };
}

/** Pays every instalment of the group with one payment of `method`. */
export async function payAll(ctx: CommerceApp, groupPublicId: string, method = 'bank_transfer_slip') {
  const schedules = ctx.app.get(PaymentSchedulesService);
  await ctx.prisma.withTx(async (tx) => {
    const group = await tx.orderGroup.findUniqueOrThrow({ where: { publicId: groupPublicId } });
    const cash = group.cashAmount.toFixed(2);
    const payment = await tx.payment.create({
      data: {
        entityId: group.entityId,
        orderGroupId: group.id,
        method: method as never,
        provider: method.startsWith('scb') ? 'scb' : method.includes('2c2p') ? 'twoc2p' : 'slip',
        status: 'succeeded',
        referenceCode: `E2E${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`,
        amount: cash,
        cashAmount: cash,
        paidAt: new Date(),
      },
    });
    await schedules.applyPayment(tx, group.id, payment.id, cash, systemActor('e2e'));
  });
}

/** Drives an order to completed through the facts B4 records. */
export async function complete(ctx: CommerceApp, orderPublicId: string) {
  const orders = ctx.app.get(OrdersService);
  await ctx.prisma.withTx(async (tx) => {
    const order = await tx.order.findUniqueOrThrow({ where: { publicId: orderPublicId } });
    for (const fact of [
      { kind: 'artwork_approved' },
      { kind: 'production_started', mode: 'auto' },
      { kind: 'shipped' },
      { kind: 'delivered' },
      { kind: 'completed', mode: 'customer_confirmed' },
    ] as const)
      await orders.applyFact(tx, order.id, fact, systemActor('e2e'));
  });
}

/** A scrubbed image of the customer, as the files pipeline leaves it after presign/complete (purpose `image`). */
export async function scrubbedImage(ctx: CommerceApp, userId: bigint, stripped = true) {
  const file = await ctx.prisma.fileObject.create({
    data: {
      bucket: 'e2e',
      storageKey: `e2e/review/${randomUUID()}.jpg`,
      originalName: 'review.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1234n,
      uploadStatus: 'uploaded',
      scanStatus: 'clean',
      ownerUserId: userId,
      createdById: userId,
      purpose: 'image',
      metadataStrippedAt: stripped ? new Date() : null,
    },
  });
  return file.publicId;
}

/** Grants the marketing consent on e-mail (D-144) so marketing messages and the win-back lot may reach the customer. */
export async function grantMarketing(ctx: CommerceApp, userId: bigint) {
  const purpose = await ctx.prisma.consentPurpose.findFirstOrThrow({ where: { key: 'marketing_email' } });
  const version = await ctx.prisma.consentPurposeVersion.findFirstOrThrow({
    where: { purposeId: purpose.id, status: 'approved' },
    orderBy: { versionNo: 'desc' },
  });
  await ctx.prisma.consentRecord.create({
    data: {
      userId,
      purposeId: purpose.id,
      purposeVersionId: version.id,
      granted: true,
      source: 'web',
      recordedAt: new Date(),
    },
  });
}
