import { type CitRates } from '@modules/pnl/pnl-engine';
import { type PnlForecastRules, type PnlLineCatalogue } from '@modules/pnl/pnl-lines';
import { type RuleCatalogue } from '@modules/studio/print-rules';
import { type StyleLibraryContent } from '@modules/styles/style-library-content';
/**
 * Typed view of the settings the code reads (ADR-0005). Keys absent here can still be read as
 * `unknown`; add a key when a module starts using it. Values are what `setting_versions.value`
 * holds: money and percentages are decimal strings.
 */
/** D-509 the eight loyalty surface flags (`loyalty.surfaces`). */
export interface LoyaltySurfacesSetting {
  deals: boolean;
  dealsLiff: boolean;
  redeem: boolean;
  tierPerks: boolean;
  capacityDeals: boolean;
  checklist: boolean;
  pointsLiff: boolean;
  quoteRecovery: boolean;
}

/** D-510 the rollout stage, cohort and advisory gates (`loyalty.rollout`). */
export interface LoyaltyRolloutSetting {
  stage: 'internal' | 'uat' | 'percent' | 'all';
  percent: number;
  allowlistCompanyIds: string[];
  allowlistUserIds: string[];
  gates: {
    minRedemptionPct: string;
    maxLiabilityBaht: string;
    minMarginAfterPromotionsPct: string;
    maxBudgetUsePct: string;
  };
}

/** D-500 one tier's perks (`loyalty.tier_perks`). */
export interface TierPerkSetting {
  freeShippingEveryOrder?: boolean;
  prioritySupport?: boolean;
  priorityProductionSlot?: boolean;
  quarterly?: { item: string; qty: number }[];
}

export interface RefreshLifetime {
  absoluteHours: number;
  idleHours: number;
}

