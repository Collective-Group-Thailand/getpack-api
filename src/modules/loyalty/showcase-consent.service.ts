import { type Actor, systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type Prisma, type ShowcaseConsent } from '@generated/prisma/client';
import { Injectable } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { ApprovalsService } from '@platform/approvals/approvals.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';

import { ActivityRewardsService } from './activity-rewards.service';
import { SHOWCASE_CONSENT_TEXT_VERSION, SHOWCASE_SCOPES } from './engagement.dto';

/** D-490 Marketing reviews a showcase consent before any material is used (one step, Marketing). */
export const SHOWCASE_REVIEW_POLICY = 'showcase_consent_review';
const SUBJECT = 'showcase_consent';

export interface ShowcaseConsentView {
  status: 'none' | ShowcaseConsent['status'];
  scope: string[];
  consentTextVersion: string;
  requestedAt: Date | null;
  decidedAt: Date | null;
  rewardPoints: number;
}

const ADMIN_INCLUDE = {
  user: { select: { publicId: true, displayName: true } },
  company: { select: { publicId: true, legalName: true } },
} as const satisfies Prisma.ShowcaseConsentInclude;
export type ShowcaseConsentRow = Prisma.ShowcaseConsentGetPayload<{ include: typeof ADMIN_INCLUDE }>;

/**
 * D-490 showcase consent (`/account/showcase`): the customer lets getpack show their brand name, logo, packaging photos
 * or review quote. Granting opens a `showcase_consent_review` request (Marketing); approval earns
 * `earn_showcase_consent` (THB 100) once per account under the D-476 cap and tells the customer
 * (`showcase_consent.decided`); rejection tells them without a reward. Withdrawing ends the consent ("ห้ามใช้" for
 * Marketing) and never takes the reward back. A new grant after an approval replaces it and is reviewed again.
 */
