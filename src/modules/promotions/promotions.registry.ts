import { type Type } from '@nestjs/common';

import { StoreApplicableCodesController, StoreDealsController } from './deals.controller';
import { AdminCartCodesController, StoreCartCodesController } from './promotion-codes.controller';
import { AdminCampaignsController, AdminPromotionsController } from './promotions.controller';
import { AdminReferralsController, StoreReferralController } from './referrals.controller';
import { StorePromotionsController } from './store-promotions.controller';

export const PROMOTIONS_STORE_CONTROLLERS: Type<unknown>[] = [
  StoreCartCodesController,
  StoreReferralController,
  StorePromotionsController,
  // After StorePromotionsController: `GET promotions/mine` must win over `GET promotions/:slug`.
  StoreDealsController,
  StoreApplicableCodesController,
];
export const PROMOTIONS_ADMIN_CONTROLLERS: Type<unknown>[] = [
  AdminCampaignsController,
  AdminPromotionsController,
  AdminCartCodesController,
  AdminReferralsController,
];
