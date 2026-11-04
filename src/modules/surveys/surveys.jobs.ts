import { Injectable } from '@nestjs/common';
import { ScheduledJob } from '@platform/maintenance/scheduled-job.decorator';

import { SurveysService } from './surveys.service';

/** In-app surveys in the worker (D-491). */
@Injectable()
export class SurveysJobs {
  constructor(private readonly surveys: SurveysService) {}

  /** Mornings: expire old instances, open post-delivery and quarterly surveys. */
  @ScheduledJob({ name: 'surveys.open_due', cron: '0 8 * * *' })
  openDue(): Promise<number> {
    return this.surveys.openDue();
  }
}