@Injectable()
export class ShowcaseConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly rewards: ActivityRewardsService,
  ) {}

  async get(userId: bigint, db: Tx = this.prisma): Promise<ShowcaseConsentView> {
    const [row, earned] = await Promise.all([
      db.showcaseConsent.findFirst({ where: { userId }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }] }),
      db.pointsEntry.findFirst({
        where: { userId, entryType: 'earn_showcase_consent', status: { not: 'reversed' } },
        select: { points: true },
      }),
    ]);
    const rewardPoints = earned
      ? earned.points
      : await this.rewards.previewPoints(db, userId, 'earn_showcase_consent');
    if (!row)
      return {
        status: 'none',
        scope: [],
        consentTextVersion: SHOWCASE_CONSENT_TEXT_VERSION,
        requestedAt: null,
        decidedAt: null,
        rewardPoints,
      };
    return {
      status: row.status,
      scope: row.scope,
      consentTextVersion: row.consentTextVersion,
      requestedAt: row.requestedAt,
      decidedAt: row.decidedAt,
      rewardPoints,
    };
  }

  /** `store.loyalty.updateShowcaseConsent`: grant (→ Marketing review) or withdraw. */
  async put(
    actor: UserActor,
    body: { granted: boolean; scope?: string[]; consentTextVersion?: string },
    now = new Date(),
  ): Promise<ShowcaseConsentView> {
    return this.prisma.withTx(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId} FOR UPDATE`;
      const open = await tx.showcaseConsent.findFirst({
        where: { userId: actor.userId, status: { in: ['requested', 'approved'] } },
      });
      if (!body.granted) {
        if (open) await this.withdraw(tx, open, actor, now);
        return this.get(actor.userId, tx);
      }
      const scope = [...new Set(body.scope ?? [])];
      const errors = [
        ...(scope.length === 0
          ? [{ path: 'scope', code: 'required', message: 'choose at least one item to show' }]
          : []),
        ...scope
          .filter((s) => !(SHOWCASE_SCOPES as readonly string[]).includes(s))
          .map((s) => ({ path: 'scope', code: 'enum', message: `unknown scope ${s}` })),
        ...(body.consentTextVersion
          ? []
          : [{ path: 'consentTextVersion', code: 'required', message: 'the consent text version shown' }]),
      ];
      if (errors.length) throw new DomainException('validation.failed', { errors });
      if (body.consentTextVersion !== SHOWCASE_CONSENT_TEXT_VERSION)
        throw new DomainException('showcase.text_outdated', {
          params: { current: SHOWCASE_CONSENT_TEXT_VERSION },
        });
      if (open?.status === 'requested') throw new DomainException('showcase.consent_pending');
      if (open) await this.withdraw(tx, open, actor, now);
      const member = await tx.companyMember.findFirst({
        where: { userId: actor.userId, status: 'active' },
        orderBy: { joinedAt: 'asc' },
        select: { companyId: true },
      });
      const row = await tx.showcaseConsent.create({
        data: {
          userId: actor.userId,
          companyId: member?.companyId ?? null,
          scope,
          consentTextVersion: SHOWCASE_CONSENT_TEXT_VERSION,
          requestedAt: now,
        },
      });
      const recent = await tx.order.findMany({
        where: { customerUserId: actor.userId, status: { not: 'cancelled' } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { orderCode: true },
      });
      const request = await this.approvals.create(tx, {
        policyKey: SHOWCASE_REVIEW_POLICY,
        subject: { type: SUBJECT, id: row.id, publicId: row.publicId },
        requester: actor,
        // Staff only (approvals.read): what Marketing decides on — never shown to other customers.
        payload: {
          consentId: row.publicId,
          customerId: actor.publicId,
          scope,
          consentTextVersion: SHOWCASE_CONSENT_TEXT_VERSION,
          recentOrderCodes: recent.map((o) => o.orderCode),
        },
      });
      await tx.showcaseConsent.update({ where: { id: row.id }, data: { approvalRequestId: request.id } });
      await this.record(tx, row, actor.publicId, 'showcase_consent.requested', { scope }, actor);
      // Staff notification (matrix row `showcase_consent.submitted`, Marketing team).
      await this.record(tx, row, actor.publicId, 'showcase_consent.submitted', { scope }, actor, [
        'internal',
      ]);
      return this.get(actor.userId, tx);
    });
  }

  /** Marketing's decision: approve → reward + `decided` (approved); anything else → `decided` (rejected). */
  @OnDomainEvent(['approval.approved', 'approval.rejected', 'approval.withdrawn', 'approval.expired'], {
    consumer: 'loyalty.showcase_review',
  })
  async onDecision(event: DomainEventEnvelope, tx: Tx): Promise<void> {
    if (event.payload['policyKey'] !== SHOWCASE_REVIEW_POLICY) return;
    const request = await tx.approvalRequest.findUnique({ where: { publicId: event.aggregateId } });
    if (!request || request.subjectType !== SUBJECT) return;
    const row = await tx.showcaseConsent.findUnique({
      where: { id: request.subjectId },
      include: { user: { select: { publicId: true } } },
    });
    if (!row || row.status !== 'requested') return;
    const approved = event.type === 'approval.approved';
    const decidedBy = event.actor.type === 'user' && event.actor.userId ? BigInt(event.actor.userId) : null;
    const now = new Date(event.occurredAt);
    await tx.showcaseConsent.update({
      where: { id: row.id },
      data: {
        status: approved ? 'approved' : 'rejected',
        decidedAt: now,
        decidedById: decidedBy,
        rowVersion: { increment: 1 },
      },
    });
    let points = 0;
    if (approved) {
      const outcome = await this.rewards.earnFor(
        tx,
        row.userId,
        'earn_showcase_consent',
        { hold: false },
        now,
      );
      points = outcome.outcome === 'credited' ? outcome.entry.points : 0;
    }
    await this.record(
      tx,
      row,
      row.user.publicId,
      'showcase_consent.decided',
      { outcome: approved ? 'approved' : 'rejected', approved, points },
      systemActor('loyalty.showcase_review'),
    );
  }

  /** `admin.showcaseConsents.list`: approved or withdrawn consents (a withdrawn one is "ห้ามใช้"). */
  list(page: number, perPage: number, status?: 'approved' | 'withdrawn') {
    const where: Prisma.ShowcaseConsentWhereInput = {
      status: status ? status : { in: ['approved', 'withdrawn'] },
    };
    return Promise.all([
      this.prisma.showcaseConsent.findMany({
        where,
        include: ADMIN_INCLUDE,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.prisma.showcaseConsent.count({ where }),
    ]);
  }

  private async withdraw(tx: Tx, row: ShowcaseConsent, actor: UserActor, now: Date): Promise<void> {
    await tx.showcaseConsent.update({
      where: { id: row.id },
      data: { status: 'withdrawn', withdrawnAt: now, rowVersion: { increment: 1 } },
    });
    if (row.status === 'requested' && row.approvalRequestId !== null) {
      const request = await tx.approvalRequest.findUnique({ where: { id: row.approvalRequestId } });
      if (request?.status === 'pending')
        await this.approvals.withdrawInTx(
          tx,
          actor,
          request.publicId,
          'The customer withdrew the showcase consent',
        );
    }
    // Withdrawing never reverses the reward (D-490).
    await this.record(tx, row, actor.publicId, 'showcase_consent.withdrawn', { from: row.status }, actor);
  }

  private async record(
    tx: Tx,
    row: Pick<ShowcaseConsent, 'publicId'>,
    customerPublicId: string,
    type: string,
    data: Record<string, unknown>,
    actor: Actor,
    visibility: ('internal' | 'customer')[] = ['internal', 'customer'],
  ) {
    const event = await this.events.record(
      tx,
      {
        type,
        aggregateType: 'showcase_consent',
        aggregateId: row.publicId,
        payload: { consentId: row.publicId, customerId: customerPublicId, ...data },
      },
      actor,
    );
    await this.activity.record(tx, {
      aggregateType: 'showcase_consent',
      aggregatePublicId: row.publicId,
      action: type,
      messageKey: `activity.${type}`,
      messageParams: data,
      visibility,
      domainEventId: event.id,
      actor,
    });
  }
}
