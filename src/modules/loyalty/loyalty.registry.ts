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
  AdminRewardCatalogController,
  AdminRewardRedemptionsController,
  StoreRewardsController,
} from './rewards.controller';

export const LOYALTY_STORE_CONTROLLERS: Type<unknown>[] = [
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
];
