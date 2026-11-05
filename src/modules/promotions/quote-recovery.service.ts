import { randomBytes } from 'node:crypto';

import { systemActor } from '@common/context/actor';
import { bangkokDate } from '@common/time/bangkok';
import { PrismaService, type Tx } from '@database/prisma.service';
import { LoyaltySurfacesService } from '@modules/loyalty/loyalty-surfaces.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';

import {
  daysBetween,
  lifecycleOf,
  type QuoteRecoverySetting,
  recoveryStep,
  type RecoveryStopReason,
} from './quote-recovery';

/** `promotions.system_key` of the free-shipping promotion the day-6 coupon is issued from (reference seed, D-484). */
export const QUOTE_RECOVERY_PROMOTION_KEY = 'quote_recovery.free_shipping';
const ACTOR = systemActor('promotions.quote_recovery');
const DAY_MS = 86_400_000;
/** Quotations looked at per run (the oldest unhandled first wait for the next run). */
const BATCH = 500;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MARKETING_CHANNELS = [
  { channel: 'email', purpose: 'marketing_email' },
  { channel: 'line', purpose: 'marketing_line' },
] as const;

const THAI_DATE = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' });
const EN_DATE = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Asia/Bangkok' });

/**
 * The daily saved-quotation recovery (worker job `promotions.quote_recovery`, D-484): for each locked quotation that
 * was not ordered, `quotation.recovery_1` on day `day1` ("ราคานี้ล็อกให้ถึงวันที่ X") and `quotation.recovery_2` on
 * day `day2` with a single-use free-shipping code valid `couponValidityDays`, issued by the promotion engine (a
 * per-customer code of the system promotion `quote_recovery.free_shipping`). At most two messages per quotation and one
 * per customer per run; stops on order, expiry, closing or a marketing opt-out (`quote_recovery_states`). Messages are
 * notification-matrix rows of category marketing (consent and quiet hours apply); nothing is sent while the setting
 * is disabled.
 */
@Injectable()
export class QuoteRecoveryService {
  private readonly logger = new Logger(QuoteRecoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
    @Optional() private readonly surfaces?: LoyaltySurfacesService,
  ) {}

