import { LookupHasher } from '@common/crypto/lookup-hasher';
import { Global, Module } from '@nestjs/common';

import { BundlePricingService } from './bundle-pricing.service';
import { CapacityDealsService } from './capacity-deals.service';
import { DealsService } from './deals.service';
import { IdentityFingerprints } from './identity-fingerprints.service';
import { CostBasisCheckout, MarginGuardCheckout } from './margin-guard.extension';
import { PromotionCheckout } from './promotion-checkout.extension';
import { PromotionCodes } from './promotion-codes.service';
import { PromotionRedemptions } from './promotion-redemptions.service';
import { PromotionsJobs } from './promotions.jobs';
import { PromotionsAdminService } from './promotions-admin.service';
import { QuoteRecoveryService } from './quote-recovery.service';
import { ReferralsService } from './referrals.service';

/**
 * Promotions, campaigns and coupons (D-053, D-154): Marketing admin, coupon codes on the cart, the
 * checkout extension with the pure engine, and redemptions reserved / applied / reversed.
 */
@Global()
@Module({
  providers: [
    LookupHasher,
    IdentityFingerprints,
    PromotionsAdminService,
    PromotionCodes,
    PromotionRedemptions,
    PromotionCheckout,
    CostBasisCheckout,
    MarginGuardCheckout,
    ReferralsService,
    PromotionsJobs,
    DealsService,
    QuoteRecoveryService,
    BundlePricingService,
    CapacityDealsService,
  ],
  exports: [
    QuoteRecoveryService,
    DealsService,
    BundlePricingService,
    PromotionsAdminService,
    PromotionCodes,
    PromotionRedemptions,
    IdentityFingerprints,
    ReferralsService,
    CapacityDealsService,
  ],
})
export class PromotionsModule {}