export interface SettingValues {
  'auth.access_token_ttl_seconds': number;
  'auth.refresh_token_lifetimes': Record<'staff' | 'partner' | 'customer', RefreshLifetime>;
  'auth.otp_policy': {
    codeLength: number;
    expirySeconds: number;
    maxAttempts: number;
    resendCooldownSeconds: number;
    maxPerPhonePerHour: number;
    maxPerIpPerHour: number;
  };
  'auth.password_lockout': { maxFailedAttempts: number; lockMinutes: number };
  'auth.device_pin_policy': { length: number; maxAttempts: number; lockMinutes: number };
  /** D-467 lifetime of a storefront → agent zone hand-off code, seconds (technical / security limit, 30–120). */
  'auth.handoff_code_ttl_seconds': number;
  'notifications.marketing_window': { from: string; to: string; timezone?: string };
  'pricing.margin_floor_pct': string;
  'quotes.validity_days': number;
  /** D-468 days a discounted price (an option offered for an agent's discount request) stays valid. */
  'quotes.discounted_validity_days': number;
  /** B-API-6: what the engine can price per side today (pending business); caps every print model. */
  'catalog.print_limits': { maxSpotColoursPerSide: number; cmykSpotAddOnEnabled: boolean };
  'fulfilment.tolerance_default_pct': string;
  'partners.peer_benchmark_min_factories': number;
  'partners.impact_simulation_window_days': number;
  /** Not seeded (D-172): reading it throws `SettingNotFoundError` until a superadmin sets it. */
  'partners.suggestion_deviation_band_pct': string;
  /** Not seeded (B2.5): RFQ first-response SLA per product type; no due date until set. */
  'rfq.sla_business_hours': number;
  /** Not seeded (B2.4): the packing helper counts no cartons until set. */
  'shipping.carton_spec': { gridCm: number; maxStackHeightCm: number; maxWeightKg: number };
  /** Not seeded (B2.4): no cartons-per-pallet figure until set. */
  'shipping.pallet_spec': { lengthCm: number; widthCm: number; maxHeightCm: number; maxWeightKg: number };
  /** Not seeded (B2.4): no D-040 group-5 suggestion until set. */
  'shipping.target_margin_pct': string;
  /** C4-API-3 (ADR-0005): carrier transit working days per shipping zone code, `default` for unlisted zones. */
  'shipping.transit_days': {
    default: { min: number; max: number };
    zones: Record<string, { min: number; max: number }>;
  };
  /** D-463 days a driver handover link stays valid at most (1–30, default 7). */
  'logistics.handover_link_ttl_days': number;
  /** D-060 calendar days until an unpaid order group is cancelled (proposed, B3.1). */
  'orders.unpaid_expiry_days': number;
  /** accounting-design §2 nature of the sale per product type code (⚖ pending CPA). */
  'tax.nature_by_product_type': {
    default: 'sale_of_goods' | 'hire_of_work';
    overrides: Record<string, 'sale_of_goods' | 'hire_of_work'>;
  };
  /** B5 finance (accounting-design §1.5, §2, §6, §7; ⚖ items pending the CPA). */
  'e_tax.email_from': string;
  'e_tax.email_cc': string;
  'e_tax.subject_date_format': 'DDMMBBBB' | 'DDMMYYYY' | 'YYYYMMDD';
  'e_tax.email_retry': { backoffMinutes: number[] };
  'tax.rounding_mode': 'line' | 'document';
  'receivables.forfeited_deposit_policy': { forfeitPct: string };
  /** Not seeded: % of the open balance per days-overdue band (`fromDays` inclusive) for P30. */
  'receivables.allowance_rates': { fromDays: number; pct: string }[];
  'documents.retention_years': number;
  'banking.auto_match': { dateWindowDays: number; amountTolerance: string };
  'tax.calendar': {
    pp30: { dayOfNextMonth: number };
    pnd3: { dayOfNextMonth: number };
    pnd53: { dayOfNextMonth: number };
    reminderDaysBefore: number;
  };
  'close.unmatched_items_threshold': number;
  /** B5.4 GL control accounts each tax report reconciles to (§7 step 7). */
  /** B5.6 business hours for the §8 exception report (Asia/Bangkok, ISO weekdays 1 = Monday). */
  'audit.business_hours': { start: string; end: string; weekdays: number[] };
  /** B5.5 first month an asset is depreciated (D-150 ⚖). */
  'fixed_assets.depreciation_start': 'acquisition_month' | 'next_month';
  'tax.gl_accounts': {
    output_vat: string[];
    input_vat: string[];
    wht_pnd3: string[];
    wht_pnd53: string[];
    /** D-421: commission withholding (s.40(2)); absent before migration 20261208000001. */
    wht_pnd1?: string[];
    wht_receivable: string[];
  };
  'orders.auto_complete_days': number;
  /** D-092 / D-442 entity-scoped company data (read with the entity scope). */
  'entity.display_name': string;
  'entity.phone': string;
  /** D-442 not seeded for a real entity: carrier bookings are refused until a superadmin sets it. */
  'entity.return_address': EntityReturnAddress;
  /** D-417 / D-420 the sales agent programme's rules. */
  'agents.rules': {
    linkCookieDays: number;
    newCustomersOnly: boolean;
    leadProtectionDays: number;
    maxOpenLeads: number;
    paymentTermsDays: number;
  };
  /** D-464 internal alert (C-Level) when commission ÷ the order's gross margin exceeds this %. Never cuts pay. */
  'agent.margin_alert_pct': string;
  /** D-468 days a deal registration protects the lead and its rate lock (PLAN A-11). */
  'agent.deal_protection_days': number;
  /** D-468 commission base (THB) from which a quote registers its deal automatically (PLAN A-11). */
  'agent.deal_registration_threshold': string;
  /** D-467 years after `endedAt` an ended agent still reads their statements and 50 ทวิ (tax record retention). */
  'agents.ended_record_access_years': number;
  /** D-468 follow-up reminders wait outside this Bangkok window (from 21:00 to 08:00). */
  /** P7 pilot switch: customer accounts (public ids) that may apply while `agents.programme` is off (Sales Manager). */
  'agents.pilot': { enabled: boolean; userIds: string[] };
  /** D-468 days a business-card photo is kept before it is purged (PDPA). */
  'agents.card_scan_retention_days': number;
  'agents.follow_up_quiet_hours': { from: string; to: string; timezone?: string };
  /** D-469 working hours (P-05: every day in `calendar.business_hours`) to the first response of a sales enquiry. */
  'sales.first_response_hours': number;
  /** D-469 how new inbound enquiries are given to reps. */
  'sales.assignment_mode': 'manual' | 'round_robin';
  /** D-469 open enquiries a rep may hold under round robin; unset = no cap. */
  'sales.max_open_per_rep': number;
  /** D-470 working hours (P-05 rule) a discount approval has before it escalates one level. */
  'sales.discount_approval_hours': number;
  /** D-470 approval matrix: a rep decides ≤ repMaxPct, a sales manager ≤ managerMaxPct (margin ≥ floor); amounts optional. */
  'sales.discount_authority': {
    repMaxPct: string;
    managerMaxPct: string;
    repMaxAmount: string | null;
    managerMaxAmount: string | null;
  };
  /** D-470 a customer is negotiation-heavy with ≥ minRounds rounds on ≥ minQuotes of their last lastQuotes quotes. */
  'sales.negotiation_heavy': { minRounds: number; minQuotes: number; lastQuotes: number };
  /** D-470 walk-away gross margin % by product class (product category code), `default` otherwise. */
  'margin.floor_pct': { default: string; byProductClass: Record<string, string> };
  /** D-470 annual cost of capital % behind the credit cost estimate (management figure, not posted). */
  'finance.cost_of_capital_annual_pct': string;
  /** D-470 bad-debt provision % of net revenue by customer credit grade; unset until Finance sets it. */
  'finance.bad_debt_provision_pct': { byGrade: Record<string, string> };
  /** D-472 the management P&L line catalogue: labels, tooltips and GL mapping (Finance Manager). */
  'pnl.line_catalogue': PnlLineCatalogue;
  /** D-472 forecast rules of the P&L planner (stage probabilities, horizon, trailing window). */
  'pnl.forecast_rules': PnlForecastRules;
  /** D-472 corporate income tax table of the P&L estimate (⚖ CPA). */
  'tax.cit_rates': CitRates;
  /** D-471 the lead-scoring rules (shape: `ScoringRules` in sales-desk/lead-scoring.ts). */
  'sales.scoring_rules': {
    base: number;
    inboundSource: Record<string, number>;
    leadSource: Record<string, number>;
    companyEmailDomain: number;
    freeEmailDomain: number;
    freeEmailDomains: string[];
    taxIdPresent: number;
    quantityBands: { min: number; points: number }[];
    valueBands: { min: string; points: number }[];
    recencyBands: { maxDays: number; points: number }[];
    repeatSignals: { min: number; points: number };
  };
  /** D-471 capture of saved studio designs not ordered (flag) and the idle days before capture. */
  'capture.studio_idle_enabled': boolean;
  'capture.studio_idle_days': number;
  /** D-471 capture of free dieline downloads by signed-in non-customers (flag). */
  'capture.dieline_download_enabled': boolean;
  /** D-465 personal income tax table (net income bands, s.48(1)). */
  'tax.pit_brackets': { upTo: string | null; ratePct: string }[];
  /** D-465 s.40(2) expense deduction for the progressive withholding: rate (0.50) and cap. */
  'tax.wht_40_2.expense_rate': string;
  'tax.wht_40_2.expense_cap': string;
  /** D-465 personal allowance used when the agent has no accepted ล.ย.01. */
  'tax.wht_40_2.personal_allowance': string;
  /** B6.3 alert threshold per operational signal (proposed). */
  'ops.alert_thresholds': Partial<Record<string, number>>;
  /** D-160 minimum contributors per prospectus figure. */
  'analytics.prospectus_min_group_size': number;
  /** D-190 / D-252 minimum distinct customers per cell built from target prices. */
  'analytics.target_price_min_group_size': number;
  /** D-252 ascending upper bounds (%) of the price-gap bands. */
  'analytics.price_gap_bands_pct': number[];
  /** D-197 / D-257 % of an approved standalone sample's product price credited on its bulk order. */
  'samples.credit_pct': string;
  /** D-197 / D-257 days after approval within which the credit applies. */
  'samples.credit_window_days': number;
  /** D-248 quantity-lever multipliers of the largest quoted quantity (no catalogue preset above it). */
  'quotes.lever_quantity_multipliers': number[];
  'claims.window_days': number;
  'discounts.cs_limit_pct': string;
  'payments.schedule_split_threshold': string;
  'campaigns.budget_alert_pct': string;
  /** D-053 rate limits on coupon code attempts (proposed). */
  'promotions.code_attempt_limits': {
    perCustomerPerHour: number;
    perIpPerHour: number;
    perDevicePerHour: number;
  };
  /** D-130…D-135 loyalty (all numbers are settings). */
  'loyalty.earn_rate': { bahtPerPoint: string; basis: string };
  'loyalty.point_value': string;
  'loyalty.expected_redemption_rate_pct': string;
  'loyalty.points_expiry': { monthsPerEarning: number; reminderDaysBefore: number };
  'loyalty.redemption_limits': { minimumBaht: string; maxPctOfOrder: string };
  /** D-134 tiers; D-478 / D-500 (P3) adds Platinum. */
  'loyalty.tiers': {
    tier: 'member' | 'silver' | 'gold' | 'platinum';
    minSpend12m: string;
    multiplier: string;
  }[];
  /** D-500 tier perks: quarterly coupons per tier, Gold+ free shipping and priority support, Platinum slot. */
  'loyalty.tier_perks': {
    member?: TierPerkSetting;
    silver?: TierPerkSetting;
    gold?: TierPerkSetting;
    platinum?: TierPerkSetting;
    grantOnUpgrade: boolean;
  };
  /** D-498 reward catalogue rules. */
  'loyalty.rewards': {
    couponValidityDays: number;
    cancelWindowDays: number;
    maxOpenPerItem: number;
    expiryReminderDaysBefore: number;
  };
  /**
   * D-135 / D-475 activity rewards in baht. Keys added in P1 are optional for versions written before it;
   * `lineLinkingBaht` is the read alias of `identityLinkBaht` for those versions.
   */
  'loyalty.activity_rewards': {
    signupBaht: string;
    reviewBaht: string;
    lineLinkingBaht?: string;
    identityLinkBaht?: string;
    phoneVerifiedBaht?: string;
    profileCompletedBaht?: string;
    taxProfileBaht?: string;
    addressBaht?: string;
    brandKitBaht?: string;
    firstDesignBaht?: string;
    teamInviteBaht?: string;
    packagingProfileBaht?: string;
    lineOaFriendBaht?: string;
    /** D-490 (P2) engagement rewards; optional for versions written before P2. */
    reviewPhotoBaht?: string;
    firstSampleBaht?: string;
    surveyBaht?: string;
    showcaseConsentBaht?: string;
    dataRefreshBaht?: string;
  };
  /** D-476 cap on activity + bonus rewards per account in a rolling 365 days (baht at the point value). */
  'loyalty.activity_cap': { bahtPer12m: string };
  /** D-490 data refresh: reward at most once per `monthsBetween`; reminder `reminderDaysBefore` days before it is due. */
  'loyalty.data_refresh': { monthsBetween: number; reminderDaysBefore: number };
  /**
   * D-490 / D-495 multipliers on `earn_order`: the payment-method bonus (every non-store-credit payment of the group in
   * `methods`) and the cap of tier × payment × reorder campaign × promotion.
   */
  'loyalty.order_multipliers': {
    paymentMethod: { multiplier: string; methods: string[] };
    maxCombined: string;
    /** D-499 (P3); absent on versions written before P3 (= ×1). */
    anniversary?: { multiplier: string };
    earlyPay?: { multiplier: string; minDaysBeforeDue: number };
    campaigns?: { best: 'single' };
  };
  /** D-493 first-order bonus and win-back lot. */
  'loyalty.lifecycle_bonuses': {
    firstOrderBaht: string;
    winback: {
      enabled: boolean;
      bonusBaht: string;
      inactiveDays: number;
      expiryDays: number;
      minDaysBetween: number;
    };
  };
  /** D-492 reorder reminder and its ×bonus window. */
  'loyalty.reorder_reminder': {
    enabled: boolean;
    minOrders: number;
    floorDays: number;
    remindDaysBefore: number;
    bonusMultiplier: string;
    windowDays: number;
  };
  /** D-491 in-app survey rules. */
  'surveys.rules': {
    enabled: boolean;
    postDeliveryDelayDays: number;
    minDaysBetweenSurveys: number;
    expiryDays: number;
    quarterlyActiveWithinDays: number;
  };
  /** D-495 / D-480 loyalty analytics windows. */
  'loyalty.analytics': {
    breakageMinMonths: number;
    repeatWindowDays: number;
    conversionWindowDays: { reorderReminder: number; winback: number; quoteRecovery: number };
  };
  /** D-120 */
  'b2b.kyc_certificate_max_age_months': number;
  'referral.rules': {
    refereeDiscountPct: string;
    refereeDiscountMaxBaht: string;
    referrerRewardBaht: string;
    maxRewardedReferralsPerMonth: number;
  };
  'payments.slip_review_sla_business_hours': number;
  /** D-175 business hours of working days (proposed). */
  'calendar.business_hours': { from: string; to: string; timezone?: string };
  'payments.qr_validity_minutes': number;
  /** Not seeded: fee 0 until Finance sets it. */
  'payments.method_fees': Record<string, { pct?: string; fixedAmount?: string }>;
  /** D-074 business days a factory has to accept a released job. */
  'production.factory_acceptance_sla_business_days': number;
  /** D-101 active factories a product type needs before auto-selection / auto-reassignment. */
  'partners.auto_selection_min_factories': number;
  /** D-076 getpack risk-based inspection sampling. */
  'qc.inspection_sampling': {
    fullInspectionFromValue: string;
    sampledBandFromValue: string;
    sampledBandRatePct: string;
    trialFactoryJobs: number;
    trialFactoryRatePct: string;
    highDefectRateThresholdPct: string;
    highDefectWindowDays: number;
    highDefectRatePct: string;
    specialFinishOrFoodUpliftPp: string;
    isoInspectionLevel: string;
    aql: { critical: string; major: string; minor: string };
  };
  /** D-070 preflight: severity per check and the technical thresholds (ADR-0009, proposed). */
  'artwork.preflight_rules': {
    severities: Record<string, 'block' | 'warn' | 'info'>;
    bleedMm: string;
    sizeToleranceMm: string;
    minEffectivePpi: number;
    safeZoneMm: string;
    minLineWidthPt: string;
    maxInkCoveragePct: number;
    /** C9 (D-457): Prepress's smallest legible text size, pt; unset → `small_text` is not evaluated. */
    minTextPt?: string | null;
    /** C9 (D-457): text below this size must be black only (no C/M/Y), pt; unset → `small_text_black` not evaluated. */
    blackOnlyTextBelowPt?: string | null;
    /** D-460: images below this effective ppi must be fixed (block); unset → `minEffectivePpi` only. */
    blockBelowPpi?: number | null;
    /** D-460: smallest reversed (knock-out) text, pt — stated in the print-file spec; no automatic check reads it yet. */
    minTextReversedPt?: string | null;
    /** D-460: per print profile (`corrugated`), thresholds over the ones above. */
    profiles?: Partial<
      Record<
        'corrugated',
        {
          bleedMm?: string;
          safeZoneMm?: string;
          minEffectivePpi?: number;
          blockBelowPpi?: number | null;
          minLineWidthPt?: string;
          maxInkCoveragePct?: number;
          minTextPt?: string | null;
          minTextReversedPt?: string | null;
          blackOnlyTextBelowPt?: string | null;
        }
      >
    >;
  };
  /** Not seeded (B4.1): no prepress due time until set. */
  'artwork.prepress_sla_business_hours': number;
  /** D-459 (DECISIONS-STAGE-A §1): days the files of a file check that never became an order are kept. */
  'artwork.file_check_retention_days': number;
  /** D-071 hired design delivery target and maximum. */
  'design.hired_design_sla': { targetBusinessDays: number; maxBusinessDays: number };
  'design.free_revision_rounds': number;
  'design.extra_revision_fee': { minimumAmount: string; pctOfDesignFee: string };
  /** Not seeded: no slip passes automatically until set (D-061). */
  'payments.slip_receiver_accounts': { accountType: string; accountNumber: string; accountNameTH?: string }[];
  /** D-221 getpack's support contacts on the storefront; not seeded (getpack's own accounts, D-005). */
  'storefront.support_channels': {
    lineOaId?: string | null;
    phone?: string | null;
    email?: string | null;
    hours?: string | null;
    /** D-458 the office line customers may visit by appointment; null until the CS Lead sets it. */
    office?: string | null;
  };
  /** D-221 first-response target of a contact-form / hand-off conversation, in business days. */
  'support.first_response_business_days': number;
  /** D-458 the team queue each contact topic is routed to (`default` for unlisted topics). */
  'support.topic_queues': { default: string; topics: Record<string, string> };
  /** D-458 first-response target per contact topic, business days; unset / unlisted → `support.first_response_business_days`. */
  'support.reply_business_days_by_topic': Record<string, number>;
  /** D-458 the call-back windows CS offers (Asia/Bangkok); unset = no call-back on the contact form. */
  'support.callback_slots': { key: string; from: string; to: string }[];
  /** D-458 what the storefront says is live / coming: business features and getpack Factory modules (config, hard rule 5). */
  'storefront.roadmap': {
    business: { key: string; status: 'live' | 'soon' }[];
    erpModules: { key: string; status: 'live' | 'in_development' }[];
  };
  /** D-309 first-proof turnaround Prepress commits to (business days); unset until Prepress sets it. */
  'artwork.first_proof_business_days': number;
  /** D-309 CS answering hours on the storefront (Asia/Bangkok); unset until the CS Lead sets them. */
  'storefront.support_hours': {
    days: 'daily' | 'business_days' | 'mon_fri' | 'mon_sat';
    open: string;
    close: string;
  };
  /** D-452 pieces the cart quantity stepper moves by (owner: 50). */
  'storefront.cart_quantity_step': number;
  /** D-452 coupon codes a cart may hold at once (owner: 3). */
  'promotions.max_codes_per_cart': number;
  /**
   * D-484 / PLAN §3.5.4 saved-quotation recovery: reminders on day `day1` and `day2` after a quotation was saved
   * (Bangkok days), the second with a single-use coupon of kind `coupon` valid `couponValidityDays`; off unless enabled.
   */
  /** D-497 working days a free rush saves when the benefit names none. */
  'promotions.free_rush': { daysSaved: number };
  /** D-502 capacity-driven deals. */
  'promotions.capacity_deal': {
    enabled: boolean;
    minFreePct: number;
    discountPct: number;
    leadTimeDaysSaved: number;
    horizonWeeks: number;
    minWeeklyCapacityUnits: number;
    validityDays: number;
  };
  /** D-485 / D-501 credit-limit tier uplift. */
  'b2b.credit_tier_uplift': {
    enabled: boolean;
    factors: Partial<Record<'silver' | 'gold' | 'platinum', string>>;
    capAmount: string;
    spendBasis: 'company_12m';
  };
  /** D-507 monthly loyalty programme budget (Bangkok month); `monthOverrides` keyed `YYYY-MM`. */
  'loyalty.programme_budget': {
    monthlyBaht: string;
    alertPcts: number[];
    monthOverrides: Record<string, string>;
  };
  /** D-509 loyalty surfaces (8 flags; `capacityDeals` is never in a store response). */
  'loyalty.surfaces': LoyaltySurfacesSetting;
  /** D-510 phased rollout; changed only through the rollout endpoints. */
  'loyalty.rollout': LoyaltyRolloutSetting;
  /** D-506 voluntary factory co-funding of capacity deals (⚖ treatment pending the CPA). */
  'promotions.cofunding': {
    enabled: boolean;
    offerResponseDays: number;
    maxFixedPerOrder: string;
    maxCapAmount: string;
    accountingTreatment: 'contra_discount' | 'supplier_discount' | 'marketing_contribution';
  };
  'promotions.quote_recovery': {
    day1: number;
    day2: number;
    coupon: 'free_shipping';
    couponValidityDays: number;
    enabled: boolean;
  };
  /** D-447 the add-on services the storefront features, in order (≤ 3 catalogue product slugs); unset = none chosen. */
  'storefront.featured_services': string[];
  /** D-448 (C1c) the style library page's staff-managed content: quick terms, swatches, trust section; unset = empty. */
  'storefront.style_library': StyleLibraryContent;
  /** D-449 A solo-owner mode (Superadmin only); unset = off. `expiresAt` is an ISO instant. */
  'approvals.solo_owner_mode': { enabled: boolean; expiresAt: string | null };
  /** D-449 A default and longest duration of solo-owner mode, in days (owner: 90). */
  'approvals.solo_owner_mode_max_days': number;
  /** D-309 typical CS reply time within support hours (minutes); unset until the CS Lead sets it. */
  'support.reply_minutes': number;
  /** D-310 homepage Studio hero presets (product owner's values; catalogue mapping per environment). */
  'catalog.hero_presets': {
    shapes: {
      id: 'mailer' | 'lid' | 'tuck';
      labelTh: string;
      styleCode?: string;
      productSlug?: string;
      /** D-459: the shape's sizes are its product's standard sizes with these codes (catalogue values, in order). */
      standardSizeCodes?: string[];
    }[];
    sizesMm: { w: number; d: number; h: number }[];
    materials: { id: 'kraft350' | 'art350' | 'corrE'; labelTh: string; optionCodes?: string[] }[];
    prints: { id: 'none' | 'one' | 'full'; labelTh: string; optionCodes?: string[] }[];
    quantities: number[];
    default: { shape: string; size: number; material: string; print: string; qty: number };
  };
  /** D-306 the assistant provider chosen by ADR-0012; unset until accepted. */
  'assistant.provider': string;
  /** D-306 the provider model id the assistant uses; unset until ADR-0012. */
  'assistant.model': string;
  /** D-305 assistant messages a customer may send per minute. */
  'assistant.messages_per_minute': number;
  /** D-305 assistant messages a customer may send per Bangkok day. */
  'assistant.messages_per_day': number;
  /** D-305 turns in one assistant session. */
  'assistant.turns_per_session': number;
  /** D-305 model cost ceiling of one assistant session (USD decimal string); unset = not configured. */
  'assistant.session_cost_ceiling_usd': string;
  /** D-305 vendor list prices per million tokens by model id (USD), for the cost ceiling. */
  'assistant.model_prices': Record<string, { inputPerMTokUsd: string; outputPerMTokUsd: string }>;
  /** D-305 days assistant sessions and turns are kept after their last turn. */
  'assistant.log_retention_days': number;
  /** D-306 evaluation pass rate (%) that clears the assistant outside local; unset = never cleared. */
  'assistant.eval_min_pass_rate_pct': number;
  /** D-303 relative week-over-week fall of a journey's conversion that alerts ops, %. */
  'analytics.journey_drop_alert_pct': number;
  /** D-303 sessions a journey needs in both weeks before its drop alerts. */
  'analytics.journey_alert_min_sessions': number;
  /** D-300 resolution target of a CS conversation in business days; unset = no target. */
  'conversations.resolution_business_days': number;
  /** D-299 hours a notification deep link stays valid. */
  'notifications.deep_link_ttl_hours': number;
  /** U-B0.1 items a customer confirms when approving a proof (approval evidence, B4.1); none until set. */
  'artwork.approval_checklist': { key: string; labelTh: string; labelEn: string }[];
  /** D-222 calendar days to answer a PDPA request. */
  'privacy.response_days': number;
  /** D-222 days a PDPA data export stays downloadable. */
  'privacy.export_link_days': number;
  /** D-185 / D-226 days a share link (design, later configuration) stays valid. */
  'configurations.share_link_days': number;
  /** D-185 days a draft configuration is kept after its last change. */
  'configurations.draft_retention_days': number;
  /** D-186 dimensional tolerance ± mm per calculator key (decimal strings); a key not listed publishes none. */
  'fulfilment.dimensional_tolerance_mm': Partial<Record<string, string>>;
  /** D-186 colour tolerance ΔE2000 for printed products (decimal strings). */
  'fulfilment.colour_tolerance_delta_e': { standard: string; flexo: string };
  /** Not seeded (D-237): the Structure Advisor rule set; `advisory.not_configured` until a Superadmin sets it. */
  'advisory.rule_set': AdvisoryRuleSet;
  /** D-212 / D-243 highest style-library wave that may be published. */
  'styles.published_wave': number;
  /** D-293 payout-run days of week (0 = Sunday); unset until Finance sets them. */
  'payouts.run_calendar': { weekdays: number[] };
  /** D-291 active API clients per company. */
  'api.max_keys_per_company': number;
  /** D-290 longest a call-off agreement holds a unit price (months). */
  'calloff.max_months': number;
  /** D-288 reorder suggestions: orders needed, intervals averaged, safety-stock days. */
  'reorder.min_orders': number;
  'reorder.average_orders': number;
  'reorder.safety_stock_days': number;
  /** D-289 months a registered tool stays reusable after its last use. */
  'tooling.reuse_months': number;
  'dielines.downloads_per_day': number;
  'dielines.downloads_per_minute': number;
  /** D-471 free dieline downloads per browser without sign-in (0 = always sign in). */
  'dielines.anonymous_free_downloads': number;
  /** D-278 the studio print-check rule catalogue (Prepress). */
  'studio.print_rules': RuleCatalogue;
  /**
   * D-455 (C7, DECISIONS-STAGE-A §2) the Studio's "แบบที่คนเริ่มบ่อย": the admins' ordered style list (on/off each) and
   * when to switch to real usage — `minDesigns` Studio designs started within `windowDays` (null = never); unset = hidden.
   */
  'studio.featured_styles': {
    styles: { code: string; enabled: boolean }[];
    usage: { minDesigns: number | null; windowDays: number };
  };
  /** D-286 studio launch targets (spec §1, Marketing). */
  'studio.funnel_targets': {
    medianMinutesToCart: number;
    artworkToCartPct: string;
    preflightPassPct: string;
    priceParityPct: string;
  };
  /** Not seeded (D-279): simplified soft-proof transforms per material class. */
  'studio.soft_proof_profiles': {
    profiles: { materialClass: string; label?: string; transform: Record<string, number | string> }[];
  };
  /** Not seeded (D-272): no partner dieline intake until set. */
  'styles.intake_terms': { textTh: string; textEn: string };
}

