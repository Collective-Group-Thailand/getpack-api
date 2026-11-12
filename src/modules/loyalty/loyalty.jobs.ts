import { Injectable } from '@nestjs/common';
import { ScheduledJob } from '@platform/maintenance/scheduled-job.decorator';

import { DataRefreshService } from './data-refresh.service';
import { LoyaltyLifecycleService } from './lifecycle.service';
import { LoyaltyService } from './loyalty.service';
import { ProgrammeBudgetService } from './programme-budget.service';
import { ReorderRemindersService } from './reorder-reminders.service';
import { RewardsService } from './rewards.service';
import { TierPerksService } from './tier-perks.service';

/** Loyalty housekeeping in the worker. */
@Injectable()
export class LoyaltyJobs {
  constructor(
    private readonly loyalty: LoyaltyService,
    private readonly dataRefresh: DataRefreshService,
    private readonly lifecycle: LoyaltyLifecycleService,
    private readonly reminders: ReorderRemindersService,
    private readonly rewards: RewardsService,
    private readonly perks: TierPerksService,
    private readonly budget: ProgrammeBudgetService,
  ) {}

  /** D-507: this month's programme-budget spend; alerts at each threshold once per month × threshold × budget. */
  @ScheduledJob({ name: 'loyalty.programme_budget', cron: '*/15 * * * *' })
  programmeBudget(): Promise<number> {
    return this.budget.runAlerts();
  }

  /** Earnings past their claim window are credited (D-132). */
  @ScheduledJob({ name: 'loyalty.credit_due', every: 3_600_000 })
  creditDue(): Promise<number> {
    return this.loyalty.creditDue();
  }

  /** Lots past 12 months expire (D-132, P12). */
  @ScheduledJob({ name: 'loyalty.expire', every: 3_600_000 })
  expire(): Promise<number> {
    return this.loyalty.expireDue();
  }

  /** One reminder per lot 30 days before it expires (D-132). */
  @ScheduledJob({ name: 'loyalty.remind_expiring', every: 3_600_000 })
  remind(): Promise<number> {
    return this.loyalty.remindExpiring();
  }

  /** Tiers from 12-month spend, nightly (D-134). */
  @ScheduledJob({ name: 'loyalty.recalculate_tiers', every: 86_400_000 })
  recalculateTiers(): Promise<number> {
    const now = new Date();
    // D-500: Platinum and the quarterly perk coupons (idempotent per user × tier × quarter × perk).
    return this.loyalty.recalculateTiers(now, (tx, userId, tier, changed) =>
      this.perks.grantFor(tx, userId, tier, changed, now),
    );
  }

  /** D-492: predict every SKU's stock-out, send due reorder reminders and open their ×1.5 campaigns (before D-288). */
  @ScheduledJob({ name: 'loyalty.reorder_reminders', cron: '40 9 * * *' })
  reorderReminders(): Promise<number> {
    return this.reminders.run();
  }

  /** D-492: campaigns past their window end; sent reminders whose reorder was placed become converted. */
  @ScheduledJob({ name: 'loyalty.campaigns_end', every: 3_600_000 })
  campaignsEnd(): Promise<number> {
    return this.lifecycle.endCampaigns();
  }

  /** D-493: the win-back lot for customers whose last order is more than 90 days old. */
  @ScheduledJob({ name: 'loyalty.winback', cron: '30 10 * * *' })
  winback(): Promise<number> {
    return this.lifecycle.winback();
  }

  /** D-490: the yearly data-refresh reminder (marketing), once per cycle. */
  @ScheduledJob({ name: 'loyalty.data_refresh_remind', cron: '0 11 * * *' })
  remindDataRefresh(): Promise<number> {
    return this.dataRefresh.remindDue();
  }

  /** D-498: unused reward coupons past their end expire (P12C). */
  @ScheduledJob({ name: 'rewards.expire', every: 3_600_000 })
  expireRewards(): Promise<number> {
    return this.rewards.expireDue();
  }

  /** D-498: one reminder per reward coupon `expiryReminderDaysBefore` days before it ends. */
  @ScheduledJob({ name: 'rewards.remind_expiring', cron: '0 10 * * *' })
  remindRewards(): Promise<number> {
    return this.rewards.remindExpiring();
  }
}
