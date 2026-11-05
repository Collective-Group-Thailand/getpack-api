import { InvalidationBus } from '@common/cache/invalidation-bus';
import { systemActor } from '@common/context/actor';
import { MoneyDecimal } from '@common/money/money';
import { PrismaService, type Tx } from '@database/prisma.service';
import { Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { DomainEvents } from '@platform/domain-events/domain-events.service';
import { SettingNotFoundError, SettingsService } from '@platform/settings/settings.service';
import { SETTINGS_CACHE_TOPIC } from '@platform/settings/settings-admin.service';

import {
  bangkokMonth,
  budgetOf,
  type BudgetState,
  monthRange,
  type ProgrammeBudgetSetting,
  type SpendParts,
  stateOf,
  thresholdsReached,
  totalSpend,
  usedPctOf,
} from './programme-budget';

const D = (v: { toString(): string } | string | number | null) => new MoneyDecimal((v ?? 0).toString());
const CACHE_MS = 60_000;
const SETTING = 'loyalty.programme_budget';

export interface BudgetStateView {
  month: string;
  setting: ProgrammeBudgetSetting;
  settingVersionId: bigint;
  budget: { monthlyBaht: string; override: string | null; effective: string };
  spent: SpendParts & { total: string };
  usedPct: string;
  state: BudgetState;
}

/**
 * D-507 monthly programme budget: what this Bangkok month spent (points issued at value × the expected redemption
 * rate, getpack-funded coupon and deal discounts, tier perks, less the factory co-funding share), its state, the alerts
 * (job `loyalty.programme_budget`, every 15 minutes, once per month × threshold × budget) and the exhaustion the guards
 * read (cached 60 s in-process, recomputed on demand). Before the setting exists the budget is never exhausted.
 */
@Injectable()
export class ProgrammeBudgetService implements OnModuleInit {
  private readonly logger = new Logger(ProgrammeBudgetService.name);
  private readonly cache = new Map<string, { exhausted: boolean; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
    @Optional() private readonly bus?: InvalidationBus,
  ) {}

  /** A changed budget (an approved override) is read at once on every process; alerts re-arm by budget amount. */
  onModuleInit(): void {
    this.bus?.on(SETTINGS_CACHE_TOPIC, (key) => {
      if (!key || key === SETTING) this.cache.clear();
    });
  }

  private async resolved(db: Tx, at: Date) {
    try {
      return await this.settings.at(SETTING, { at, tx: db });
    } catch (error) {
      if (error instanceof SettingNotFoundError) return null;
      throw error;
    }
  }

  /** The four parts of a month's spend, in baht (SQL; API-CHANGES-P4 "Spend of a month"). */
  async spend(month: string, db: Tx = this.prisma, at = new Date()): Promise<SpendParts> {
    const { from, to } = monthRange(month);
    const rate = await this.settings
      .at('loyalty.expected_redemption_rate_pct', { at, tx: db })
      .then((r) => String(r.value))
      .catch(() => '100');
    const [points, discounts, factory] = await Promise.all([
      db.$queryRaw<{ credited: string | null; reversed: string | null }[]>`
        SELECT
          (SELECT sum(baht_value) FROM points_ledger
            WHERE entry_type::text LIKE 'earn%' AND status IN ('available', 'expired')
              AND coalesce(available_at, created_at) >= ${from} AND coalesce(available_at, created_at) < ${to})::text AS credited,
          (SELECT sum(abs(baht_value)) FROM points_ledger
            WHERE entry_type = 'reversal_claim_refund' AND created_at >= ${from} AND created_at < ${to})::text AS reversed`,
      db.$queryRaw<{ kind: string; applied: string | null; reversed: string | null }[]>`
        SELECT CASE WHEN p.system_key = 'tier.free_shipping' OR rr.id IS NOT NULL THEN 'perk' ELSE 'discount' END AS kind,
               sum(r.amount - r.capped_amount) FILTER (WHERE r.applied_at >= ${from} AND r.applied_at < ${to})::text AS applied,
               sum(r.amount - r.capped_amount) FILTER (WHERE r.status = 'reversed' AND r.applied_at IS NOT NULL
                                                         AND r.reversed_at >= ${from} AND r.reversed_at < ${to})::text AS reversed
          FROM promotion_redemptions r
          JOIN promotions p ON p.id = r.promotion_id
          LEFT JOIN reward_redemptions rr ON rr.coupon_code_id = r.coupon_code_id AND rr.source = 'tier_perk'
         WHERE p.origin IN ('manual', 'capacity_deal') OR p.system_key LIKE 'quote_recovery.%'
            OR p.system_key = 'tier.free_shipping' OR rr.id IS NOT NULL
         GROUP BY 1`,
      db.$queryRaw<{ share: string | null }[]>`
        SELECT sum(share_amount)::text AS share FROM cofunding_contributions
         WHERE status <> 'reversed' AND accrued_at >= ${from} AND accrued_at < ${to}`,
    ]);
    const net = (kind: string) => {
      const row = discounts.find((d) => d.kind === kind);
      return MoneyDecimal.max(D(row?.applied ?? 0).sub(D(row?.reversed ?? 0)), 0);
    };
    const pointsBaht = MoneyDecimal.max(D(points[0]?.credited ?? 0).sub(D(points[0]?.reversed ?? 0)), 0)
      .mul(rate)
      .div(100);
    return {
      points: pointsBaht.toDecimalPlaces(2, MoneyDecimal.ROUND_HALF_UP).toFixed(2),
      discounts: net('discount').toFixed(2),
      tierPerks: net('perk').toFixed(2),
      factoryShare: D(factory[0]?.share ?? 0).toFixed(2),
    };
  }

  /** The month's budget, spend, used % and state; null before the setting exists. */
  async state(month: string, db: Tx = this.prisma, at = new Date()): Promise<BudgetStateView | null> {
    const setting = await this.resolved(db, at);
    if (!setting) return null;
    const budget = budgetOf(setting.value, month);
    const parts = await this.spend(month, db, at);
    const total = totalSpend(parts);
    const usedPct = usedPctOf(total, budget.effective);
    this.cache.set(month, {
      exhausted: stateOf(usedPct, setting.value.alertPcts) === 'exhausted',
      at: Date.now(),
    });
    return {
      month,
      setting: setting.value,
      settingVersionId: setting.versionId,
      budget: { monthlyBaht: D(setting.value.monthlyBaht).toFixed(2), ...budget },
      spent: { ...parts, total },
      usedPct,
      state: stateOf(usedPct, setting.value.alertPcts),
    };
  }

  /**
   * Whether the Bangkok month of `at` has used its budget up — the guards (`budget_exhausted`) and the order
   * multipliers read it. Cached 60 s in-process; recomputed when older.
   */
  async exhausted(at = new Date(), db: Tx = this.prisma): Promise<boolean> {
    const month = bangkokMonth(at);
    const hit = this.cache.get(month);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.exhausted;
    try {
      return (await this.state(month, db))?.state === 'exhausted';
    } catch (error) {
      // A failed read never blocks Marketing or checkout: the job and the next read try again.
      this.logger.warn(`programme budget unavailable: ${(error as Error).message}`);
      return false;
    }
  }

  /** The job (every 15 minutes): fires each threshold reached once per month × threshold × budget. */
  async runAlerts(now = new Date()): Promise<number> {
    const month = bangkokMonth(now);
    const view = await this.state(month, this.prisma, now);
    if (!view || D(view.spent.total).lte(0)) return 0;
    let fired = 0;
    for (const pct of thresholdsReached(view.usedPct, view.setting.alertPcts)) {
      const created = await this.prisma.withTx(async (tx) => {
        const exists = await tx.programmeBudgetAlert.findUnique({
          where: {
            month_thresholdPct_budgetAmount: {
              month,
              thresholdPct: pct,
              budgetAmount: view.budget.effective,
            },
          },
        });
        if (exists) return false;
        const alert = await tx.programmeBudgetAlert.create({
          data: {
            month,
            thresholdPct: pct,
            budgetAmount: view.budget.effective,
            spentAmount: view.spent.total,
            settingVersionId: view.settingVersionId,
            firedAt: now,
          },
        });
        await this.events.record(
          tx,
          {
            type: 'programme_budget.threshold_reached',
            aggregateType: 'programme_budget',
            aggregateId: month,
            payload: {
              alertId: String(alert.id),
              month,
              pct,
              usedPct: view.usedPct,
              budget: view.budget.effective,
              spent: view.spent.total,
              link: '/admin/marketing/loyalty/budget',
            },
          },
          systemActor('loyalty.programme_budget'),
        );
        return true;
      });
      if (created) fired += 1;
    }
    return fired;
  }

  alerts(month: string) {
    return this.prisma.programmeBudgetAlert.findMany({
      where: { month },
      orderBy: [{ firedAt: 'asc' }, { id: 'asc' }],
    });
  }
}