  /** One run; returns the messages sent. */
  async run(at = new Date()): Promise<number> {
    const setting = (await this.settings.at('promotions.quote_recovery', { at })).value;
    await this.closeFinished(at);
    if (!setting.enabled) return 0;
    // D-509: the quote-recovery surface off sends nothing (no deploy needed).
    if (this.surfaces && !(await this.surfaces.enabled('quoteRecovery'))) return 0;
    const savedBefore = new Date(at.getTime() - (setting.day1 - 1) * DAY_MS);
    const quotes = await this.prisma.quote.findMany({
      where: {
        status: { in: ['saved', 'shared'] },
        customerUserId: { not: null },
        validUntil: { gt: at },
        convertedAt: null,
        createdAt: { lte: savedBefore },
        OR: [{ recoveryState: null }, { recoveryState: { stoppedAt: null } }],
      },
      select: { id: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: BATCH,
    });
    const contacted = new Set<bigint>();
    let sent = 0;
    for (const { id } of quotes) {
      try {
        if (await this.handle(id, setting, at, contacted)) sent += 1;
      } catch (error) {
        this.logger.error(`quote recovery failed for quote ${id}: ${(error as Error).message}`);
      }
    }
    return sent;
  }

  /** Stops the open states whose quotation was ordered, expired or closed since the last run. */
  private async closeFinished(at: Date): Promise<void> {
    const open = await this.prisma.quoteRecoveryState.findMany({
      where: {
        stoppedAt: null,
        quote: {
          OR: [
            { validUntil: { lte: at } },
            { status: { notIn: ['saved', 'shared'] } },
            { convertedAt: { not: null } },
          ],
        },
      },
      include: { quote: { select: { id: true, status: true, validUntil: true, convertedAt: true } } },
      take: BATCH,
    });
    for (const s of open) {
      const ordered = s.quote.convertedAt !== null || (await this.ordered(this.prisma, s.quote.id));
      const lifecycle = lifecycleOf(s.quote, at);
      await this.stop(
        this.prisma,
        s.quoteId,
        ordered ? 'ordered' : lifecycle === 'live' ? 'expired' : lifecycle,
        at,
      );
    }
  }

  private async handle(
    quoteId: bigint,
    setting: QuoteRecoverySetting,
    at: Date,
    contacted: Set<bigint>,
  ): Promise<boolean> {
    return this.prisma.withTx(async (tx) => {
      const quote = await tx.quote.findUniqueOrThrow({
        where: { id: quoteId },
        include: {
          customer: { select: { id: true, publicId: true } },
          productType: { select: { nameTh: true, nameEn: true } },
        },
      });
      if (!quote.customer) return false;
      if (contacted.has(quote.customer.id)) return false;
      // D-510: nothing for a quotation whose owner is outside the rollout cohort.
      if (this.surfaces && !(await this.surfaces.inCohort(quote.customer.id, tx))) return false;
      const state = await tx.quoteRecoveryState.upsert({
        where: { quoteId },
        create: { quoteId, customerUserId: quote.customer.id },
        update: {},
      });
      if (state.stoppedAt) return false;
      const today = bangkokDate(at);
      const step = recoveryStep(setting, {
        sends: state.sends,
        ageDays: daysBetween(bangkokDate(quote.createdAt), today),
        daysSinceFirst: state.firstSentAt ? daysBetween(bangkokDate(state.firstSentAt), today) : null,
        ordered: quote.convertedAt !== null || (await this.ordered(tx, quote.id)),
        lifecycle: lifecycleOf(quote, at),
        optedOut: await this.optedOut(tx, quote.customer.id),
      });
      if (step.kind === 'wait') return false;
      if (step.kind === 'stop') {
        await this.stop(tx, quoteId, step.reason, at);
        return false;
      }
      const claimed = await tx.quoteRecoveryState.updateMany({
        where: { quoteId, sends: step.message - 1, stoppedAt: null },
        data: step.message === 1 ? { sends: 1, firstSentAt: at } : { sends: 2, secondSentAt: at },
      });
      if (claimed.count === 0) return false;
      let coupon: { code: string; expiresAt: Date } | null = null;
      if (step.message === 2) {
        coupon = await this.coupon(tx, quote.customer.id, setting, at);
        if (!coupon)
          throw new Error(`system promotion ${QUOTE_RECOVERY_PROMOTION_KEY} is missing or inactive`);
        const row = await tx.couponCode.findUniqueOrThrow({
          where: { code: coupon.code },
          select: { id: true },
        });
        await tx.quoteRecoveryState.update({ where: { quoteId }, data: { couponCodeId: row.id } });
      }
      const type = `quotation.recovery_${step.message}`;
      const payload = {
        quoteId: quote.publicId,
        customerId: quote.customer.publicId,
        quoteLabel: quote.quoteCode ?? quote.productType.nameTh,
        quoteLabelEn: quote.quoteCode ?? quote.productType.nameEn,
        validUntil: THAI_DATE.format(quote.validUntil),
        validUntilEn: EN_DATE.format(quote.validUntil),
        validUntilAt: quote.validUntil.toISOString(),
        message: step.message,
        couponCode: coupon?.code ?? null,
        couponExpiresAt: coupon ? THAI_DATE.format(coupon.expiresAt) : null,
        couponExpiresAtEn: coupon ? EN_DATE.format(coupon.expiresAt) : null,
      };
      const event = await this.events.record(
        tx,
        { type, aggregateType: 'quote', aggregateId: quote.publicId, payload },
        ACTOR,
      );
      await this.activity.record(tx, {
        aggregateType: 'quote',
        aggregatePublicId: quote.publicId,
        action: type,
        messageKey: `activity.${type}`,
        messageParams: { message: step.message, couponCode: coupon?.code ?? null },
        visibility: ['internal'],
        domainEventId: event.id,
        actor: ACTOR,
      });
      contacted.add(quote.customer.id);
      return true;
    });
  }

  private async stop(db: Tx, quoteId: bigint, reason: RecoveryStopReason, at: Date): Promise<void> {
    await db.quoteRecoveryState.updateMany({
      where: { quoteId, stoppedAt: null },
      data: { stoppedAt: at, stoppedReason: reason },
    });
  }

  private async ordered(db: Tx, quoteId: bigint): Promise<boolean> {
    return (await db.order.count({ where: { quoteId } })) > 0;
  }

  /**
   * Opted out = no marketing channel left: for e-mail and LINE either the marketing preference is switched off or the
   * latest PDPA marketing consent is not granted (D-144). Such a customer gets no recovery message and no coupon.
   */
  private async optedOut(db: Tx, userId: bigint): Promise<boolean> {
    for (const { channel, purpose } of MARKETING_CHANNELS) {
      const pref = await db.notificationPreference.findUnique({
        where: { userId_channel_category: { userId, channel, category: 'marketing' } },
      });
      if (pref?.enabled === false) continue;
      const consent = await db.consentRecord.findFirst({
        where: { userId, purpose: { key: purpose } },
        orderBy: { recordedAt: 'desc' },
      });
      if (consent?.granted === true) return false;
    }
    return true;
  }

  /**
   * The day-6 coupon (D-484): a single-use code of the system free-shipping promotion assigned to the customer, valid
   * `couponValidityDays`. A customer who still holds an unused, unexpired one keeps it (never two at once).
   */
  private async coupon(
    tx: Tx,
    userId: bigint,
    setting: QuoteRecoverySetting,
    at: Date,
  ): Promise<{ code: string; expiresAt: Date } | null> {
    const promotion = await tx.promotion.findUnique({ where: { systemKey: QUOTE_RECOVERY_PROMOTION_KEY } });
    if (!promotion || promotion.status !== 'active') return null;
    const held = await tx.couponCode.findFirst({
      where: { promotionId: promotion.id, assignedUserId: userId, status: 'active', expiresAt: { gt: at } },
      orderBy: { expiresAt: 'desc' },
    });
    if (held && (held.usageLimit === null || held.usedCount < held.usageLimit))
      return { code: held.code, expiresAt: held.expiresAt! };
    const expiresAt = new Date(at.getTime() + setting.couponValidityDays * DAY_MS);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = `SHIP${[...randomBytes(8)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;
      if (await tx.couponCode.findFirst({ where: { code: { equals: code, mode: 'insensitive' } } })) continue;
      await tx.couponCode.create({
        data: { promotionId: promotion.id, code, assignedUserId: userId, usageLimit: 1, expiresAt },
      });
      return { code, expiresAt };
    }
    throw new Error('could not draw a free coupon code');
  }
}
