import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type OrderReview, Prisma } from '@generated/prisma/client';
import { Injectable } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { AuditService } from '@platform/audit/audit.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';

import { ActivityRewardsService } from './activity-rewards.service';

/** D-490: photos a review may carry, and the days after the review in which more may be added. */
export const REVIEW_PHOTO_LIMIT = 4;
export const REVIEW_PHOTO_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export const REVIEW_INCLUDE = {
  order: {
    select: {
      publicId: true,
      orderCode: true,
      productType: { select: { code: true, nameTh: true, nameEn: true } },
    },
  },
  user: { select: { publicId: true, displayName: true } },
  pointsEntries: { select: { points: true, entryType: true, status: true } },
  photos: {
    orderBy: { sort: 'asc' },
    select: { file: { select: { publicId: true, metadataStrippedAt: true } } },
  },
} as const satisfies Prisma.OrderReviewInclude;
export type ReviewRow = Prisma.OrderReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

/**
 * Order reviews (D-135): the customer reviews a delivered order once and gets the review reward (D-490: THB 25 in
 * points, credited at once) and, with a first photo, the photo reward (THB 25, once per review); both are under the
 * D-476 cap (refused whole). Photos (≤ 4) go through the files pipeline (purpose `image`, metadata stripped, D-442) and
 * may be added within 30 days. CS hides or re-publishes reviews. Hiding keeps the reward.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly audit: AuditService,
    private readonly activityRewards: ActivityRewardsService,
  ) {}

  async submit(
    actor: UserActor,
    orderPublicId: string,
    input: { rating: number; comment?: string | null; photoFileIds?: string[] },
  ): Promise<ReviewRow> {
    return this.prisma.withTx(async (tx) => {
      const order = await tx.order.findUnique({ where: { publicId: orderPublicId } });
      if (!order || order.customerUserId !== actor.userId) throw new DomainException('http.not_found');
      if (!order.deliveredAt) throw new DomainException('reviews.not_delivered');
      if (await tx.orderReview.findUnique({ where: { orderId: order.id } }))
        throw new DomainException('reviews.exists');
      // D-265: the review is of the order's product line (an order has one).
      const line = await tx.orderLine.findFirst({
        where: { orderId: order.id, lineType: 'product' },
        orderBy: { lineNo: 'asc' },
        select: { id: true },
      });
      const review = await tx.orderReview.create({
        data: {
          orderId: order.id,
          orderLineId: line?.id ?? null,
          userId: actor.userId,
          rating: input.rating,
          comment: input.comment?.trim() || null,
        },
      });
      // D-490: THB 25 under the D-476 cap (refused whole, audited); the photo reward follows with the first photo.
      await this.activityRewards.earnFor(tx, actor.userId, 'earn_review', {
        links: { reviewId: review.id, orderId: order.id },
      });
      await this.record(tx, review, order.publicId, 'review.submitted', { rating: review.rating }, actor);
      if (input.photoFileIds?.length)
        await this.attach(tx, actor, review, order.publicId, input.photoFileIds);
      return this.get(review.publicId, tx);
    });
  }

  /** `store.reviews.addPhotos`: within 30 days of the review, up to 4 photos in total (D-490). */
  async addPhotos(
    actor: UserActor,
    orderPublicId: string,
    photoFileIds: string[],
    now = new Date(),
  ): Promise<ReviewRow> {
    return this.prisma.withTx(async (tx) => {
      const review = await tx.orderReview.findFirst({
        where: { order: { publicId: orderPublicId, customerUserId: actor.userId } },
      });
      if (!review) throw new DomainException('http.not_found');
      await tx.$queryRaw`SELECT id FROM order_reviews WHERE id = ${review.id} FOR UPDATE`;
      if (now.getTime() - review.createdAt.getTime() > REVIEW_PHOTO_WINDOW_DAYS * DAY_MS)
        throw new DomainException('reviews.photo_window_closed', {
          params: { days: REVIEW_PHOTO_WINDOW_DAYS },
        });
      await this.attach(tx, actor, review, orderPublicId, photoFileIds);
      return this.get(review.publicId, tx);
    });
  }

  /**
   * Attaches the caller's scrubbed images (purpose `image`, uploaded, not infected, metadata stripped — else 422
   * `file_not_ready` at `photoFileIds[i]`), at most 4 per review (`reviews.photo_limit`); the first photo of a review
   * earns `earn_review_photo` once (capped, held like the other P2 activity rewards).
   */
  private async attach(
    tx: Tx,
    actor: UserActor,
    review: OrderReview,
    orderPublicId: string,
    photoFileIds: string[],
  ): Promise<void> {
    const ids = [...new Set(photoFileIds)];
    const existing = await tx.orderReviewPhoto.findMany({
      where: { reviewId: review.id },
      select: { fileId: true, file: { select: { publicId: true } } },
    });
    const known = new Set(existing.map((p) => p.file.publicId));
    const fresh = ids.filter((id) => !known.has(id));
    if (existing.length + fresh.length > REVIEW_PHOTO_LIMIT)
      throw new DomainException('reviews.photo_limit', {
        params: { limit: REVIEW_PHOTO_LIMIT, existing: existing.length },
      });
    if (fresh.length === 0) return;
    const files = await tx.fileObject.findMany({
      where: { publicId: { in: fresh } },
      select: {
        id: true,
        publicId: true,
        ownerUserId: true,
        createdById: true,
        uploadStatus: true,
        scanStatus: true,
        mimeType: true,
        purpose: true,
        metadataStrippedAt: true,
        purgedAt: true,
      },
    });
    const byId = new Map(files.map((f) => [f.publicId, f]));
    const errors = photoFileIds
      .map((id, i) => ({ id, i, f: byId.get(id) }))
      .filter(({ id, f }) => fresh.includes(id) && !photoReady(f, actor.userId))
      .map(({ i }) => ({
        path: `photoFileIds[${i}]`,
        code: 'file_not_ready',
        message: 'upload a scrubbed image (purpose image) of your own first',
      }));
    if (errors.length) throw new DomainException('validation.failed', { errors });
    let sort = existing.length;
    for (const id of fresh)
      await tx.orderReviewPhoto.create({
        data: { reviewId: review.id, fileId: byId.get(id)!.id, sort: sort++ },
      });
    await this.record(
      tx,
      review,
      orderPublicId,
      'review.photos_added',
      { photos: fresh.length, total: existing.length + fresh.length },
      actor,
    );
    if (existing.length === 0)
      await this.activityRewards.earnFor(tx, actor.userId, 'earn_review_photo', {
        links: { reviewId: review.id, orderId: review.orderId },
      });
  }

  async forOrder(userId: bigint, orderPublicId: string): Promise<ReviewRow> {
    const review = await this.prisma.orderReview.findFirst({
      where: { order: { publicId: orderPublicId, customerUserId: userId } },
      include: REVIEW_INCLUDE,
    });
    if (!review) throw new DomainException('http.not_found');
    return review;
  }

  async get(publicId: string, db: Tx = this.prisma): Promise<ReviewRow> {
    const row = await db.orderReview.findUnique({ where: { publicId }, include: REVIEW_INCLUDE });
    if (!row) throw new DomainException('http.not_found');
    return row;
  }

  list(where: Prisma.OrderReviewWhereInput, page: number, perPage: number) {
    return Promise.all([
      this.prisma.orderReview.findMany({
        where,
        include: REVIEW_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.orderReview.count({ where }),
    ]);
  }

  async moderate(actor: UserActor, publicId: string, action: 'hide' | 'publish'): Promise<ReviewRow> {
    return this.prisma.withTx(async (tx) => {
      const review = await tx.orderReview.findUnique({ where: { publicId }, include: { order: true } });
      if (!review) throw new DomainException('http.not_found');
      const status = action === 'hide' ? 'hidden' : 'published';
      if (review.status !== status) {
        const row = await tx.orderReview.update({
          where: { id: review.id },
          data: {
            status,
            moderatedById: actor.userId,
            moderatedAt: new Date(),
            rowVersion: { increment: 1 },
          },
        });
        await this.record(tx, row, review.order.publicId, `review.${status}`, { from: review.status }, actor);
      }
      return this.get(publicId, tx);
    });
  }

  /** D-265: CS writes the one reply to a review, or edits it (an edit is audited). */
  async reply(actor: UserActor, publicId: string, body: string): Promise<ReviewRow> {
    return this.prisma.withTx(async (tx) => {
      const review = await tx.orderReview.findUnique({ where: { publicId }, include: { order: true } });
      if (!review) throw new DomainException('http.not_found');
      const row = await tx.orderReview.update({
        where: { id: review.id },
        data: {
          replyBody: body.trim(),
          repliedAt: new Date(),
          repliedById: actor.userId,
          rowVersion: { increment: 1 },
        },
      });
      if (review.replyBody !== null)
        await this.audit.record(tx, {
          category: 'data_access',
          action: 'review.reply_edited',
          actor,
          resourceType: 'order_review',
          resourcePublicId: review.publicId,
          data: { previous: review.replyBody, next: body.trim() },
        });
      await this.record(
        tx,
        row,
        review.order.publicId,
        'review.replied',
        { edited: review.replyBody !== null },
        actor,
      );
      return this.get(publicId, tx);
    });
  }

  /** D-265: published reviews for the public, newest first, optionally of one product type. */
  listPublic(productTypeCode: string | undefined, page: number, perPage: number) {
    return this.list(
      {
        status: 'published',
        ...(productTypeCode ? { order: { productType: { code: productTypeCode } } } : {}),
      },
      page,
      perPage,
    );
  }

  /** D-265: count, average and distribution of published reviews, overall and per product type. */
  async summary(productTypeCode?: string) {
    const rows = await this.prisma.$queryRaw<{ code: string; rating: number; n: bigint }[]>`
      SELECT pt.code, r.rating, count(*) AS n FROM order_reviews r
        JOIN orders o ON o.id = r.order_id JOIN product_types pt ON pt.id = o.product_type_id
       WHERE r.status = 'published' ${productTypeCode ? Prisma.sql`AND pt.code = ${productTypeCode}` : Prisma.empty}
       GROUP BY pt.code, r.rating`;
    const stats = (list: typeof rows) => {
      const count = list.reduce((a, r) => a + Number(r.n), 0);
      const sum = list.reduce((a, r) => a + r.rating * Number(r.n), 0);
      return { count, averageRating: count ? (sum / count).toFixed(2) : null };
    };
    const codes = [...new Set(rows.map((r) => r.code))].sort();
    return {
      ...stats(rows),
      distribution: [1, 2, 3, 4, 5].map((rating) => ({
        rating,
        count: rows.filter((r) => r.rating === rating).reduce((a, r) => a + Number(r.n), 0),
      })),
      byProductType: codes.map((code) => ({
        productTypeCode: code,
        ...stats(rows.filter((r) => r.code === code)),
      })),
    };
  }

  private async record(
    tx: Tx,
    review: Pick<OrderReview, 'publicId'>,
    orderPublicId: string,
    type: string,
    data: Record<string, unknown>,
    actor: Actor,
  ) {
    const event = await this.events.record(
      tx,
      {
        type,
        aggregateType: 'order',
        aggregateId: orderPublicId,
        payload: { orderId: orderPublicId, reviewId: review.publicId, ...data },
      },
      actor,
    );
    await this.activity.record(tx, {
      aggregateType: 'order',
      aggregatePublicId: orderPublicId,
      action: type,
      messageKey: `activity.${type}`,
      messageParams: data,
      visibility: ['internal', 'customer'],
      domainEventId: event.id,
      actor,
    });
  }
}

/** A review photo file the caller may attach: their own uploaded, clean, scrubbed image (D-442, D-490). */
export function photoReady(
  f:
    | {
        ownerUserId: bigint | null;
        createdById: bigint | null;
        uploadStatus: string;
        scanStatus: string;
        mimeType: string;
        purpose: string | null;
        metadataStrippedAt: Date | null;
        purgedAt: Date | null;
      }
    | undefined,
  userId: bigint,
): boolean {
  return (
    f !== undefined &&
    (f.ownerUserId ?? f.createdById) === userId &&
    f.uploadStatus === 'uploaded' &&
    f.scanStatus !== 'infected' &&
    f.mimeType.startsWith('image/') &&
    f.purpose === 'image' &&
    f.metadataStrippedAt !== null &&
    f.purgedAt === null
  );
}