/** D-237 Structure Advisor rule set (decimal strings; factors 0 < f ≤ 1, applied as retained strength). */
export interface AdvisoryRuleSet {
  /** k in BCT [N] = k × ECT [kN/m] × √(caliper [mm] × perimeter [mm]) (simplified McKee). */
  mckeeConstant: string;
  /** ± % around the McKee estimate: the range shown, the low end decides. */
  uncertaintyPct: string;
  /** Corrugate formulas the relation is applied to (D-235). */
  formulas: string[];
  /** Below this margin % of the low end over the requirement, the option warns `thin_margin`. */
  thinMarginPct: string;
  factors: {
    humidity: Record<'dry' | 'normal' | 'humid' | 'very_humid', string>;
    storage: Record<'up_to_10_days' | 'up_to_30_days' | 'up_to_90_days' | 'over_90_days', string>;
    palletPattern: Record<'none' | 'column' | 'interlocked', string>;
    palletOverhang: Record<'none' | 'overhang', string>;
    transport: Record<'pickup' | 'parcel_domestic' | 'pallet_domestic' | 'sea_export', string>;
    fragility: Record<'low' | 'medium' | 'high', string>;
  };
}

/** D-442 the issuing entity's return address: the sender address on every carrier booking. */
export interface EntityReturnAddress {
  line1: string;
  line2?: string | null;
  subdistrict?: string | null;
  district: string;
  province: string;
  postcode: string;
  /** Needed only by on-demand trucks (Deliveree). */
  lat?: number | null;
  lng?: number | null;
}

export type SettingKey = keyof SettingValues;
