import { DomainException } from '@common/errors/domain.exception';
import { formatMoney, MoneyDecimal } from '@common/money/money';
import { type Tx } from '@database/prisma.service';
import {
  type CheckoutDraft,
  type CheckoutExtension,
  CheckoutExtensions,
} from '@modules/checkout/checkout.extensions';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SettingsService } from '@platform/settings/settings.service';

import { actualBuyCost, marginBreach } from './margin-guard';

const D = (v: { toString(): string } | string) => new MoneyDecimal(v.toString());

/**
 * D-504 cost basis (order 60, after samples, before promotions): an order that repeats one already produced uses the
 * actual purchase cost of that job — the production job's priced buy cost at the same producer (a production job,
 * never a sample's mockup) — instead of the
 * partner price table, so every later guard (promotion engine, points, this module's stack guard) sees it. Internal
 * only: `buyCostNet` is never in a store response.
 */
@Injectable()
export class CostBasisCheckout implements CheckoutExtension, OnModuleInit {
  readonly key = 'cost_basis';
  readonly order = 60;

  constructor(private readonly extensions: CheckoutExtensions) {}

  onModuleInit(): void {
    this.extensions.register(this);
  }

  async adjust(draft: CheckoutDraft, db: Tx): Promise<void> {
    const sources: Record<number, 'actual' | 'table'> = {};
    for (const [i, o] of draft.orders.entries()) {
      sources[i] = 'table';
      if (o.reorderOfOrderId === null || o.selectedFactoryId === null) continue;
      const job = await db.productionJob.findFirst({
        where: {
          orderId: o.reorderOfOrderId,
          factoryId: o.selectedFactoryId,
          // A bulk order made from a sample (D-257) repeats a mockup, whose per-piece cost says nothing of a run.
          jobKind: 'production',
          status: { notIn: ['cancelled', 'rejected'] },
        },
        orderBy: { id: 'desc' },
        select: { buyPriceSnapshot: true, quantityOrdered: true },
      });
      const snap = job?.buyPriceSnapshot as { priced?: boolean; buyCostNet?: string | null } | undefined;
      if (!job || !snap?.priced || !snap.buyCostNet) continue;
      const legCost = o.legs.reduce((a, l) => a.add(l.cost ?? 0), D(0));
      const actual = actualBuyCost(
        { buyCostNet: snap.buyCostNet, quantity: job.quantityOrdered },
        o.quantity,
        legCost,
      );
      if (!actual) continue;
      o.buyCostNet = actual;
      sources[i] = 'actual';
    }
    draft.state[this.key] = sources;
  }
}

/**
 * D-504 stack guard (order 320, after promotions 100, points 200 and discounts 300): the discounts of each order
 * together never take it below the margin floor (approved discounts: below zero); the first discount that would is
 * refused with `promotions.margin_floor` and the checkout (preview or placement) stops, so no negative-margin order is
 * ever placed. Orders without a discount or without a known cost are unaffected.
 */
@Injectable()
export class MarginGuardCheckout implements CheckoutExtension, OnModuleInit {
  readonly key = 'margin_guard';
  readonly order = 320;

  constructor(
    private readonly extensions: CheckoutExtensions,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.extensions.register(this);
  }

  async adjust(draft: CheckoutDraft): Promise<void> {
    if (draft.orders.every((o) => o.discounts.length === 0)) return;
    const floor = String((await this.settings.at('pricing.margin_floor_pct', { at: draft.at })).value);
    for (const [i, o] of draft.orders.entries()) {
      if (o.discounts.length === 0) continue;
      const breach = marginBreach(
        {
          net: formatMoney(o.lines.reduce((a, l) => a.add(l.netAmount), D(0))),
          buyCostNet: o.buyCostNet ? formatMoney(o.buyCostNet) : null,
          discounts: o.discounts.map((d) => ({
            source: d.source,
            amount: d.amount,
            label:
              (d.meta?.['code'] as string | null | undefined) ??
              (d.source === 'points_redemption' ? 'points' : null),
          })),
        },
        floor,
      );
      if (breach)
        throw new DomainException('promotions.margin_floor', {
          params: {
            orderIndex: i,
            source: breach.source,
            ...(breach.label && { code: breach.label }),
            bound: breach.bound,
          },
        });
    }
  }
}
