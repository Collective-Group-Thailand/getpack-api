import { Global, Module } from '@nestjs/common';
import { SettingsAdminModule } from '@platform/settings/settings-admin.module';

import { ActivityRewardsService } from './activity-rewards.service';
import { CompanyClaimsService } from './company-claims';
import { DataRefreshService } from './data-refresh.service';
import { LoyaltyLifecycleService } from './lifecycle.service';
import { LoyaltyJobs } from './loyalty.jobs';
import { LoyaltyService } from './loyalty.service';
import { LoyaltyAnalyticsService } from './loyalty-analytics.service';
import { LoyaltyCampaignsService } from './loyalty-campaigns.service';
import { LoyaltyProgrammeAdminService } from './loyalty-programme-admin.service';
import { LoyaltyRolloutService } from './loyalty-rollout.service';
import { LoyaltySurfaceGuard, LoyaltySurfacesService } from './loyalty-surfaces.service';
import { PackagingProfileService } from './packaging-profile.service';
import { PointsCheckout } from './points-checkout.extension';
import { PointsPreviewCheckout } from './points-preview.extension';
import { ProgrammeBudgetService } from './programme-budget.service';
import { ReorderRemindersService } from './reorder-reminders.service';
import { ReviewsService } from './reviews.service';
import { RewardsService } from './rewards.service';
import { ShowcaseConsentService } from './showcase-consent.service';
import { TierPerksService } from './tier-perks.service';

/** Loyalty points and tiers (D-130…D-135): earning, crediting, redemption at checkout, expiry. */
@Global()
@Module({
  imports: [SettingsAdminModule],
  providers: [
    CompanyClaimsService,
    LoyaltyRolloutService,
    LoyaltySurfacesService,
    LoyaltySurfaceGuard,
    ProgrammeBudgetService,
    LoyaltyProgrammeAdminService,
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
    CompanyClaimsService,
    LoyaltyRolloutService,
    LoyaltySurfacesService,
    LoyaltySurfaceGuard,
    ProgrammeBudgetService,
    LoyaltyProgrammeAdminService,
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
