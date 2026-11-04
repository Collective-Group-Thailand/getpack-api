import { Global, Module } from '@nestjs/common';

import { ActivityRewardsService } from './activity-rewards.service';
import { DataRefreshService } from './data-refresh.service';
import { LoyaltyLifecycleService } from './lifecycle.service';
import { LoyaltyJobs } from './loyalty.jobs';
import { LoyaltyService } from './loyalty.service';
import { LoyaltyAnalyticsService } from './loyalty-analytics.service';
import { LoyaltyCampaignsService } from './loyalty-campaigns.service';
import { PackagingProfileService } from './packaging-profile.service';
import { PointsCheckout } from './points-checkout.extension';
import { PointsPreviewCheckout } from './points-preview.extension';
import { ReorderRemindersService } from './reorder-reminders.service';
import { ReviewsService } from './reviews.service';
import { RewardsService } from './rewards.service';
import { ShowcaseConsentService } from './showcase-consent.service';
import { TierPerksService } from './tier-perks.service';

/** Loyalty points and tiers (D-130…D-135): earning, crediting, redemption at checkout, expiry. */
@Global()
@Module({
  providers: [
    LoyaltyService,
    ActivityRewardsService,
    PackagingProfileService,
    ReviewsService,
    DataRefreshService,
    ShowcaseConsentService,
    LoyaltyLifecycleService,
    ReorderRemindersService,
    LoyaltyAnalyticsService,
    RewardsService,
    LoyaltyCampaignsService,
    TierPerksService,
    PointsCheckout,
    PointsPreviewCheckout,
    LoyaltyJobs,
  ],
  exports: [
    LoyaltyService,
    ActivityRewardsService,
    PackagingProfileService,
    ReviewsService,
    DataRefreshService,
    ShowcaseConsentService,
    LoyaltyLifecycleService,
    ReorderRemindersService,
    LoyaltyAnalyticsService,
    RewardsService,
    LoyaltyCampaignsService,
    TierPerksService,
  ],
})
export class LoyaltyModule {}
