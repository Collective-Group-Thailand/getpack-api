import { Injectable } from '@nestjs/common';
import { ScheduledJob } from '@platform/maintenance/scheduled-job.decorator';

import { CreditService } from './credit.service';
import { CreditUpliftService } from './credit-uplift.service';

/** B2B credit housekeeping in the worker. */
@Injectable()
export class CompaniesJobs {
  constructor(
    private readonly credit: CreditService,
    private readonly uplift: CreditUpliftService,
  ) {}

  /** Due reminders and the overdue block (D-122). */
  @ScheduledJob({ name: 'companies.dunning', every: 3_600_000 })
  dunning() {
    return this.credit.runDunning();
  }

  /** `company.statement_ready` for last month, checked daily (D-125). */
  @ScheduledJob({ name: 'companies.statements', every: 86_400_000 })
  statements(): Promise<number> {
    return this.credit.statementsReady();
  }

  /** D-485 / D-501: the credit-limit tier uplift, nightly 03:10 Bangkok (only when `b2b.credit_tier_uplift.enabled`). */
  @ScheduledJob({ name: 'b2b.credit_tier_uplift', cron: '10 3 * * *' })
  creditTierUplift(): Promise<number> {
    return this.uplift.run();
  }
}
