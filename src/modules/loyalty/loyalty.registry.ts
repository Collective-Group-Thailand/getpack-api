import { type Type } from '@nestjs/common';

import {
  AdminLoyaltyAnalyticsController,
  AdminLoyaltyCampaignsController,
  AdminLoyaltyController,
  AdminReviewsController,
  AdminShowcaseConsentsController,
  StoreLoyaltyController,
  StorePublicReviewsController,
  StoreReviewsController,
} from './loyalty.controller';
import {
  AdminLoyaltyRolloutController,
  AdminProgrammeBudgetController,
  StoreLoyaltySurfacesController,
} from './loyalty-controls.controller';
import {
  AdminRewardCatalogController,
  AdminRewardRedemptionsController,
  StoreRewardsController,
} from './rewards.controller';

export const LOYALTY_STORE_CONTROLLERS: Type<unknown>[] = [
  StoreLoyaltySurfacesController,
  StoreLoyaltyController,
  StoreReviewsController,
  StorePublicReviewsController,
  StoreRewardsController,
];
export const LOYALTY_ADMIN_CONTROLLERS: Type<unknown>[] = [
  AdminLoyaltyController,
  AdminReviewsController,
  AdminShowcaseConsentsController,
  AdminLoyaltyCampaignsController,
  AdminLoyaltyAnalyticsController,
  AdminRewardCatalogController,
  AdminRewardRedemptionsController,
  AdminProgrammeBudgetController,
  AdminLoyaltyRolloutController,
];
