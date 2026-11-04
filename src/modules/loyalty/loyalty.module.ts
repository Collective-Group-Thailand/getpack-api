import { Global, Module } from '@nestjs/common';

import { ActivityRewardsService } from './activity-rewards.service';
import { LoyaltyJobs } from './loyalty.jobs';
import { LoyaltyService } from './loyalty.service';
import { PackagingProfileService } from './packaging-profile.service';
import { PointsCheckout } from './points-checkout.extension';
import { PointsPreviewCheckout } from './points-preview.extension';
import { ReviewsService } from './reviews.service';

/** Loyalty points and tiers (D-130…D-135): earning, crediting, redemption at checkout, expiry. */
@Global()
@Module({
  providers: [
    LoyaltyService,
    ActivityRewardsService,
    PackagingProfileService,
    ReviewsService,
    PointsCheckout,
    PointsPreviewCheckout,
    LoyaltyJobs,
  ],
  exports: [LoyaltyService, ActivityRewardsService, PackagingProfileService, ReviewsService],
})
export class LoyaltyModule {}
