import { type Type } from '@nestjs/common';

import { AdminSurveysController, StoreSurveysController } from './surveys.controller';

export const SURVEYS_STORE_CONTROLLERS: Type<unknown>[] = [StoreSurveysController];
export const SURVEYS_ADMIN_CONTROLLERS: Type<unknown>[] = [AdminSurveysController];
