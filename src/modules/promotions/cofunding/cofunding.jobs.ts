import { Injectable } from '@nestjs/common';
import { ScheduledJob } from '@platform/maintenance/scheduled-job.decorator';

import { CofundingOffersService } from './cofunding-offers.service';

/** D-506 co-funding housekeeping in the worker. */
@Injectable()
export class CofundingJobs {
  constructor(private readonly offers: CofundingOffersService) {}

  /** Hourly at :35 — unanswered offers expire, accepted ones whose window or deal ended are ended. */
  @ScheduledJob({ name: 'promotions.cofunding_offers', cron: '35 * * * *' })
  expireAndEnd(): Promise<number> {
    return this.offers.expireAndEnd();
  }
}
