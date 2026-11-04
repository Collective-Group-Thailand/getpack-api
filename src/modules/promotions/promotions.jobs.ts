import { Injectable } from '@nestjs/common';
import { ScheduledJob } from '@platform/maintenance/scheduled-job.decorator';

import { CapacityDealsService } from './capacity-deals.service';
import { PromotionRedemptions } from './promotion-redemptions.service';
import { QuoteRecoveryService } from './quote-recovery.service';
import { ReferralsService } from './referrals.service';

/** Promotion housekeeping in the worker. */
@Injectable()
export class PromotionsJobs {
  constructor(
    private readonly redemptions: PromotionRedemptions,
    private readonly referrals: ReferralsService,
    private readonly recovery: QuoteRecoveryService,
    private readonly deals: CapacityDealsService,
  ) {}

  /** Scheduled campaigns start and campaigns / promotions end on their dates (D-053 window, D-154). */
  @ScheduledJob({ name: 'promotions.refresh_windows', every: 60_000 })
  refreshWindows(): Promise<number> {
    return this.redemptions.refreshWindows();
  }

  /** Referrals whose first order passed the claim window are checked and qualified (D-136). */
  @ScheduledJob({ name: 'referrals.qualify', every: 3_600_000 })
  qualifyReferrals(): Promise<number> {
    return this.referrals.qualifyDue();
  }

  /** Saved-quotation recovery, daily at 10:00 Bangkok inside the marketing window (D-484, PLAN §3.5.4). */
  @ScheduledJob({ name: 'promotions.quote_recovery', cron: '0 10 * * *' })
  recoverQuotes(): Promise<number> {
    return this.recovery.run();
  }

  /** D-502: capacity-driven deal drafts for next week, daily 07:20 Bangkok (hidden until Marketing approves). */
  @ScheduledJob({ name: 'promotions.capacity_deals', cron: '20 7 * * *' })
  capacityDeals(): Promise<number> {
    return this.deals.run();
  }
}
