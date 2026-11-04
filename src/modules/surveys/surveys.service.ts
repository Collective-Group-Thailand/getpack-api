import { type Actor, systemActor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { assertIfMatch, etagOf } from '@common/etag/etag';
import { PrismaService, type Tx } from '@database/prisma.service';
import { type Prisma, type SurveyTemplate } from '@generated/prisma/client';
import { ActivityRewardsService } from '@modules/loyalty/activity-rewards.service';
import { maskName } from '@modules/promotions/referrals.service';
import { Injectable, Logger } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { OnDomainEvent } from '@platform/domain-events/on-domain-event.decorator';
import { RealtimePublisher } from '@platform/realtime/realtime.publisher';
import { SettingsService } from '@platform/settings/settings.service';

import {
  aggregateResults,
  answerErrors,
  type Answers,
  cleanAnswers,
  type LocalLabel,
  mayOpen,
  normaliseQuestions,
  quarterKey,
  type SurveyQuestion,
  type SurveyTriggerCode,
  type TemplateAction,
  templateErrors,
} from './surveys';

const DAY_MS = 86_400_000;
const ACTOR = systemActor('surveys.open_due');
/** Delivered orders older than the delay by more than this are not surveyed (e.g. when surveys are switched on). */
const POST_DELIVERY_LOOKBACK_DAYS = 14;
const BATCH = 500;

const INSTANCE_INCLUDE = {
  template: true,
  order: { select: { orderCode: true } },
} as const satisfies Prisma.SurveyInstanceInclude;
type InstanceRow = Prisma.SurveyInstanceGetPayload<{ include: typeof INSTANCE_INCLUDE }>;

export interface InstanceView {
  instance: InstanceRow;
  rewardPoints: number;
}

export interface TemplateView {
  row: SurveyTemplate;
  opened: number;
  completed: number;
}

export function templateEtag(t: Pick<SurveyTemplate, 'publicId' | 'rowVersion'>): string {
  return etagOf(t.publicId, t.rowVersion);
}

const pick = (l: LocalLabel, lang: 'th' | 'en') => (lang === 'en' && l.en ? l.en : l.th);

/** The instance as the customer reads it, in their language (API-CHANGES-P2.md instance shape). */
export function instanceText(i: InstanceRow, lang: 'th' | 'en') {
  const questions = i.template.questions as unknown as SurveyQuestion[];
  return {
    title: pick(i.template.title as unknown as LocalLabel, lang),
    questions: questions.map((q) => ({
      key: q.key,
      kind: q.kind,
      label: pick(q.label, lang),
      required: q.required,
      ...(q.options ? { options: q.options.map((o) => ({ key: o.key, label: pick(o.label, lang) })) } : {}),
      ...(q.kind === 'rating' ? { min: q.min ?? 1, max: q.max ?? 5 } : {}),
      ...(q.kind === 'text' ? { maxLength: q.maxLength ?? 500 } : {}),
    })),
  };
}

/**
 * In-app surveys (D-482, D-491; API-CHANGES-P2.md). Marketing writes versioned templates of 3–5 questions; one per
 * trigger is published at a time and never changes (a change is a new version). The worker opens a post-delivery
 * survey `postDeliveryDelayDays` after an order is delivered and a quarterly one for customers active within
 * `quarterlyActiveWithinDays`, at most one open survey per customer and one per `minDaysBetweenSurveys`. The customer
 * sees it once (`seen` takes it out of `next`), may still answer it by link until it expires, or dismiss it for good.
 * Answering earns `earn_survey` once per instance (D-490, under the D-476 cap). Answers are internal (Marketing and
 * Finance); results are counts only below 10 responses, free text with the customer masked.
 */
@Injectable()
export class SurveysService {
  private readonly logger = new Logger(SurveysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    private readonly rewards: ActivityRewardsService,
    private readonly realtime: RealtimePublisher,
  ) {}

  // --- admin: templates -----------------------------------------------------------------------------------------

  async listTemplates(q: {
    page: number;
    perPage: number;
    status?: SurveyTemplate['status'];
    trigger?: SurveyTriggerCode;
  }): Promise<{ rows: TemplateView[]; total: number }> {
    const where: Prisma.SurveyTemplateWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.trigger && { trigger: q.trigger }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.surveyTemplate.findMany({
        where,
        orderBy: [{ code: 'asc' }, { version: 'desc' }],
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
      this.prisma.surveyTemplate.count({ where }),
    ]);
    return { rows: await this.withCounts(rows), total };
  }

  async getTemplate(publicId: string): Promise<TemplateView> {
    const row = await this.prisma.surveyTemplate.findUnique({ where: { publicId } });
    if (!row) throw new DomainException('http.not_found');
    return (await this.withCounts([row]))[0]!;
  }

  async createTemplate(
    actor: UserActor,
    body: {
      code: string;
      trigger: SurveyTriggerCode;
      rewardEnabled?: boolean;
      title: LocalLabel;
      questions: unknown;
    },
  ): Promise<TemplateView> {
    const errors = templateErrors({ title: body.title, questions: body.questions });
    if (errors.length) throw new DomainException('validation.failed', { errors });
    return this.prisma.withTx(async (tx) => {
      if (await tx.surveyTemplate.findFirst({ where: { code: body.code }, select: { id: true } }))
        throw new DomainException('validation.failed', {
          errors: [
            { path: 'code', code: 'taken', message: 'a template has this code; add a new version of it' },
          ],
        });
      const row = await tx.surveyTemplate.create({
        data: {
          code: body.code,
          version: 1,
          trigger: body.trigger,
          rewardEnabled: body.rewardEnabled ?? true,
          title: body.title as unknown as Prisma.InputJsonValue,
          questions: normaliseQuestions(
            body.questions as SurveyQuestion[],
          ) as unknown as Prisma.InputJsonValue,
          createdById: actor.userId,
        },
      });
      await this.record(
        tx,
        'survey_template',
        row.publicId,
        'survey.template_created',
        { code: row.code },
        actor,
      );
      return { row, opened: 0, completed: 0 };
    });
  }

  async updateTemplate(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    body: { trigger?: SurveyTriggerCode; rewardEnabled?: boolean; title?: LocalLabel; questions?: unknown },
  ): Promise<TemplateView> {
    return this.prisma.withTx(async (tx) => {
      const row = await tx.surveyTemplate.findUnique({ where: { publicId } });
      if (!row) throw new DomainException('http.not_found');
      assertIfMatch(ifMatch, templateEtag(row));
      if (row.status !== 'draft') throw new DomainException('surveys.template_published');
      const title = body.title ?? (row.title as unknown as LocalLabel);
      const questions = body.questions ?? row.questions;
      const errors = templateErrors({ title, questions });
      if (errors.length) throw new DomainException('validation.failed', { errors });
      const updated = await tx.surveyTemplate.update({
        where: { id: row.id },
        data: {
          ...(body.trigger && { trigger: body.trigger }),
          ...(body.rewardEnabled !== undefined && { rewardEnabled: body.rewardEnabled }),
          title: title as unknown as Prisma.InputJsonValue,
          questions: normaliseQuestions(questions as SurveyQuestion[]) as unknown as Prisma.InputJsonValue,
          rowVersion: { increment: 1 },
        },
      });
      await this.record(tx, 'survey_template', row.publicId, 'survey.template_updated', {}, actor);
      return (await this.withCounts([updated], tx))[0]!;
    });
  }

  /** publish (draft → published; one per trigger), retire (published → retired; open instances stay), new-version. */
  async templateAction(actor: UserActor, publicId: string, action: TemplateAction): Promise<TemplateView> {
    return this.prisma.withTx(async (tx) => {
      const row = await tx.surveyTemplate.findUnique({ where: { publicId } });
      if (!row) throw new DomainException('http.not_found');
      const now = new Date();
      let result: SurveyTemplate;
      if (action === 'publish') {
        if (row.status !== 'draft') throw new DomainException('surveys.template_published');
        const taken = await tx.surveyTemplate.findFirst({
          where: { trigger: row.trigger, status: 'published' },
          select: { code: true, version: true },
        });
        if (taken)
          throw new DomainException('surveys.trigger_taken', {
            params: { code: taken.code, version: taken.version },
          });
        result = await tx.surveyTemplate.update({
          where: { id: row.id },
          data: { status: 'published', publishedAt: now, rowVersion: { increment: 1 } },
        });
      } else if (action === 'retire') {
        if (row.status !== 'published')
          throw new DomainException('validation.failed', {
            errors: [{ path: 'action', code: 'status', message: 'only a published template can be retired' }],
          });
        result = await tx.surveyTemplate.update({
          where: { id: row.id },
          data: { status: 'retired', retiredAt: now, rowVersion: { increment: 1 } },
        });
      } else {
        const last = await tx.surveyTemplate.findFirst({
          where: { code: row.code },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        result = await tx.surveyTemplate.create({
          data: {
            code: row.code,
            version: (last?.version ?? row.version) + 1,
            trigger: row.trigger,
            rewardEnabled: row.rewardEnabled,
            title: row.title as Prisma.InputJsonValue,
            questions: row.questions as Prisma.InputJsonValue,
            createdById: actor.userId,
          },
        });
      }
      await this.record(
        tx,
        'survey_template',
        result.publicId,
        {
          publish: 'survey.template_published',
          retire: 'survey.template_retired',
          'new-version': 'survey.template_versioned',
        }[action],
        { code: result.code, version: result.version },
        actor,
      );
      return (await this.withCounts([result], tx))[0]!;
    });
  }

  /** Results of a template (D-491): counts, rating averages and masked free text; counts only below 10 responses. */
  async results(publicId: string, lang: 'th' | 'en') {
    const row = await this.prisma.surveyTemplate.findUnique({ where: { publicId } });
    if (!row) throw new DomainException('http.not_found');
    const [opened, responses] = await Promise.all([
      this.prisma.surveyInstance.count({ where: { templateId: row.id } }),
      this.prisma.surveyResponse.findMany({
        where: { instance: { templateId: row.id } },
        select: {
          answers: true,
          instance: {
            select: {
              order: { select: { orderCode: true } },
              user: { select: { displayName: true } },
            },
          },
        },
        orderBy: { submittedAt: 'desc' },
        take: 5000,
      }),
    ]);
    const aggregate = aggregateResults(
      row.questions as unknown as SurveyQuestion[],
      responses.map((r) => ({
        answers: r.answers as Answers,
        orderCode: r.instance.order?.orderCode ?? null,
        customerName: r.instance.user.displayName,
      })),
      lang,
      (name) => `คุณ${maskName(name)}`,
    );
    return {
      templateId: row.publicId,
      opened,
      responses: responses.length,
      completionRatePct: opened ? ((responses.length / opened) * 100).toFixed(2) : null,
      ...aggregate,
    };
  }

  // --- store ------------------------------------------------------------------------------------------------------

  /** The one open survey to show now (oldest first), or null. Read-only. */
  async next(userId: bigint, now = new Date()): Promise<InstanceView | null> {
    const instance = await this.prisma.surveyInstance.findFirst({
      where: { userId, status: 'open', expiresAt: { gt: now } },
      orderBy: { openedAt: 'asc' },
      include: INSTANCE_INCLUDE,
    });
    return instance ? this.view(this.prisma, instance, now) : null;
  }

  /** Any of my instances that has not expired (deep link). */
  async mine(userId: bigint, publicId: string, now = new Date()): Promise<InstanceView> {
    const instance = await this.prisma.surveyInstance.findFirst({
      where: { publicId, userId, status: { not: 'expired' }, expiresAt: { gt: now } },
      include: INSTANCE_INCLUDE,
    });
    if (!instance) throw new DomainException('http.not_found');
    return this.view(this.prisma, instance, now);
  }

  /** open → seen ("shown once": `next` no longer returns it). Idempotent. */
  async markSeen(actor: UserActor, publicId: string, now = new Date()): Promise<InstanceView> {
    return this.prisma.withTx(async (tx) => {
      const instance = await this.ownLive(tx, actor.userId, publicId, now);
      if (instance.status === 'open') {
        await tx.surveyInstance.update({ where: { id: instance.id }, data: { status: 'seen', seenAt: now } });
        instance.status = 'seen';
        instance.seenAt = now;
      }
      return this.view(tx, instance, now);
    });
  }

  /** → dismissed (final for the feed and the link). */
  async dismiss(actor: UserActor, publicId: string, now = new Date()): Promise<InstanceView> {
    return this.prisma.withTx(async (tx) => {
      const instance = await this.ownLive(tx, actor.userId, publicId, now);
      if (instance.status !== 'open' && instance.status !== 'seen')
        throw new DomainException('surveys.not_open', { params: { status: instance.status } });
      await tx.surveyInstance.update({
        where: { id: instance.id },
        data: { status: 'dismissed', dismissedAt: now },
      });
      instance.status = 'dismissed';
      await this.record(
        tx,
        'survey_instance',
        instance.publicId,
        'survey.dismissed',
        {},
        actor,
        actor.publicId,
      );
      return this.view(tx, instance, now);
    });
  }

  /** Answers → completed; earns `earn_survey` once per instance in the same transaction. */
  async submit(
    actor: UserActor,
    publicId: string,
    answers: Record<string, unknown>,
    now = new Date(),
  ): Promise<{ status: 'completed'; rewardPoints: number }> {
    return this.prisma.withTx(async (tx) => {
      const instance = await this.ownLive(tx, actor.userId, publicId, now);
      await tx.$queryRaw`SELECT id FROM survey_instances WHERE id = ${instance.id} FOR UPDATE`;
      const fresh = await tx.surveyInstance.findUniqueOrThrow({ where: { id: instance.id } });
      if (fresh.status !== 'open' && fresh.status !== 'seen')
        throw new DomainException('surveys.not_open', { params: { status: fresh.status } });
      const questions = instance.template.questions as unknown as SurveyQuestion[];
      const errors = answerErrors(questions, answers);
      if (errors.length) throw new DomainException('validation.failed', { errors });
      await tx.surveyResponse.create({
        data: {
          instanceId: instance.id,
          answers: cleanAnswers(questions, answers),
          submittedAt: now,
        },
      });
      await tx.surveyInstance.update({
        where: { id: instance.id },
        data: { status: 'completed', completedAt: now, seenAt: fresh.seenAt ?? now },
      });
      await this.record(
        tx,
        'survey_instance',
        instance.publicId,
        'survey.completed',
        { trigger: instance.template.trigger },
        actor,
        actor.publicId,
      );
      const outcome = await this.rewards.earnSurvey(tx, instance.publicId);
      const rewardPoints =
        outcome.outcome === 'credited' || outcome.outcome === 'held' ? outcome.entry.points : 0;
      return { status: 'completed' as const, rewardPoints };
    });
  }

  // --- the worker ---------------------------------------------------------------------------------------------------

  /**
   * `surveys.open_due` (daily 08:00): expires instances past `expires_at`, opens post-delivery surveys and the quarter's
   * surveys (D-491). Returns how many opened. Nothing opens while `surveys.rules.enabled` is off or no template of the
   * trigger is published.
   */
  async openDue(now = new Date()): Promise<number> {
    const rules = (await this.settings.at('surveys.rules', { at: now })).value;
    await this.prisma.surveyInstance.updateMany({
      where: { status: { in: ['open', 'seen'] }, expiresAt: { lte: now } },
      data: { status: 'expired' },
    });
    if (!rules.enabled) return 0;
    const templates = await this.prisma.surveyTemplate.findMany({ where: { status: 'published' } });
    const byTrigger = new Map(templates.map((t) => [t.trigger, t]));
    let opened = 0;
    const touched = new Set<bigint>();

    const delivery = byTrigger.get('post_delivery');
    if (delivery) {
      const until = new Date(now.getTime() - rules.postDeliveryDelayDays * DAY_MS);
      const since = new Date(until.getTime() - POST_DELIVERY_LOOKBACK_DAYS * DAY_MS);
      const orders = await this.prisma.order.findMany({
        where: {
          kind: 'standard',
          status: { not: 'cancelled' },
          deliveredAt: { gt: since, lte: until },
          surveyInstances: { none: { templateId: delivery.id } },
        },
        orderBy: { deliveredAt: 'asc' },
        select: { id: true, publicId: true, customerUserId: true },
        take: BATCH,
      });
      for (const o of orders) {
        if (touched.has(o.customerUserId)) continue;
        if (await this.open(delivery, o.customerUserId, o.publicId, o.id, rules, now)) {
          touched.add(o.customerUserId);
          opened += 1;
        }
      }
    }

    const quarterly = byTrigger.get('quarterly');
    if (quarterly) {
      const key = quarterKey(now);
      const since = new Date(now.getTime() - rules.quarterlyActiveWithinDays * DAY_MS);
      const customers = await this.prisma.$queryRaw<{ user_id: bigint }[]>`
        SELECT DISTINCT o.customer_user_id AS user_id FROM orders o
         WHERE o.created_at > ${since} AND o.status <> 'cancelled'
           AND NOT EXISTS (SELECT 1 FROM survey_instances si
                            WHERE si.user_id = o.customer_user_id AND si.template_id = ${quarterly.id}
                              AND si.trigger_key = ${key})
         LIMIT ${BATCH}`;
      for (const c of customers) {
        if (touched.has(c.user_id)) continue;
        if (await this.open(quarterly, c.user_id, key, null, rules, now)) {
          touched.add(c.user_id);
          opened += 1;
        }
      }
    }
    return opened;
  }

  /** Realtime `survey.available` on the customer's channel (type + id only; the web refetches `next`). */
  @OnDomainEvent('survey.available', { consumer: 'surveys.realtime' })
  async onAvailable(event: DomainEventEnvelope): Promise<void> {
    const customerId = event.payload['customerId'];
    if (typeof customerId !== 'string') return;
    await this.realtime.publish(`user:${customerId}`, { type: 'survey.available', id: event.aggregateId });
  }

  // --- helpers ------------------------------------------------------------------------------------------------------

  private async open(
    template: SurveyTemplate,
    userId: bigint,
    triggerKey: string,
    orderId: bigint | null,
    rules: { minDaysBetweenSurveys: number; expiryDays: number },
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.prisma.withTx(async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user || user.kind !== 'customer' || user.status !== 'active' || user.anonymisedAt) return false;
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
        const [openNow, last, same] = await Promise.all([
          tx.surveyInstance.count({
            where: { userId, status: { in: ['open', 'seen'] }, expiresAt: { gt: now } },
          }),
          tx.surveyInstance.findFirst({ where: { userId }, orderBy: { openedAt: 'desc' } }),
          // Once per trigger key, whatever the template version.
          tx.surveyInstance.count({ where: { userId, triggerKey, template: { trigger: template.trigger } } }),
        ]);
        if (same > 0) return false;
        if (
          !mayOpen({
            openNow,
            lastOpenedAt: last?.openedAt ?? null,
            minDaysBetween: rules.minDaysBetweenSurveys,
            now,
          })
        )
          return false;
        const instance = await tx.surveyInstance.create({
          data: {
            templateId: template.id,
            userId,
            orderId,
            triggerKey,
            openedAt: now,
            expiresAt: new Date(now.getTime() + rules.expiryDays * DAY_MS),
          },
        });
        await this.record(
          tx,
          'survey_instance',
          instance.publicId,
          'survey.instance_opened',
          { trigger: template.trigger, triggerKey },
          ACTOR,
          user.publicId,
        );
        const points = template.rewardEnabled
          ? await this.rewards.previewPoints(tx, userId, 'earn_survey', now)
          : 0;
        // Notification (marketing: consent and quiet hours in the router) + realtime signal.
        await this.events.record(
          tx,
          {
            type: 'survey.available',
            aggregateType: 'survey_instance',
            aggregateId: instance.publicId,
            payload: { customerId: user.publicId, surveyId: instance.publicId, points },
          },
          ACTOR,
        );
        return true;
      });
    } catch (error) {
      this.logger.warn(`survey not opened for user ${userId}: ${(error as Error).message}`);
      return false;
    }
  }

  private async ownLive(tx: Tx, userId: bigint, publicId: string, now: Date): Promise<InstanceRow> {
    const instance = await tx.surveyInstance.findFirst({
      where: { publicId, userId },
      include: INSTANCE_INCLUDE,
    });
    if (!instance) throw new DomainException('http.not_found');
    if (instance.status === 'expired' || instance.expiresAt <= now)
      throw new DomainException('surveys.not_open', { params: { status: 'expired' } });
    return instance;
  }

  private async view(db: Tx, instance: InstanceRow, now: Date): Promise<InstanceView> {
    let rewardPoints = 0;
    if (instance.status === 'completed') {
      const entry = await db.pointsEntry.findFirst({
        where: {
          entryType: 'earn_survey',
          status: { not: 'reversed' },
          meta: { path: ['surveyInstanceId'], equals: instance.publicId },
        },
        select: { points: true },
      });
      rewardPoints = entry?.points ?? 0;
    } else if (instance.template.rewardEnabled && instance.status !== 'dismissed')
      rewardPoints = await this.rewards.previewPoints(db, instance.userId, 'earn_survey', now);
    return { instance, rewardPoints };
  }

  private async withCounts(rows: SurveyTemplate[], db: Tx = this.prisma): Promise<TemplateView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const counts = await db.surveyInstance.groupBy({
      by: ['templateId', 'status'],
      where: { templateId: { in: ids } },
      _count: { _all: true },
    });
    return rows.map((row) => {
      const mine = counts.filter((c) => c.templateId === row.id);
      return {
        row,
        opened: mine.reduce((a, c) => a + c._count._all, 0),
        completed: mine.filter((c) => c.status === 'completed').reduce((a, c) => a + c._count._all, 0),
      };
    });
  }

  private async record(
    tx: Tx,
    aggregateType: 'survey_template' | 'survey_instance',
    publicId: string,
    type: string,
    data: Record<string, unknown>,
    actor: Actor,
    customerId?: string,
  ) {
    const event = await this.events.record(
      tx,
      {
        type,
        aggregateType,
        aggregateId: publicId,
        payload: {
          [aggregateType === 'survey_template' ? 'templateId' : 'surveyId']: publicId,
          ...data,
          ...(customerId && { customerId }),
        },
      },
      actor,
    );
    await this.activity.record(tx, {
      aggregateType,
      aggregatePublicId: publicId,
      action: type,
      messageKey: `activity.${type}`,
      messageParams: data,
      visibility: ['internal'],
      domainEventId: event.id,
      actor,
    });
  }
}
