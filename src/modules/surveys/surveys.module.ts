import { Global, Module } from '@nestjs/common';

import { SurveysJobs } from './surveys.jobs';
import { SurveysService } from './surveys.service';

/** In-app surveys (D-482, D-491): templates, instances, responses and the survey reward. */
@Global()
@Module({
  providers: [SurveysService, SurveysJobs],
  exports: [SurveysService],
})
export class SurveysModule {}
