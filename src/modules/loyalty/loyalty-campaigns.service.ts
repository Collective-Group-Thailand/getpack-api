import { createHash } from 'node:crypto';

import { type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { assertIfMatch, etagOf } from '@common/etag/etag';
import { MoneyDecimal } from '@common/money/money';
import { PrismaService } from '@database/prisma.service';
import { type Prisma } from '@generated/prisma/client';
import { type Audience, loadAudienceFacts, matchesAudience } from '@modules/promotions/audience';
import { audienceShapeErrors } from '@modules/promotions/promotions-admin.service';
import { Injectable, Optional } from '@nestjs/common';
import { AuditService } from '@platform/audit/audit.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingsService } from '@platform/settings/settings.service';

import { CAMPAIGN_INCLUDE, type CampaignRow, LoyaltyLifecycleService } from './lifecycle.service';
import { anniversaryMonthOf, anniversaryMultiplier } from './points-math';
import { ProgrammeBudgetService } from './programme-budget.service';

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 92;

export interface CampaignInput {
  name: string;
  multiplier: string;
  startsAt: string;
  endsAt: string;
  productTypeCodes?: string[] | null;
  audience?: Audience | null;
  reason: string;
}

/** What the store shows of a campaign the caller matches (audience facts are never disclosed). */
export interface StoreCampaign {
  row: CampaignRow | null;
  id: string;
  kind: string;
  name: string | null;
  multiplier: string;
  startsAt: Date;
  endsAt: Date;
  productTypeCodes: string[] | null;
}

export const campaignEtag = (c: { publicId: string; rowVersion: number }) => etagOf(c.publicId, c.rowVersion);

type FieldError = { path: string; code: string; message: string };

/**
 * D-499 admin-rule campaign rules: multiplier 1.01–5.00 (the ×3.00 cap still applies at earning), a window of at most
 * 92 days that ends after it starts, a reason code, a conditions-v2 audience (D-494).
 */
export function campaignErrors(input: CampaignInput): FieldError[] {
  const errors: FieldError[] = [];
  if (
    !/^\d(\.\d{1,2})?$/.test(input.multiplier) ||
    new MoneyDecimal(input.multiplier).lt('1.01') ||
    new MoneyDecimal(input.multiplier).gt(5)
  )
    errors.push({ path: 'multiplier', code: 'range', message: '1.01–5.00' });
  const starts = new Date(input.startsAt).getTime();
  const ends = new Date(input.endsAt).getTime();
  if (!(ends > starts)) errors.push({ path: 'endsAt', code: 'after', message: 'must be after startsAt' });
  else if (ends - starts > MAX_WINDOW_DAYS * DAY_MS)
    errors.push({ path: 'endsAt', code: 'range', message: `at most ${MAX_WINDOW_DAYS} days` });
  if (!/^[a-z0-9_]{3,40}$/.test(input.reason))
    errors.push({ path: 'reason', code: 'pattern', message: '^[a-z0-9_]{3,40}$' });
  if (!input.name.trim()) errors.push({ path: 'name', code: 'required', message: 'a name is required' });
  if (input.audience) errors.push(...audienceShapeErrors(input.audience));
  return errors;
}

/** A stable id for the virtual anniversary campaign of a customer's month (`store.loyalty.campaigns`). */
export function anniversaryId(userPublicId: string, yearMonth: string): string {
  const h = createHash('sha256').update(`anniversary:${userPublicId}:${yearMonth}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Loyalty campaigns of P3 (D-499): Marketing's admin-rule campaigns (create, edit before start, cancel) and what the
 * store lists — my reorder campaigns (P2), the admin campaigns I match and the anniversary month as a virtual item.
 */
@Injectable()
export class LoyaltyCampaignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly lifecycle: LoyaltyLifecycleService,
    private readonly events: DomainEvents,
    private readonly audit: AuditService,
    @Optional() private readonly budget?: ProgrammeBudgetService,
  ) {}

  async storeCampaigns(userId: bigint, now = new Date()): Promise<StoreCampaign[]> {
    const [mine, admin, user, setting] = await Promise.all([
      this.lifecycle.mine(userId, now),
      this.prisma.loyaltyCampaign.findMany({
        where: { kind: 'admin_rule', status: 'active', startsAt: { lte: now }, endsAt: { gt: now } },
        include: CAMPAIGN_INCLUDE,
        orderBy: { endsAt: 'asc' },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { publicId: true, createdAt: true },
      }),
      this.settings.at('loyalty.order_multipliers', { at: now }),
    ]);
    const facts = admin.some((c) => c.audience) ? await loadAudienceFacts(this.prisma, userId, now) : null;
    const out: StoreCampaign[] = mine.filter((c) => c.kind !== 'admin_rule').map((c) => this.storeItem(c));
    for (const c of admin)
      if (matchesAudience((c.audience ?? undefined) as Audience | undefined, facts))
        out.push(this.storeItem(c));
    const anniversary = anniversaryMultiplier(user.createdAt, now, setting.value.anniversary);
    if (new MoneyDecimal(anniversary).gt(1)) {
      const b = new Date(now.getTime() + 7 * 3_600_000);
      const y = b.getUTCFullYear();
      const m = b.getUTCMonth() + 1;
      const start = new Date(`${y}-${String(m).padStart(2, '0')}-01T00:00:00+07:00`);
      const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
      out.push({
        row: null,
        id: anniversaryId(user.publicId, `${y}-${m}`),
        kind: 'anniversary',
        name: null,
        multiplier: new MoneyDecimal(anniversary).toFixed(2),
        startsAt: start,
        endsAt: new Date(new Date(`${next}T00:00:00+07:00`).getTime() - 1000),
        productTypeCodes: null,
      });
    }
    return out;
  }

  /**
   * `store.loyalty.get` `activeMultipliers` (informational, D-499): the tier, the anniversary month, the admin campaigns I
   * match and my reorder campaigns; plus the ×3.00 cap and my anniversary month.
   */
  async activeMultipliers(userId: bigint, tierMultiplier: string, now = new Date()) {
    const [campaigns, setting, month] = await Promise.all([
      this.storeCampaigns(userId, now),
      this.settings.at('loyalty.order_multipliers', { at: now }),
      this.anniversaryMonth(userId),
    ]);
    const items: {
      source: string;
      multiplier: string;
      name?: string | null;
      endsOn?: string;
      endsAt?: Date;
    }[] = [{ source: 'tier', multiplier: new MoneyDecimal(tierMultiplier).toFixed(2) }];
    for (const c of campaigns) {
      if (c.kind === 'anniversary')
        items.push({
          source: 'anniversary',
          multiplier: c.multiplier,
          endsOn: new Date(c.endsAt.getTime() + 7 * 3_600_000).toISOString().slice(0, 10),
        });
      else
        items.push({
          source: c.kind === 'admin_rule' ? 'campaign' : 'reorder',
          multiplier: c.multiplier,
          name: c.name,
          endsAt: c.endsAt,
        });
    }
    return {
      activeMultipliers: items,
      maxCombinedMultiplier: new MoneyDecimal(setting.value.maxCombined).toFixed(2),
      anniversaryMonth: month,
    };
  }

  /** The anniversary month (1–12) of the account (shown on `/account/points`). */
  async anniversaryMonth(userId: bigint): Promise<number> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { createdAt: true },
    });
    return anniversaryMonthOf(user.createdAt);
  }

  async get(publicId: string): Promise<CampaignRow> {
    const row = await this.prisma.loyaltyCampaign.findUnique({
      where: { publicId },
      include: CAMPAIGN_INCLUDE,
    });
    if (!row) throw new DomainException('http.not_found');
    return row;
  }

  async create(actor: UserActor, input: CampaignInput): Promise<CampaignRow> {
    const errors = campaignErrors(input);
    if (errors.length) throw new DomainException('validation.failed', { errors });
    return this.prisma.withTx(async (tx) => {
      // D-507: an admin-rule campaign is active from creation — refused while the budget is used up.
      if (this.budget && (await this.budget.exhausted(new Date(), tx)))
        throw new DomainException('loyalty.budget_exhausted');
      const row = await tx.loyaltyCampaign.create({
        data: {
          kind: 'admin_rule',
          name: input.name.trim(),
          multiplier: new MoneyDecimal(input.multiplier).toFixed(2),
          startsAt: new Date(input.startsAt),
          endsAt: new Date(input.endsAt),
          productTypeCodes: input.productTypeCodes ?? [],
          audience: (input.audience ?? undefined) as Prisma.InputJsonValue | undefined,
          audienceSchemaVersion: input.audience ? 2 : null,
          reason: input.reason,
          createdById: actor.userId,
        },
      });
      await this.events.record(
        tx,
        {
          type: 'loyalty.campaign_started',
          aggregateType: 'loyalty_campaign',
          aggregateId: row.publicId,
          payload: {
            campaignId: row.publicId,
            customerId: null,
            kind: 'admin_rule',
            startsAt: row.startsAt.toISOString(),
          },
        },
        actor,
      );
      await this.configAudit(tx, actor, row.publicId, 'loyalty.campaign_created', { ...input });
      return tx.loyaltyCampaign.findUniqueOrThrow({ where: { id: row.id }, include: CAMPAIGN_INCLUDE });
    });
  }

  async update(
    actor: UserActor,
    publicId: string,
    ifMatch: string | undefined,
    patch: Partial<CampaignInput>,
    now = new Date(),
  ): Promise<CampaignRow> {
    return this.prisma.withTx(async (tx) => {
      const current = await tx.loyaltyCampaign.findUnique({ where: { publicId }, include: CAMPAIGN_INCLUDE });
      if (!current || current.kind !== 'admin_rule') throw new DomainException('http.not_found');
      assertIfMatch(ifMatch, campaignEtag(current));
      if (current.status !== 'active' || current.startsAt <= now)
        throw new DomainException('loyalty.campaign_started');
      const merged: CampaignInput = {
        name: patch.name ?? current.name ?? '',
        multiplier: patch.multiplier ?? current.multiplier.toFixed(2),
        startsAt: patch.startsAt ?? current.startsAt.toISOString(),
        endsAt: patch.endsAt ?? current.endsAt.toISOString(),
        productTypeCodes:
          patch.productTypeCodes !== undefined ? patch.productTypeCodes : current.productTypeCodes,
        audience: patch.audience !== undefined ? patch.audience : (current.audience as Audience | null),
        reason: patch.reason ?? current.reason ?? '',
      };
      const errors = campaignErrors(merged);
      if (errors.length) throw new DomainException('validation.failed', { errors });
      await tx.loyaltyCampaign.update({
        where: { id: current.id },
        data: {
          name: merged.name.trim(),
          multiplier: new MoneyDecimal(merged.multiplier).toFixed(2),
          startsAt: new Date(merged.startsAt),
          endsAt: new Date(merged.endsAt),
          productTypeCodes: merged.productTypeCodes ?? [],
          audience: merged.audience ? (merged.audience as Prisma.InputJsonValue) : undefined,
          audienceSchemaVersion: merged.audience ? 2 : null,
          reason: merged.reason,
          rowVersion: { increment: 1 },
        },
      });
      await this.configAudit(tx, actor, publicId, 'loyalty.campaign_updated', { fields: Object.keys(patch) });
      return tx.loyaltyCampaign.findUniqueOrThrow({ where: { id: current.id }, include: CAMPAIGN_INCLUDE });
    });
  }

  /** Cancels an admin campaign: orders placed while it ran keep it only if earned before (`status` cancelled). */
  async cancel(actor: UserActor, publicId: string, reason: string | null): Promise<CampaignRow> {
    return this.prisma.withTx(async (tx) => {
      const current = await tx.loyaltyCampaign.findUnique({ where: { publicId } });
      if (!current || current.kind !== 'admin_rule') throw new DomainException('http.not_found');
      if (current.status === 'cancelled')
        return tx.loyaltyCampaign.findUniqueOrThrow({ where: { id: current.id }, include: CAMPAIGN_INCLUDE });
      await tx.loyaltyCampaign.update({
        where: { id: current.id },
        data: { status: 'cancelled', cancelledById: actor.userId, rowVersion: { increment: 1 } },
      });
      await this.events.record(
        tx,
        {
          type: 'loyalty.campaign_ended',
          aggregateType: 'loyalty_campaign',
          aggregateId: current.publicId,
          payload: { campaignId: current.publicId, customerId: null, kind: 'admin_rule', cancelled: true },
        },
        actor,
      );
      await this.configAudit(tx, actor, publicId, 'loyalty.campaign_cancelled', { reason });
      return tx.loyaltyCampaign.findUniqueOrThrow({ where: { id: current.id }, include: CAMPAIGN_INCLUDE });
    });
  }

  private storeItem(c: CampaignRow): StoreCampaign {
    return {
      row: c,
      id: c.publicId,
      kind: c.kind,
      name: c.name,
      multiplier: c.multiplier.toFixed(2),
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      productTypeCodes: c.productTypeCodes.length ? c.productTypeCodes : null,
    };
  }

  private async configAudit(
    tx: Prisma.TransactionClient,
    actor: UserActor,
    publicId: string,
    action: string,
    data: Record<string, unknown>,
  ) {
    await this.audit.record(tx, {
      category: 'config',
      action,
      actor,
      resourceType: 'loyalty_campaign',
      resourcePublicId: publicId,
      data: data,
    });
  }
}
