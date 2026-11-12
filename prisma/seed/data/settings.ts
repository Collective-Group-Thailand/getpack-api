/**
 * Settings defaults from docs/decisions.md (B1.2 step 3, ADR-0005). Every value cites its decision;
 * Proposed / ⚖ values are flagged with `confirmation`. Values a decision leaves open are NOT seeded:
 * human code formats (schema-design Q-2).
 * Money and percentages are decimal strings (CLAUDE.md); percentages are in percent (10 = 10 %).
 */
import { ADVISORY_RULE_SET_SCHEMA } from '../../../src/modules/advisory/rule-set';
import { PIT_BRACKETS_SEED } from '../../../src/modules/agents/agent-wht';
import {
  CIT_RATES_SCHEMA,
  CIT_RATES_SEED,
  PNL_FORECAST_RULES_SCHEMA,
  PNL_FORECAST_RULES_SEED,
  PNL_LINE_CATALOGUE_SCHEMA,
  PNL_LINE_CATALOGUE_SEED,
} from '../../../src/modules/pnl/pnl-lines';
import { STYLE_LIBRARY_CONTENT_SCHEMA } from '../../../src/modules/styles/style-library-content';
import { HERO_PRESETS, heroPresetsAmendment } from './hero-presets';
import { INTAKE_TERMS_V1 } from './intake-terms';
import { STUDIO_PRINT_RULES } from './studio';

export type Confirmation = 'confirmed' | 'proposed' | 'pending_cpa' | 'pending_business';

export interface SettingSeed {
  key: string;
  valueType:
    | 'string'
    | 'integer'
    | 'decimal'
    | 'money'
    | 'percent'
    | 'boolean'
    | 'enum'
    | 'json'
    | 'time_of_day_window';
  value: unknown;
  /** JSON schema fragment stored in `settings.value_schema` (allowed enum values, bounds). */
  valueSchema?: Record<string, unknown>;
  description: string;
  decisions: string[];
  confirmation?: Confirmation;
  ownerRole?: string;
  /**
   * Definition only: the setting exists (so its owner can create the first version) but no value is
   * seeded because no decision gives one; readers treat it as "not set".
   */
  unset?: true;
  /**
   * Also give a setting that already exists without any version its seeded value as version 1 (a value decided
   * after the setting was first defined with `unset`). Never touches a setting that has a version.
   */
  fillIfUnset?: true;
  /**
   * C11 (D-459): bring a database whose setting already has a version in line with a later owner decision, without
   * touching what anyone set: `amend` gets the value in force and returns the value of ONE new effective-dated
   * version from now (approved, `reason`), or `undefined` when there is nothing to add — it must return `undefined`
   * once its own change is in force (idempotent) and whenever a person already decided the part it is about.
   * Skipped while a version is pending approval. History is never edited.
   */
  amendInForce?: { reason: string; amend: (current: unknown) => unknown };
  /**
   * C11 (D-459): an existing row also takes this seed's `confirmation` (e.g. a routing the owner confirmed after it
   * was seeded as proposed). Metadata only — the value is never changed by it.
   */
  syncConfirmation?: true;
  /**
   * P4 (D-507): the approval policy every change of the setting goes through (`settings.approval_policy_key`), set when
   * the setting is created and on an existing row that has none. Never removed by the seed.
   */
  approvalPolicy?: string;
}

/**
 * D-460 (C12, DECISIONS-STAGE-A §17.1): the Prepress profile of `artwork.preflight_rules` — recommended by the assistant
 * as head of Prepress, delegated by the owner 2026-10-29. Base thresholds (offset / digital on paper board) and the
 * `corrugated` print profile (corrugated board, flexo) over them.
 */
export const PREFLIGHT_RULES_C12 = {
  severities: {
    size_mismatch: 'block',
    missing_bleed: 'block',
    // Warn below `minEffectivePpi`; below `blockBelowPpi` the engine fails it as must fix.
    low_resolution: 'warn',
    rgb_colour: 'warn',
    fonts_not_embedded: 'block',
    safe_zone: 'info',
    thin_lines: 'info',
    overprint: 'info',
    ink_coverage: 'info',
    ink_count: 'block',
    small_text: 'warn',
    small_text_black: 'warn',
    barcode: 'info',
    // Own-file uploads (the file check) must carry their die lines; the order's own submissions are matched by the team.
    die_layer: 'block',
  },
  bleedMm: '3',
  sizeToleranceMm: '1',
  minEffectivePpi: 300,
  blockBelowPpi: 150,
  safeZoneMm: '3',
  minLineWidthPt: '0.25',
  maxInkCoveragePct: 300,
  minTextPt: '6',
  minTextReversedPt: '8',
  blackOnlyTextBelowPt: '12',
  profiles: {
    corrugated: {
      safeZoneMm: '5',
      minEffectivePpi: 200,
      blockBelowPpi: 100,
      minTextPt: '7',
      minLineWidthPt: '0.5',
      maxInkCoveragePct: 240,
    },
  },
} as const;

/** The values the seed gave before D-460 (D-070 / D-459): a part still equal to these was never changed by a person. */
const PREFLIGHT_BEFORE_C12 = {
  severities: { fonts_not_embedded: 'info' },
  bleedMm: '3',
  minEffectivePpi: 300,
  safeZoneMm: '3',
  minLineWidthPt: '0.25',
  maxInkCoveragePct: 300,
} as const;

/**
 * D-460 seed amendment of `artwork.preflight_rules`: once (nothing while a print profile is already set), and per part
 * only where nobody decided it — an unset threshold or severity is filled, a seed default is replaced, anything else is
 * kept. Pure; exported for the unit test.
 */
export function amendPreflightRulesC12(current: unknown): unknown {
  const value = current as Record<string, unknown> | null;
  if (!value || typeof value !== 'object' || typeof value['severities'] !== 'object' || !value['severities'])
    return undefined;
  if (value['profiles'] !== undefined) return undefined;
  const severities = { ...(value['severities'] as Record<string, string>) };
  const decided = PREFLIGHT_RULES_C12.severities as Record<string, string>;
  const before = PREFLIGHT_BEFORE_C12.severities as Record<string, string>;
  for (const [check, severity] of Object.entries(decided))
    if (severities[check] === undefined || severities[check] === before[check]) severities[check] = severity;
  const next: Record<string, unknown> = { ...value, severities };
  const unset = (v: unknown) => v === undefined || v === null || v === '';
  for (const key of [
    'bleedMm',
    'minEffectivePpi',
    'safeZoneMm',
    'minLineWidthPt',
    'maxInkCoveragePct',
  ] as const)
    if (unset(next[key]) || next[key] === PREFLIGHT_BEFORE_C12[key]) next[key] = PREFLIGHT_RULES_C12[key];
  for (const key of ['blockBelowPpi', 'minTextPt', 'minTextReversedPt', 'blackOnlyTextBelowPt'] as const)
    if (unset(next[key])) next[key] = PREFLIGHT_RULES_C12[key];
  next['profiles'] = PREFLIGHT_RULES_C12.profiles;
  return next;
}

/** One `shipping.transit_days` window: working days, `max` ≥ `min` (a lower `max` is read as `min`). */
const TRANSIT_WINDOW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['min', 'max'],
  properties: {
    min: { type: 'integer', minimum: 0, maximum: 30 },
    max: { type: 'integer', minimum: 0, maximum: 30 },
  },
} as const;

/**
 * D-475 (PLAN §2.1, P1): activity rewards in baht. `lineLinkingBaht` stays as the read alias of `identityLinkBaht`
 * for databases seeded before P1; `reviewBaht` is unchanged in P1.
 */
export const LOYALTY_ACTIVITY_REWARDS_P1 = {
  signupBaht: '50.00',
  identityLinkBaht: '20.00',
  lineLinkingBaht: '20.00',
  phoneVerifiedBaht: '20.00',
  profileCompletedBaht: '50.00',
  taxProfileBaht: '100.00',
  addressBaht: '20.00',
  brandKitBaht: '50.00',
  firstDesignBaht: '20.00',
  teamInviteBaht: '50.00',
  packagingProfileBaht: '100.00',
  lineOaFriendBaht: '20.00',
  reviewBaht: '10.00',
} as const;

/** D-490 (P2, PLAN §2.2): the engagement rewards; the review reward rises from THB 10 (D-135) to THB 25. */
export const LOYALTY_ACTIVITY_REWARDS_P2 = {
  ...LOYALTY_ACTIVITY_REWARDS_P1,
  reviewBaht: '25.00',
  reviewPhotoBaht: '25.00',
  firstSampleBaht: '50.00',
  surveyBaht: '20.00',
  showcaseConsentBaht: '100.00',
  dataRefreshBaht: '30.00',
} as const;
const P2_REWARD_KEYS = [
  'reviewPhotoBaht',
  'firstSampleBaht',
  'surveyBaht',
  'showcaseConsentBaht',
  'dataRefreshBaht',
] as const;

const BAHT = { type: 'string', pattern: '^\\d+\\.\\d{2}$' } as const;

/** Shape of `loyalty.activity_rewards` (checked by the seed and by every setting change). */
export const LOYALTY_ACTIVITY_REWARDS_SCHEMA = {
  type: 'object',
  required: ['signupBaht', 'reviewBaht'],
  properties: Object.fromEntries(Object.keys(LOYALTY_ACTIVITY_REWARDS_P2).map((k) => [k, BAHT])),
  additionalProperties: false,
};

/**
 * Brings a database seeded before P1 to the D-475 keys: adds the missing ones, never changes a value someone set
 * (the identity-link reward follows the LINE-linking value in force). `undefined` once every key is present.
 */
export function amendActivityRewardsP1(current: unknown): unknown {
  const value = current as Record<string, unknown> | null;
  if (!value || typeof value !== 'object') return undefined;
  const missing = Object.keys(LOYALTY_ACTIVITY_REWARDS_P1).filter((k) => value[k] === undefined);
  if (missing.length === 0) return undefined;
  const next: Record<string, unknown> = { ...value };
  for (const key of missing)
    next[key] =
      key === 'identityLinkBaht' && typeof value['lineLinkingBaht'] === 'string'
        ? value['lineLinkingBaht']
        : LOYALTY_ACTIVITY_REWARDS_P1[key as keyof typeof LOYALTY_ACTIVITY_REWARDS_P1];
  return next;
}

/**
 * P1 + P2 (D-475, D-490): adds every missing key (P1 as above; P2 at the D-490 values) in one version. Only while a P2
 * key is missing — i.e. once, on a database seeded before P2 — the review reward goes from the earlier seed's 10.00 to
 * 25.00; a value someone set (anything but 10.00) is kept. `undefined` once every key is present (idempotent: a later
 * Marketing change back to 10.00 is never undone).
 */
export function amendActivityRewardsP2(current: unknown): unknown {
  const value = current as Record<string, unknown> | null;
  if (!value || typeof value !== 'object') return undefined;
  const p1 = amendActivityRewardsP1(value) as Record<string, unknown> | undefined;
  const base: Record<string, unknown> = p1 ?? { ...value };
  const missingP2 = P2_REWARD_KEYS.filter((k) => base[k] === undefined);
  if (missingP2.length === 0) return p1;
  for (const key of missingP2) base[key] = LOYALTY_ACTIVITY_REWARDS_P2[key];
  if (base['reviewBaht'] === LOYALTY_ACTIVITY_REWARDS_P1.reviewBaht)
    base['reviewBaht'] = LOYALTY_ACTIVITY_REWARDS_P2.reviewBaht;
  return base;
}

const INT = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum }) as const;
const MULTIPLIER = { type: 'string', pattern: '^[1-5](\\.\\d{1,2})?$' } as const;

// --- Loyalty P3 (plans/P3-PLAN.md §2; D-478, D-485, D-497…D-503) -----------------------------------------------

const MONEY2 = { type: 'string', pattern: '^\\d{1,12}\\.\\d{2}$' } as const;
const UUID_STRING = {
  type: 'string',
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
} as const;
const DECIMAL2 = { type: 'string', pattern: '^\\d{1,12}\\.\\d{2}$' } as const;

/** D-134 tiers before P3 (member, silver, gold) — what an existing database holds unless a person changed it. */
const LOYALTY_TIERS_P1 = [
  { tier: 'member', minSpend12m: '0.00', multiplier: '1' },
  { tier: 'silver', minSpend12m: '50000.00', multiplier: '1.25' },
  { tier: 'gold', minSpend12m: '200000.00', multiplier: '1.5' },
];
/** D-478 / D-500: Platinum at THB 500,000 in 12 months, ×2. */
export const LOYALTY_TIERS_P3 = [
  ...LOYALTY_TIERS_P1,
  { tier: 'platinum', minSpend12m: '500000.00', multiplier: '2' },
];

/** C11 amendment (D-478): adds Platinum once, only while the value in force has no Platinum tier. */
export function amendTiersP3(current: unknown): unknown {
  if (!Array.isArray(current)) return undefined;
  const rows = current as { tier?: string }[];
  if (rows.some((r) => r.tier === 'platinum')) return undefined;
  return [...rows, LOYALTY_TIERS_P3[3]];
}

export const ORDER_MULTIPLIERS_P3_KEYS = {
  anniversary: { multiplier: '2.00' },
  earlyPay: { multiplier: '1.20', minDaysBeforeDue: 1 },
  campaigns: { best: 'single' },
} as const;

/** C11 amendment (D-499): the anniversary, early-pay and campaign keys, each only while it is missing. */
export function amendOrderMultipliersP3(current: unknown): unknown {
  const value = current as Record<string, unknown> | null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const missing = (
    Object.keys(ORDER_MULTIPLIERS_P3_KEYS) as (keyof typeof ORDER_MULTIPLIERS_P3_KEYS)[]
  ).filter((k) => value[k] === undefined);
  if (missing.length === 0) return undefined;
  const next: Record<string, unknown> = { ...value };
  for (const k of missing) next[k] = ORDER_MULTIPLIERS_P3_KEYS[k];
  return next;
}

export const TIER_PERKS_P3 = {
  silver: { quarterly: [{ item: 'free_shipping', qty: 1 }] },
  gold: { freeShippingEveryOrder: true, prioritySupport: true, quarterly: [] },
  platinum: {
    freeShippingEveryOrder: true,
    prioritySupport: true,
    priorityProductionSlot: true,
    quarterly: [{ item: 'free_rush', qty: 1 }],
  },
  grantOnUpgrade: true,
};

const TIER_PERK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    freeShippingEveryOrder: { type: 'boolean' },
    prioritySupport: { type: 'boolean' },
    priorityProductionSlot: { type: 'boolean' },
    quarterly: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        required: ['item', 'qty'],
        additionalProperties: false,
        properties: { item: { type: 'string', pattern: '^[a-z0-9_]{3,40}$' }, qty: INT(1, 5) },
      },
    },
  },
} as const;

/**
 * D-471 the proposed lead-scoring rules (Sales Manager tunes them as new effective-dated versions). No decision gives
 * the weights: they are a starting proposal — base 10, a source, company vs free e-mail, tax id, quantity and value
 * bands, recency, repeat signals; repeat visits to pricing pages are not scored (PDPA purpose limitation).
 */
export const SCORING_RULES_SEED = {
  base: 10,
  inboundSource: {
    contact_form: 15,
    rfq: 20,
    line_chat: 10,
    manual: 10,
    studio_idle: 10,
    dieline_download: 5,
  },
  leadSource: { manual: 5, card_scan: 10, csv_import: 0, link: 15, staff: 10 },
  companyEmailDomain: 15,
  freeEmailDomain: -5,
  freeEmailDomains: [
    'gmail.com',
    'googlemail.com',
    'hotmail.com',
    'hotmail.co.th',
    'outlook.com',
    'outlook.co.th',
    'live.com',
    'msn.com',
    'yahoo.com',
    'yahoo.co.th',
    'ymail.com',
    'icloud.com',
    'me.com',
    'proton.me',
    'protonmail.com',
  ],
  taxIdPresent: 15,
  quantityBands: [
    { min: 1000, points: 5 },
    { min: 5000, points: 10 },
    { min: 20000, points: 15 },
  ],
  valueBands: [
    { min: '20000.00', points: 5 },
    { min: '100000.00', points: 10 },
    { min: '500000.00', points: 15 },
  ],
  recencyBands: [
    { maxDays: 1, points: 15 },
    { maxDays: 7, points: 10 },
    { maxDays: 30, points: 5 },
  ],
  repeatSignals: { min: 3, points: 5 },
};

export const SETTINGS: readonly SettingSeed[] = [
  // --- Pricing & selling
  {
    key: 'pricing.margin_floor_pct',
    valueType: 'percent',
    value: '10',
    description: 'D-012 margin floor: reassignment, discounts and promotions never go below it',
    decisions: ['D-012', 'D-063'],
  },
  {
    key: 'quotes.validity_days',
    valueType: 'integer',
    value: 15,
    description: 'D-051 quotation validity with price lock (days)',
    decisions: ['D-051'],
  },
  {
    key: 'quotes.discounted_validity_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-468 (PLAN A-10, §7) days a discounted price offered for an agent’s discount request stays valid, with its ' +
      'conditions printed; standard quotations keep `quotes.validity_days`',
    decisions: ['D-468'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'catalog.print_limits',
    valueType: 'json',
    value: { maxSpotColoursPerSide: 1, cmykSpotAddOnEnabled: false },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['maxSpotColoursPerSide', 'cmykSpotAddOnEnabled'],
      properties: {
        maxSpotColoursPerSide: { type: 'integer', minimum: 1, maximum: 8 },
        cmykSpotAddOnEnabled: { type: 'boolean' },
      },
    },
    description:
      'D-443 / B-API-6: what the engine can price per print side — the most spot colours on a side and whether ' +
      'CMYK + spot colour is offered. Caps every catalogue print model; beyond it the configurator offers nothing ' +
      'and a store calculation gets the quote path',
    decisions: ['D-443'],
    confirmation: 'pending_business',
    ownerRole: 'admin',
  },
  {
    key: 'discounts.cs_limit_pct',
    valueType: 'percent',
    value: '5',
    description: 'D-052 discount CS may give without a discount memo',
    decisions: ['D-052'],
  },
  {
    key: 'campaigns.budget_alert_pct',
    valueType: 'percent',
    value: '80',
    description: 'D-154 Marketing is alerted when a campaign has used this share of its budget',
    decisions: ['D-154'],
  },
  {
    key: 'promotions.code_attempt_limits',
    valueType: 'json',
    value: { perCustomerPerHour: 10, perIpPerHour: 30, perDevicePerHour: 10 },
    description: 'D-053 abuse control: coupon code attempts allowed per customer, IP and device each hour',
    decisions: ['D-053'],
    confirmation: 'proposed',
  },

  {
    key: 'promotions.max_codes_per_cart',
    valueType: 'integer',
    value: 3,
    valueSchema: { minimum: 1, maximum: 10 },
    description:
      'D-452 coupon codes a cart may hold at once (D-053); the cart refuses one more with `promotions.code_invalid` ' +
      '(reason `too_many_codes`) and the storefront shows the limit from `CartDto.maxCodes` (owner C5 prompt: max 3)',
    decisions: ['D-452', 'D-053'],
    ownerRole: 'marketing',
  },
  {
    key: 'promotions.free_rush',
    valueType: 'json',
    value: { daysSaved: 2 },
    valueSchema: {
      type: 'object',
      required: ['daysSaved'],
      additionalProperties: false,
      properties: { daysSaved: INT(1, 5) },
    },
    description:
      'D-497 free rush: working days a `free_rush` benefit without its own `daysSaved` takes off the standard promise; ' +
      'applied only when the production calendar can take the order that much earlier (otherwise the code stays ' +
      'unused). Owned by the Partner Manager (operations; no separate operations role exists)',
    decisions: ['D-497'],
    ownerRole: 'partner_manager',
  },
  {
    key: 'promotions.capacity_deal',
    valueType: 'json',
    value: {
      enabled: true,
      minFreePct: 30,
      discountPct: 5,
      leadTimeDaysSaved: 3,
      horizonWeeks: 1,
      minWeeklyCapacityUnits: 1,
      validityDays: 7,
    },
    valueSchema: {
      type: 'object',
      required: [
        'enabled',
        'minFreePct',
        'discountPct',
        'leadTimeDaysSaved',
        'horizonWeeks',
        'minWeeklyCapacityUnits',
        'validityDays',
      ],
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        minFreePct: INT(1, 100),
        discountPct: INT(1, 50),
        leadTimeDaysSaved: INT(0, 30),
        horizonWeeks: INT(1, 4),
        minWeeklyCapacityUnits: INT(1, 100000),
        validityDays: INT(1, 14),
      },
    },
    description:
      'D-502 capacity-driven deals (worker `promotions.capacity_deals` 07:20): a product type whose free capacity next ' +
      'week (D-101 weekly capacity − bookings, summed over every factory, never per factory) is at least `minFreePct` ' +
      '% of at least `minWeeklyCapacityUnits` gets one hidden automatic promotion of `discountPct` % for that week, ' +
      'published only after the Marketing approval `capacity_deal_publish`; the lead-time line names ' +
      '`leadTimeDaysSaved` only when the calendar allows it. `enabled: false` turns the provider off',
    decisions: ['D-502', 'D-101'],
    ownerRole: 'marketing',
  },
  // --- Loyalty P4 (plans/P4-PLAN.md §2; D-506, D-507, D-509, D-510) ------------------------------------------
  {
    key: 'loyalty.programme_budget',
    valueType: 'json',
    value: { monthlyBaht: '200000.00', alertPcts: [80, 100], monthOverrides: {} },
    valueSchema: {
      type: 'object',
      required: ['monthlyBaht', 'alertPcts', 'monthOverrides'],
      additionalProperties: false,
      properties: {
        monthlyBaht: MONEY2,
        alertPcts: { type: 'array', minItems: 1, maxItems: 5, items: INT(1, 100) },
        monthOverrides: {
          type: 'object',
          propertyNames: { pattern: '^\\d{4}-(0[1-9]|1[0-2])$' },
          additionalProperties: MONEY2,
        },
      },
    },
    description:
      'D-507 monthly loyalty programme budget (Bangkok calendar month): points issued (at value × the expected ' +
      'redemption rate), getpack-funded coupon and deal discounts and tier perks, less the factory co-funding share. ' +
      'The budget of a month is `monthOverrides[YYYY-MM]` or `monthlyBaht`. Alerts at each `alertPcts` (job ' +
      '`loyalty.programme_budget`, every 15 minutes) go to Marketing and Finance; at 100 % the publish guard ' +
      '`budget_exhausted` refuses new discretionary activations and campaign-type multipliers stop for the rest of the ' +
      'month. Nothing earned, issued or published is revoked. Every change (an override included) is approved by the ' +
      'Finance Manager, then C-Level (`programme_budget_override`). THB 200,000 proposed: the Finance Manager sets the ' +
      'real figure',
    decisions: ['D-507'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
    approvalPolicy: 'programme_budget_override',
  },
  {
    key: 'loyalty.surfaces',
    valueType: 'json',
    value: {
      deals: true,
      dealsLiff: true,
      redeem: true,
      tierPerks: true,
      capacityDeals: true,
      checklist: true,
      pointsLiff: true,
      quoteRecovery: true,
    },
    valueSchema: {
      type: 'object',
      required: [
        'deals',
        'dealsLiff',
        'redeem',
        'tierPerks',
        'capacityDeals',
        'checklist',
        'pointsLiff',
        'quoteRecovery',
      ],
      additionalProperties: false,
      properties: {
        deals: { type: 'boolean' },
        dealsLiff: { type: 'boolean' },
        redeem: { type: 'boolean' },
        tierPerks: { type: 'boolean' },
        capacityDeals: { type: 'boolean' },
        checklist: { type: 'boolean' },
        pointsLiff: { type: 'boolean' },
        quoteRecovery: { type: 'boolean' },
      },
    },
    description:
      'D-509 loyalty surfaces, toggled without a deploy: a store endpoint of a surface that is off answers ' +
      '`loyalty.feature_disabled` (404) — `deals` (deal pages and saved deals), `redeem` (reward catalogue; my coupons ' +
      'stay), `checklist` (earn checklist; earning continues), `tierPerks` (no perks shown or granted, no ' +
      '`tier.free_shipping`); `capacityDeals` stops the capacity-deal worker, their publication and co-funding offers ' +
      '(admin only, never in a store response); `quoteRecovery` stops the saved-quotation messages; `dealsLiff` / ' +
      '`pointsLiff` hide the LIFF pages (web gates). Published deals, issued coupons, points and checkout keep working',
    decisions: ['D-509', 'D-440'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.rollout',
    valueType: 'json',
    value: {
      stage: 'internal',
      percent: 0,
      allowlistCompanyIds: [],
      allowlistUserIds: [],
      gates: {
        minRedemptionPct: '15.00',
        maxLiabilityBaht: '500000.00',
        minMarginAfterPromotionsPct: '18.00',
        maxBudgetUsePct: '100.00',
      },
    },
    valueSchema: {
      type: 'object',
      required: ['stage', 'percent', 'allowlistCompanyIds', 'allowlistUserIds', 'gates'],
      additionalProperties: false,
      properties: {
        stage: { enum: ['internal', 'uat', 'percent', 'all'] },
        percent: INT(0, 99),
        allowlistCompanyIds: { type: 'array', maxItems: 500, items: UUID_STRING },
        allowlistUserIds: { type: 'array', maxItems: 500, items: UUID_STRING },
        gates: {
          type: 'object',
          required: [
            'minRedemptionPct',
            'maxLiabilityBaht',
            'minMarginAfterPromotionsPct',
            'maxBudgetUsePct',
          ],
          additionalProperties: false,
          properties: {
            minRedemptionPct: DECIMAL2,
            maxLiabilityBaht: DECIMAL2,
            minMarginAfterPromotionsPct: DECIMAL2,
            maxBudgetUsePct: DECIMAL2,
          },
        },
      },
    },
    description:
      'D-510 phased rollout of the loyalty programme, stages `internal → uat → percent → all`. The cohort is a stable ' +
      'hash of the company public id (the user public id without a company) below `percent` at stage `percent`, ' +
      'everyone at `all`, plus `allowlistCompanyIds` / `allowlistUserIds` at every stage (`internal` and `uat` use the ' +
      'allowlists only). Out-of-cohort accounts keep the pre-P1 baseline earning (order points at the tier multiplier, ' +
      'sign-up, LINE link, review, referral, checkout redemption) and see no loyalty surfaces; points already earned ' +
      'stay usable. `gates` are advisory targets shown on the rollout screen. Changed only through the rollout ' +
      'endpoints: an advance needs `loyalty_rollout_advance` (Finance Manager), a rollback applies at once',
    decisions: ['D-510'],
    confirmation: 'proposed',
    ownerRole: 'marketing',
  },
  {
    key: 'promotions.cofunding',
    valueType: 'json',
    value: {
      enabled: true,
      offerResponseDays: 3,
      maxFixedPerOrder: '5000.00',
      maxCapAmount: '200000.00',
      accountingTreatment: 'contra_discount',
    },
    valueSchema: {
      type: 'object',
      required: ['enabled', 'offerResponseDays', 'maxFixedPerOrder', 'maxCapAmount', 'accountingTreatment'],
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        offerResponseDays: INT(1, 14),
        maxFixedPerOrder: MONEY2,
        maxCapAmount: MONEY2,
        accountingTreatment: { enum: ['contra_discount', 'supplier_discount', 'marketing_contribution'] },
      },
    },
    description:
      'D-506 voluntary factory co-funding of capacity deals: Marketing offers a factory a share of one deal (% of the ' +
      'discount 1–100 or a fixed amount per order up to `maxFixedPerOrder`, a total cap up to `maxCapAmount`, answer ' +
      'within `offerResponseDays` by default); only accepted offers count, on that deal’s orders whose job the factory ' +
      'accepted, netted from that order’s payout on its own billing-statement line (P20F; P20FR on a cancel or full ' +
      'refund). ⚖ `accountingTreatment` `contra_discount` (Cr 4915, VAT 0, WHT base reduced) until the CPA confirms; ' +
      '`supplier_discount` and `marketing_contribution` are refused until implemented',
    decisions: ['D-506', 'D-033'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },
  {
    key: 'promotions.quote_recovery',
    valueType: 'json',
    value: { day1: 3, day2: 6, coupon: 'free_shipping', couponValidityDays: 7, enabled: false },
    valueSchema: {
      type: 'object',
      required: ['day1', 'day2', 'coupon', 'couponValidityDays', 'enabled'],
      additionalProperties: false,
      properties: {
        day1: { type: 'integer', minimum: 1, maximum: 14 },
        day2: { type: 'integer', minimum: 2, maximum: 14 },
        coupon: { enum: ['free_shipping'] },
        couponValidityDays: { type: 'integer', minimum: 1, maximum: 30 },
        enabled: { type: 'boolean' },
      },
    },
    description:
      'D-484 / PLAN §3.5.4 saved-quotation recovery (worker `promotions.quote_recovery`, daily): a locked quotation ' +
      '(D-051) not ordered gets `quotation.recovery_1` on day `day1` and `quotation.recovery_2` with a single-use ' +
      'free-shipping coupon (valid `couponValidityDays`) on day `day2`; at most 2 messages, none after an order, the ' +
      'quotation expiring or a marketing opt-out. Disabled by default; the UAT rehearsal seed enables it',
    decisions: ['D-484', 'D-051'],
    ownerRole: 'marketing',
  },

  // --- Payments & payouts
  {
    key: 'payments.schedule_split_threshold',
    valueType: 'money',
    value: '20000.00',
    description:
      'D-020 order value (THB) from which the 50 % deposit + 50 % before shipping schedule applies',
    decisions: ['D-020'],
  },
  {
    key: 'payments.slip_review_sla_business_hours',
    valueType: 'integer',
    value: 4,
    description: 'D-061 Finance SLA for slips that fail automatic verification (business hours)',
    decisions: ['D-061'],
  },
  {
    key: 'payouts.advance_pct',
    valueType: 'percent',
    value: '30',
    description: 'D-022 default factory advance paid on job acceptance',
    decisions: ['D-022'],
  },
  {
    key: 'payouts.balance_trigger',
    valueType: 'enum',
    value: 'after_pod_and_claim_window',
    valueSchema: { enum: ['after_pod_and_claim_window', 'after_pod', 'immediate'] },
    description: 'D-022 default trigger of the factory balance payout',
    decisions: ['D-022'],
  },
  {
    key: 'payouts.retention_pct',
    valueType: 'percent',
    value: '5',
    description: 'D-022 default retention held from the factory balance payout',
    decisions: ['D-022'],
  },
  {
    key: 'payouts.retention_release_days',
    valueType: 'integer',
    value: 30,
    description: 'D-164 days after the claim window closes until the retention is released',
    decisions: ['D-164', 'D-022'],
  },

  // --- Production, delivery, claims
  {
    key: 'production.factory_acceptance_sla_business_days',
    valueType: 'integer',
    value: 1,
    description: 'D-074 time a factory has to accept a released job (business days)',
    decisions: ['D-074'],
  },
  {
    key: 'fulfilment.tolerance_default_pct',
    valueType: 'percent',
    value: '5',
    description: 'D-163 default quantity tolerance ± % (shortage and overage) until a factory sets its own',
    decisions: ['D-163', 'D-021'],
  },
  {
    key: 'orders.auto_complete_days',
    valueType: 'integer',
    value: 7,
    description: 'D-081 days after delivery until an order completes automatically',
    decisions: ['D-081'],
  },
  {
    key: 'claims.window_days',
    valueType: 'integer',
    value: 7,
    description: 'D-082 claim window after receipt (days)',
    decisions: ['D-082'],
  },
  {
    key: 'qc.inspection_sampling',
    valueType: 'json',
    value: {
      fullInspectionFromValue: '300000.00',
      sampledBandFromValue: '100000.00',
      sampledBandRatePct: '20',
      trialFactoryJobs: 3,
      trialFactoryRatePct: '100',
      highDefectRateThresholdPct: '3',
      highDefectWindowDays: 90,
      highDefectRatePct: '50',
      specialFinishOrFoodUpliftPp: '20',
      isoInspectionLevel: 'II',
      aql: { critical: '0', major: '2.5', minor: '4.0' },
    },
    description: 'D-076 getpack risk-based inspection sampling (ISO 2859-1)',
    decisions: ['D-076'],
  },

  // --- Artwork & prepress (D-070, B4.1)
  {
    key: 'artwork.preflight_rules',
    valueType: 'json',
    value: PREFLIGHT_RULES_C12,
    description:
      'D-070 preflight: block on size mismatch or missing bleed; D-459: block on an ink count the chosen print cannot print; ' +
      'D-460 (C12, Prepress values recommended by the assistant, delegated by the owner 2026-10-29): bleed 3 mm, safe zone ' +
      '3 mm (corrugated 5), images warn < 300 ppi and must fix < 150 (corrugated flexo 200 / 100), text ≥ 6 pt (reversed 8, ' +
      'corrugated 7), small text below 12 pt in 100 % K only (warn), lines ≥ 0.25 pt (corrugated 0.5), ink coverage ≤ 300 % ' +
      '(corrugated 240), fonts embedded or outlined (must fix), die lines on own-file uploads (must fix). Prepress may change ' +
      'any of them from a date; the print-file spec is docs/design/upload-redesign/PRINT-FILE-SPEC.md',
    decisions: ['D-070', 'D-459', 'D-460'],
    syncConfirmation: true,
    // An existing database gets the C12 profile once (D-460): only while no print profile is set, and each part only
    // where the value in force is still the earlier seed default — a person's choice is kept.
    amendInForce: {
      reason:
        'Seed amendment from D-460: Prepress thresholds and print profiles (delegated by the owner 2026-10-29, C12)',
      amend: amendPreflightRulesC12,
    },
  },
  {
    key: 'artwork.file_check_retention_days',
    valueType: 'integer',
    // DECISIONS-STAGE-A §1 (owner 2026-10-25): files of unordered drafts are kept 90 days; D-459 applies it to checks.
    value: 90,
    valueSchema: { minimum: 1, maximum: 3650 },
    description:
      'D-459 days the files uploaded to a file check (D-457) that never became an order are kept after the check was last touched; then the purge job deletes them (DECISIONS-STAGE-A §1: unordered drafts 90 days)',
    decisions: ['D-459', 'D-457'],
  },
  {
    key: 'artwork.prepress_sla_business_hours',
    valueType: 'integer',
    value: null,
    unset: true,
    description:
      'D-070 prepress queue: business hours to answer a submission; no decision gives it, no due time until set',
    decisions: ['D-070'],
    confirmation: 'pending_business',
  },

  // --- Design services (D-071)
  {
    key: 'design.hired_design_sla',
    valueType: 'json',
    value: { targetBusinessDays: 5, maxBusinessDays: 10 },
    description: 'D-071 hired design delivery target and maximum',
    decisions: ['D-071'],
  },
  {
    key: 'design.free_revision_rounds',
    valueType: 'integer',
    value: 3,
    description: 'D-071 free revision rounds per hired design',
    decisions: ['D-071'],
  },
  {
    key: 'design.extra_revision_fee',
    valueType: 'json',
    value: { minimumAmount: '500.00', pctOfDesignFee: '20' },
    description: 'D-071 fee per revision round from round 4: max(minimum, % of the design fee)',
    decisions: ['D-071'],
  },

  // --- Loyalty & referral (D-130…D-136)
  {
    key: 'loyalty.earn_rate',
    valueType: 'json',
    value: { bahtPerPoint: '500.00', basis: 'paid_before_vat_excluding_shipping' },
    description: 'D-130 one point per THB 500 paid (before VAT, excluding shipping)',
    decisions: ['D-130'],
  },
  {
    key: 'loyalty.point_value',
    valueType: 'money',
    value: '2.50',
    description: 'D-131 value of one point (THB); posting rule P10',
    decisions: ['D-131'],
  },
  {
    key: 'loyalty.expected_redemption_rate_pct',
    valueType: 'percent',
    value: '60',
    description:
      'D-131 / P10 expected redemption rate for the points liability (accounting-design.md §5, ⚖ points liability method); 60 % provisional until the PLAN §6 breakage report has 12 months of data (D-480)',
    decisions: ['D-131', 'D-033', 'D-480'],
    confirmation: 'pending_cpa',
  },
  {
    key: 'loyalty.points_expiry',
    valueType: 'json',
    value: { monthsPerEarning: 12, reminderDaysBefore: 30 },
    description: 'D-132 points expire 12 months per earning, reminder 30 days before',
    decisions: ['D-132'],
  },
  {
    key: 'loyalty.redemption_limits',
    valueType: 'json',
    value: { minimumBaht: '10.00', maxPctOfOrder: '20' },
    description: 'D-133 minimum redemption (THB equivalent) and maximum share of the order value',
    decisions: ['D-133'],
  },
  {
    key: 'loyalty.tiers',
    valueType: 'json',
    value: LOYALTY_TIERS_P3,
    description:
      'D-134 tiers by 12-month spend with earn multipliers; D-478 / D-500 (P3): Platinum from THB 500,000 ×2 ' +
      '(member 0 ×1, silver 50,000 ×1.25, gold 200,000 ×1.5)',
    decisions: ['D-134', 'D-478', 'D-500'],
    ownerRole: 'marketing',
    amendInForce: {
      reason:
        'Seed amendment from D-478 / D-500: the Platinum tier (plans/P3-PLAN.md §2, owner delegated 2026-11-04)',
      amend: amendTiersP3,
    },
  },
  {
    key: 'loyalty.tier_perks',
    valueType: 'json',
    value: TIER_PERKS_P3,
    valueSchema: {
      type: 'object',
      required: ['silver', 'gold', 'platinum', 'grantOnUpgrade'],
      additionalProperties: false,
      properties: {
        member: TIER_PERK_SCHEMA,
        silver: TIER_PERK_SCHEMA,
        gold: TIER_PERK_SCHEMA,
        platinum: TIER_PERK_SCHEMA,
        grantOnUpgrade: { type: 'boolean' },
      },
    },
    description:
      'D-500 tier perks: `quarterly` coupons granted once per user × tier × quarter (`tier_perk_grants`) at the first ' +
      'run of a quarter and on an upgrade when `grantOnUpgrade`; silver 1 free-shipping coupon a quarter; gold free ' +
      'shipping on every order (system promotion `tier.free_shipping`) and priority support; platinum = gold + 1 ' +
      'free-rush coupon a quarter + priority production slot (planner flag only). A downgrade never revokes a coupon',
    decisions: ['D-500', 'D-478'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.rewards',
    valueType: 'json',
    value: { couponValidityDays: 90, cancelWindowDays: 7, maxOpenPerItem: 2, expiryReminderDaysBefore: 7 },
    valueSchema: {
      type: 'object',
      required: ['couponValidityDays', 'cancelWindowDays', 'maxOpenPerItem', 'expiryReminderDaysBefore'],
      additionalProperties: false,
      properties: {
        couponValidityDays: INT(7, 365),
        cancelWindowDays: INT(0, 30),
        maxOpenPerItem: INT(1, 10),
        expiryReminderDaysBefore: INT(0, 60),
      },
    },
    description:
      'D-498 reward catalogue: a redeemed coupon is valid `couponValidityDays` unless the item says otherwise; an ' +
      'unused catalogue coupon may be cancelled for its points within `cancelWindowDays`; at most `maxOpenPerItem` ' +
      'unused coupons of one item; `reward.coupon_expiring` `expiryReminderDaysBefore` days before expiry. Never ' +
      'cash-out or transfer',
    decisions: ['D-498', 'D-479'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.activity_rewards',
    valueType: 'json',
    value: LOYALTY_ACTIVITY_REWARDS_P2,
    valueSchema: LOYALTY_ACTIVITY_REWARDS_SCHEMA,
    description:
      'D-135 / D-475 / D-490 activity rewards in baht, converted to points at the point value (rounded down, D-131); ' +
      'one per account (identity links once per provider); P2: review THB 25 (+ THB 25 once per review with a photo), ' +
      'first sample THB 50, survey THB 20 per survey, showcase consent THB 100 when Marketing approves, data refresh ' +
      'THB 30 at most once per `loyalty.data_refresh.monthsBetween`; all under the D-476 cap; `lineLinkingBaht` is ' +
      'kept for rows written before P1',
    decisions: ['D-135', 'D-475', 'D-490', 'D-131'],
    amendInForce: {
      reason:
        'Seed amendment from D-475 / D-490: the P1 onboarding and P2 engagement rewards (PLAN §2.1, §2.2, owner delegated 2026-11-04)',
      amend: amendActivityRewardsP2,
    },
  },
  {
    key: 'loyalty.activity_cap',
    valueType: 'json',
    value: { bahtPer12m: '1500.00' },
    valueSchema: {
      type: 'object',
      required: ['bahtPer12m'],
      additionalProperties: false,
      properties: { bahtPer12m: { type: 'string', pattern: '^\\d+\\.\\d{2}$' } },
    },
    description:
      'D-476 cap on non-transactional points: activity and bonus rewards per account in a rolling 365 days, in ' +
      'baht at the point value (THB 1,500 = 600 points); order and referral earnings are not capped',
    decisions: ['D-476', 'D-131'],
  },
  {
    key: 'loyalty.data_refresh',
    valueType: 'json',
    value: { monthsBetween: 12, reminderDaysBefore: 14 },
    valueSchema: {
      type: 'object',
      required: ['monthsBetween', 'reminderDaysBefore'],
      additionalProperties: false,
      properties: { monthsBetween: INT(1, 36), reminderDaysBefore: INT(0, 60) },
    },
    description:
      'D-490 data refresh (`/account/confirm-data`): confirming company, tax profiles and addresses earns ' +
      '`dataRefreshBaht` at most once per `monthsBetween` months (an earlier confirmation is stamped, no reward); ' +
      '`loyalty.data_refresh_due` is sent `reminderDaysBefore` days before it is due (marketing, worker ' +
      '`loyalty.data_refresh_remind` daily 11:00)',
    decisions: ['D-490'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.order_multipliers',
    valueType: 'json',
    value: {
      paymentMethod: { multiplier: '1.20', methods: ['scb_qr', 'scb_qr_cross_bank', 'bank_transfer_slip'] },
      maxCombined: '3.00',
      ...ORDER_MULTIPLIERS_P3_KEYS,
    },
    valueSchema: {
      type: 'object',
      required: ['paymentMethod', 'maxCombined'],
      additionalProperties: false,
      properties: {
        paymentMethod: {
          type: 'object',
          required: ['multiplier', 'methods'],
          additionalProperties: false,
          properties: {
            multiplier: MULTIPLIER,
            methods: {
              type: 'array',
              uniqueItems: true,
              items: {
                enum: [
                  'scb_qr',
                  'scb_qr_cross_bank',
                  'card_2c2p',
                  'online_banking_2c2p',
                  'bank_transfer_slip',
                  'credit_term_transfer',
                  'card_instalment_2c2p',
                  'scb_direct_debit',
                ],
              },
            },
          },
        },
        maxCombined: MULTIPLIER,
        anniversary: {
          type: 'object',
          required: ['multiplier'],
          additionalProperties: false,
          properties: { multiplier: MULTIPLIER },
        },
        earlyPay: {
          type: 'object',
          required: ['multiplier', 'minDaysBeforeDue'],
          additionalProperties: false,
          properties: { multiplier: MULTIPLIER, minDaysBeforeDue: INT(1, 60) },
        },
        campaigns: {
          type: 'object',
          required: ['best'],
          additionalProperties: false,
          properties: { best: { enum: ['single'] } },
        },
      },
    },
    description:
      'D-490 / D-495 multipliers on order points (`earn_order` = ⌊⌊base ÷ THB 500⌋ × tier × payment × reorder ' +
      'campaign × best promotion multiplier⌋): paying every non-store-credit payment of the order group with one of ' +
      '`methods` (QR or bank transfer) gives `paymentMethod.multiplier`; the combined multiplier never exceeds ' +
      '`maxCombined` (×3.00). Order-linked, so not under the D-476 activity cap. Finance is informed of changes. ' +
      'D-499 (P3): `anniversary` ×2 in the Bangkok calendar month the account was created (from the first ' +
      'anniversary), `earlyPay` ×1.2 when a credit-term group is settled in full by one receipt at least ' +
      '`minDaysBeforeDue` days before it is due (applied when the pending entry is credited), and the best single ' +
      'admin campaign (`campaigns.best`); all under `maxCombined`',
    decisions: ['D-490', 'D-495', 'D-130', 'D-499'],
    ownerRole: 'marketing',
    amendInForce: {
      reason:
        'Seed amendment from D-499: anniversary ×2, early pay ×1.2 and the best single campaign (plans/P3-PLAN.md §2, owner delegated 2026-11-04)',
      amend: amendOrderMultipliersP3,
    },
  },
  {
    key: 'loyalty.lifecycle_bonuses',
    valueType: 'json',
    value: {
      firstOrderBaht: '300.00',
      winback: { enabled: true, bonusBaht: '100.00', inactiveDays: 90, expiryDays: 30, minDaysBetween: 180 },
    },
    valueSchema: {
      type: 'object',
      required: ['firstOrderBaht', 'winback'],
      additionalProperties: false,
      properties: {
        firstOrderBaht: BAHT,
        winback: {
          type: 'object',
          required: ['enabled', 'bonusBaht', 'inactiveDays', 'expiryDays', 'minDaysBetween'],
          additionalProperties: false,
          properties: {
            enabled: { type: 'boolean' },
            bonusBaht: BAHT,
            inactiveDays: INT(30, 730),
            expiryDays: INT(7, 365),
            minDaysBetween: INT(30, 730),
          },
        },
      },
    },
    description:
      'D-493 lifecycle bonuses (`earn_bonus`): the first completed order earns `firstOrderBaht` (THB 300 = 120 points) ' +
      "once per account, pending and credited with that order's points; win-back (worker `loyalty.winback`, daily " +
      '10:30): a customer whose last placed order is more than `inactiveDays` old, who can receive marketing on e-mail ' +
      'or LINE, gets `bonusBaht` (THB 100 = 40 points) expiring after `expiryDays`, at most once per `minDaysBetween` ' +
      'days, with `loyalty.winback_bonus`. Both under the D-476 cap (refused whole, audited)',
    decisions: ['D-493', 'D-476', 'D-487'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.reorder_reminder',
    valueType: 'json',
    value: {
      enabled: true,
      minOrders: 2,
      floorDays: 30,
      remindDaysBefore: 14,
      bonusMultiplier: '1.50',
      windowDays: 7,
    },
    valueSchema: {
      type: 'object',
      required: ['enabled', 'minOrders', 'floorDays', 'remindDaysBefore', 'bonusMultiplier', 'windowDays'],
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        minOrders: INT(2, 12),
        floorDays: INT(1, 365),
        remindDaysBefore: INT(1, 60),
        bonusMultiplier: MULTIPLIER,
        windowDays: INT(1, 30),
      },
    },
    description:
      'D-492 reorder reminder (worker `loyalty.reorder_reminders`, daily 09:40): for a D-288 SKU with at least ' +
      '`minOrders` orders, predicted stock-out = last order + max(`floorDays`, ⌊last quantity ÷ average daily ' +
      'usage⌋); `reorder.reminder` (marketing) is sent `remindDaysBefore` days before and opens a ×`bonusMultiplier` ' +
      'points campaign for a D-153 reorder of that SKU within `windowDays`. One reorder message per SKU cycle: the ' +
      'D-288 `reorder.suggestion_due` (09:50) skips cycles reminded here',
    decisions: ['D-492', 'D-288', 'D-153', 'D-495'],
    ownerRole: 'marketing',
  },
  {
    key: 'surveys.rules',
    valueType: 'json',
    value: {
      enabled: true,
      postDeliveryDelayDays: 3,
      minDaysBetweenSurveys: 30,
      expiryDays: 30,
      quarterlyActiveWithinDays: 365,
    },
    valueSchema: {
      type: 'object',
      required: [
        'enabled',
        'postDeliveryDelayDays',
        'minDaysBetweenSurveys',
        'expiryDays',
        'quarterlyActiveWithinDays',
      ],
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        postDeliveryDelayDays: INT(0, 30),
        minDaysBetweenSurveys: INT(0, 365),
        expiryDays: INT(1, 90),
        quarterlyActiveWithinDays: INT(30, 730),
      },
    },
    description:
      'D-491 in-app surveys (worker `surveys.open_due`, daily 08:00): a post-delivery survey opens ' +
      '`postDeliveryDelayDays` after delivery and a quarterly one for customers who ordered within ' +
      '`quarterlyActiveWithinDays`; at most one open survey per customer and one per `minDaysBetweenSurveys`; shown ' +
      'once, answerable by link until it expires after `expiryDays`; `surveyBaht` once per survey (D-490)',
    decisions: ['D-491', 'D-482', 'D-490'],
    ownerRole: 'marketing',
  },
  {
    key: 'loyalty.analytics',
    valueType: 'json',
    value: {
      breakageMinMonths: 12,
      repeatWindowDays: 180,
      conversionWindowDays: { reorderReminder: 7, winback: 30, quoteRecovery: 14 },
    },
    valueSchema: {
      type: 'object',
      required: ['breakageMinMonths', 'repeatWindowDays', 'conversionWindowDays'],
      additionalProperties: false,
      properties: {
        breakageMinMonths: INT(1, 36),
        repeatWindowDays: INT(30, 730),
        conversionWindowDays: {
          type: 'object',
          required: ['reorderReminder', 'winback', 'quoteRecovery'],
          additionalProperties: false,
          properties: {
            reorderReminder: INT(1, 60),
            winback: INT(1, 120),
            quoteRecovery: INT(1, 60),
          },
        },
      },
    },
    description:
      'D-495 / D-480 loyalty analytics (`admin.loyaltyAnalytics.get`): breakage is reliable once it has ' +
      '`breakageMinMonths` months of data; repeat-order rate over `repeatWindowDays`; conversion windows of the reorder ' +
      'reminder, win-back and quote recovery. The liability itself is valued at `loyalty.expected_redemption_rate_pct`',
    decisions: ['D-495', 'D-480'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'referral.rules',
    valueType: 'json',
    value: {
      refereeDiscountPct: '5',
      refereeDiscountMaxBaht: '500.00',
      referrerRewardBaht: '500.00',
      maxRewardedReferralsPerMonth: 10,
    },
    description: 'D-136 referral rewards and monthly cap',
    decisions: ['D-136'],
  },
  {
    key: 'agents.rules',
    valueType: 'json',
    value: {
      linkCookieDays: 90,
      newCustomersOnly: true,
      leadProtectionDays: 60,
      maxOpenLeads: 50,
      paymentTermsDays: 15,
    },
    description:
      'D-417 / D-420 sales agent programme: days the web keeps an agent link, attribution of new customers only, days a registered lead is protected, open leads per agent, payment terms of commission bills (proposed)',
    decisions: ['D-417', 'D-420'],
    confirmation: 'proposed',
    ownerRole: 'sales_manager',
  },
  {
    key: 'agent.margin_alert_pct',
    valueType: 'percent',
    value: '30.00',
    description:
      'D-464 C-Level is alerted when an order’s agent commission exceeds this % of its gross margin; the commission is never reduced (owner 2026-11-01)',
    decisions: ['D-464'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'agents.ended_record_access_years',
    valueType: 'integer',
    value: 5,
    valueSchema: { minimum: 5, maximum: 10 },
    description:
      'D-467 years after an agent ended during which they still read their commission statements and download ' +
      'their 50 ทวิ (withholding certificates) in the agent zone; everything else is refused. 5 = the tax record ' +
      'retention (Revenue Code s.87/3), 5–10',
    decisions: ['D-467'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'agent.deal_protection_days',
    valueType: 'integer',
    value: 90,
    valueSchema: { minimum: 30, maximum: 365 },
    description:
      'D-468 (PLAN A-11) days a deal registration protects the lead from other agents and staff assignment and keeps ' +
      'its rate lock open for new orders; never a rate cut',
    decisions: ['D-468'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'agent.deal_registration_threshold',
    valueType: 'money',
    value: '500000.00',
    description:
      'D-468 (PLAN A-11) a quote whose commission base (before VAT, excl. shipping) reaches this registers its deal ' +
      'automatically; smaller ones on the agent’s request; call-off agreements always',
    decisions: ['D-468'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'agents.pilot',
    valueType: 'json',
    value: { enabled: false, userIds: [] },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'userIds'],
      properties: {
        enabled: { type: 'boolean' },
        userIds: {
          type: 'array',
          maxItems: 200,
          uniqueItems: true,
          items: {
            type: 'string',
            pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
          },
        },
      },
    },
    description:
      'P7 pilot switch (D-466 pilot list): while the feature flag agents.programme is off, the customer accounts listed ' +
      'here (public ids) may apply to the agent programme; everyone else, and every anonymous visitor, sees the waiting ' +
      'list. Off and empty until Sales starts the pilot (PLAN §4: 10–20 invited agents for 60 days)',
    decisions: ['D-466'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'agents.card_scan_retention_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-468 days a business-card photo uploaded for the agent card scan is kept before it is deleted (PDPA: the card ' +
      'holder’s contact data; nothing is saved from it until the agent registers the lead)',
    decisions: ['D-468'],
    confirmation: 'proposed',
    ownerRole: 'sales_manager',
  },
  {
    key: 'agents.follow_up_quiet_hours',
    valueType: 'time_of_day_window',
    value: { from: '21:00', to: '08:00', timezone: 'Asia/Bangkok' },
    description:
      'D-468 the quiet hours of the agent follow-up reminders (push / LINE / e-mail): a reminder due inside them ' +
      'waits until they end (PLAN Phase 3, 21:00–08:00 Asia/Bangkok)',
    decisions: ['D-468'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'sales.first_response_hours',
    valueType: 'integer',
    value: 4,
    valueSchema: { minimum: 1, maximum: 72 },
    description:
      'D-469 working hours to the first response of an inbound sales enquiry, counted every day inside ' +
      'calendar.business_hours (P-05: the team replies within 4 working hours, daily 09:00–18:00); a breach alerts ' +
      'the sales managers',
    decisions: ['D-469'],
    confirmation: 'proposed',
    ownerRole: 'sales_manager',
  },
  {
    key: 'sales.assignment_mode',
    valueType: 'enum',
    value: 'manual',
    valueSchema: { enum: ['manual', 'round_robin'] },
    description:
      'D-469 how new inbound sales enquiries reach reps: manual (a manager assigns) or round_robin (the active rep ' +
      'with the fewest open enquiries below sales.max_open_per_rep, then the least recently assigned)',
    decisions: ['D-469'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'sales.max_open_per_rep',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 1, maximum: 1000 },
    description:
      'D-469 open inbound enquiries a rep may hold before round robin skips them; not seeded — no cap until the ' +
      'Sales Manager sets one',
    decisions: ['D-469'],
    confirmation: 'pending_business',
    ownerRole: 'sales_manager',
  },
  {
    key: 'sales.discount_approval_hours',
    valueType: 'integer',
    value: 4,
    valueSchema: { minimum: 1, maximum: 48 },
    description:
      'D-470 working hours (every day inside calendar.business_hours, P-05) a discount approval waits before it ' +
      'escalates one level and the next level is told',
    decisions: ['D-470'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'sales.discount_authority',
    valueType: 'json',
    value: { repMaxPct: '3.00', managerMaxPct: '8.00', repMaxAmount: null, managerMaxAmount: null },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['repMaxPct', 'managerMaxPct', 'repMaxAmount', 'managerMaxAmount'],
      properties: {
        repMaxPct: { type: 'string', pattern: '^\\d{1,2}(\\.\\d{1,2})?$' },
        managerMaxPct: { type: 'string', pattern: '^\\d{1,2}(\\.\\d{1,2})?$' },
        repMaxAmount: { type: ['string', 'null'], pattern: '^\\d{1,12}(\\.\\d{1,2})?$' },
        managerMaxAmount: { type: ['string', 'null'], pattern: '^\\d{1,12}(\\.\\d{1,2})?$' },
      },
    },
    description:
      'D-470 discount approval matrix (PLAN A-12): a rep decides up to repMaxPct (3 %), a sales manager up to ' +
      'managerMaxPct (8 %) while the gross margin stays at or above margin.floor_pct, above (or below the floor) ' +
      'C-Level; optional discount-amount caps per level (null = none, no decision gives one); negotiation-heavy ' +
      'customers go one level up',
    decisions: ['D-470'],
    ownerRole: 'c_level',
  },
  {
    key: 'sales.negotiation_heavy',
    valueType: 'json',
    value: { minRounds: 2, minQuotes: 2, lastQuotes: 5 },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['minRounds', 'minQuotes', 'lastQuotes'],
      properties: {
        minRounds: { type: 'integer', minimum: 2, maximum: 10 },
        minQuotes: { type: 'integer', minimum: 1, maximum: 20 },
        lastQuotes: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
    description:
      'D-470 a customer is "เจรจาราคาสูง" (negotiation-heavy) when at least minRounds discount rounds were asked on ' +
      'at least minQuotes of their last lastQuotes quotations (2 on 2 of 5); it raises the approval level by one',
    decisions: ['D-470'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'margin.floor_pct',
    valueType: 'json',
    value: { default: '10.00', byProductClass: {} },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['default', 'byProductClass'],
      properties: {
        default: { type: 'string', pattern: '^\\d{1,2}(\\.\\d{1,2})?$' },
        byProductClass: { type: 'object', additionalProperties: { type: 'string' } },
      },
    },
    description:
      'D-470 walk-away gross margin % of the discount desk by product class (product category code); default ' +
      'copied from the D-012 margin floor (10 %), no class has its own until C-Level sets one',
    decisions: ['D-470', 'D-012'],
    ownerRole: 'c_level',
  },
  {
    key: 'finance.cost_of_capital_annual_pct',
    valueType: 'percent',
    value: '7.00',
    description:
      'D-470 annual cost of capital behind the credit cost estimate of a deal (PLAN §7, owner agreed 2026-11-01): ' +
      'Σ cash out to the factory × this % × days until the customer pays ÷ 365 — a management figure, never posted',
    decisions: ['D-470'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'finance.bad_debt_provision_pct',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['byGrade'],
      properties: { byGrade: { type: 'object', additionalProperties: { type: 'string' } } },
    },
    description:
      'D-470 bad-debt provision % of net revenue by customer credit grade (credit = a company with approved credit ' +
      'terms; customers paying before production carry none); not seeded — no decision gives a rate, the waterfall ' +
      'shows "not set" until Finance sets it',
    decisions: ['D-470'],
    confirmation: 'pending_business',
    ownerRole: 'finance_manager',
  },
  // --- D-472 management P&L planner
  {
    key: 'pnl.line_catalogue',
    valueType: 'json',
    value: PNL_LINE_CATALOGUE_SEED,
    valueSchema: PNL_LINE_CATALOGUE_SCHEMA,
    description:
      'D-472 the management P&L lines: labels, tooltips (definition, formula, source, how to fill — from ' +
      'PNL-LINES.md) and the GL accounts behind each line, mapped by the accountant; a line without an account is ' +
      'entered by hand. Seeded mapping from the chart of accounts as seeded (proposed); salaries, rent & utilities, ' +
      'software & cloud, professional fees and finance cost have no account yet',
    decisions: ['D-472'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'pnl.forecast_rules',
    valueType: 'json',
    value: PNL_FORECAST_RULES_SEED,
    valueSchema: PNL_FORECAST_RULES_SCHEMA,
    description:
      'D-472 how the P&L planner fills forecast months: probability of an open lead per pipeline stage (new 10, ' +
      'contacted 20, quoted 40, negotiating 60 %), the weighted pipeline spread over 3 months, a 3-month trailing ' +
      'window for ratios and averages, repeat customers = revenue in 2 of the 3 months (proposed)',
    decisions: ['D-472'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.cit_rates',
    valueType: 'json',
    value: CIT_RATES_SEED,
    valueSchema: CIT_RATES_SCHEMA,
    description:
      'D-472 corporate income tax table of the P&L estimate: 20 %, or the SME bands (0 % to 300,000, 15 % to ' +
      '3,000,000, 20 % above) when paid-up capital ≤ 5,000,000 and revenue ≤ 30,000,000; the company paid-up capital ' +
      'is entered by the accountant (null = the standard rate) — always labelled ประมาณการ',
    decisions: ['D-472'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },
  {
    key: 'sales.scoring_rules',
    valueType: 'json',
    value: SCORING_RULES_SEED,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'base',
        'inboundSource',
        'leadSource',
        'companyEmailDomain',
        'freeEmailDomain',
        'freeEmailDomains',
        'taxIdPresent',
        'quantityBands',
        'valueBands',
        'recencyBands',
        'repeatSignals',
      ],
      properties: {
        base: { type: 'integer', minimum: -100, maximum: 100 },
        inboundSource: {
          type: 'object',
          additionalProperties: { type: 'integer', minimum: -100, maximum: 100 },
        },
        leadSource: {
          type: 'object',
          additionalProperties: { type: 'integer', minimum: -100, maximum: 100 },
        },
        companyEmailDomain: { type: 'integer', minimum: -100, maximum: 100 },
        freeEmailDomain: { type: 'integer', minimum: -100, maximum: 100 },
        freeEmailDomains: {
          type: 'array',
          maxItems: 200,
          items: { type: 'string', pattern: '^[a-z0-9.-]+$' },
        },
        taxIdPresent: { type: 'integer', minimum: -100, maximum: 100 },
        quantityBands: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['min', 'points'],
            properties: {
              min: { type: 'integer', minimum: 1 },
              points: { type: 'integer', minimum: -100, maximum: 100 },
            },
          },
        },
        valueBands: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['min', 'points'],
            properties: {
              min: { type: 'string', pattern: '^\\d{1,12}(\\.\\d{1,2})?$' },
              points: { type: 'integer', minimum: -100, maximum: 100 },
            },
          },
        },
        recencyBands: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['maxDays', 'points'],
            properties: {
              maxDays: { type: 'integer', minimum: 0, maximum: 365 },
              points: { type: 'integer', minimum: -100, maximum: 100 },
            },
          },
        },
        repeatSignals: {
          type: 'object',
          additionalProperties: false,
          required: ['min', 'points'],
          properties: {
            min: { type: 'integer', minimum: 2 },
            points: { type: 'integer', minimum: -100, maximum: 100 },
          },
        },
      },
    },
    description:
      'D-471 the lead score 0–100 of inbound items and leads (staff see the top 3 reasons, agents the score of their ' +
      'own leads only): base + points by source, company e-mail domain vs free webmail, tax id present, quantity and ' +
      'value bands, recency of the last signal, repeat signals, clamped to 0–100. Proposed weights; repeat visits to ' +
      'pricing pages are not scored (PDPA purpose limitation)',
    decisions: ['D-471'],
    confirmation: 'proposed',
    ownerRole: 'sales_manager',
  },
  // --- Automatic lead capture (D-471, agent portal Phase 5): each source behind its own flag, off until Sales opens it.
  {
    key: 'capture.studio_idle_enabled',
    valueType: 'boolean',
    value: false,
    description:
      'D-471 a signed-in customer with a saved studio design not ordered within capture.studio_idle_days becomes an ' +
      'inbound sales item "ออกแบบแล้วยังไม่สั่ง" — only with granted marketing consent and never for a contact ' +
      'attributed to an agent or a rep; designs idle before the switch-on date are never captured (off until Sales ' +
      'opens it)',
    decisions: ['D-471'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'capture.studio_idle_days',
    valueType: 'integer',
    value: 3,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-471 days a saved studio design waits without an order before it is captured (PROMPT Phase 5: 3 days)',
    decisions: ['D-471'],
    confirmation: 'proposed',
    ownerRole: 'sales_manager',
  },
  {
    key: 'capture.dieline_download_enabled',
    valueType: 'boolean',
    value: false,
    description:
      'D-471 a free dieline download by a signed-in non-customer (no order yet) creates or refreshes an inbound ' +
      'sales item — only with granted marketing consent and never for a contact attributed to an agent; the download ' +
      'itself stays free either way (off until Sales opens it)',
    decisions: ['D-471'],
    ownerRole: 'sales_manager',
  },
  {
    key: 'tax.pit_brackets',
    valueType: 'json',
    value: PIT_BRACKETS_SEED,
    description:
      'D-465 personal income tax bands (Revenue Code s.48(1)) for the progressive withholding on agent commission (s.50(1))',
    decisions: ['D-465'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.wht_40_2.expense_rate',
    valueType: 'decimal',
    value: '0.50',
    description: 'D-465 expense deduction rate on s.40(2) income (50 %) in the progressive withholding',
    decisions: ['D-465'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.wht_40_2.expense_cap',
    valueType: 'money',
    value: '100000.00',
    description:
      'D-465 cap of the s.40(2) expense deduction (combined with s.40(1)) in the progressive withholding',
    decisions: ['D-465'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.wht_40_2.personal_allowance',
    valueType: 'money',
    value: '60000.00',
    description: 'D-465 personal allowance used for an agent without an accepted ล.ย.01',
    decisions: ['D-465'],
    ownerRole: 'finance_manager',
  },

  // --- B2B (D-121, D-122)
  {
    key: 'b2b.kyc_certificate_max_age_months',
    valueType: 'integer',
    value: 6,
    description: 'D-120 a company certificate is accepted only when issued within this many months',
    decisions: ['D-120'],
  },
  {
    key: 'b2b.credit_terms',
    valueType: 'json',
    value: { allowedDays: [15, 30, 45, 60], defaultDays: 30 },
    description: 'D-121 credit terms a company may be given',
    decisions: ['D-121'],
  },
  {
    key: 'b2b.credit_tier_uplift',
    valueType: 'json',
    value: {
      enabled: false,
      factors: { gold: '1.50', platinum: '2.00' },
      capAmount: '1000000.00',
      spendBasis: 'company_12m',
    },
    valueSchema: {
      type: 'object',
      required: ['enabled', 'factors', 'capAmount', 'spendBasis'],
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        factors: {
          type: 'object',
          additionalProperties: false,
          properties: { silver: MULTIPLIER, gold: MULTIPLIER, platinum: MULTIPLIER },
        },
        capAmount: MONEY2,
        spendBasis: { enum: ['company_12m'] },
      },
    },
    description:
      "D-485 / D-501 credit-limit tier uplift (job `b2b.credit_tier_uplift` 03:10): a company's own 12-month " +
      'completed spend gives its tier; the approved permanent `request` limit (the base) × the tier factor is applied ' +
      'automatically up to `capAmount` (THB 1,000,000) with no approval (D-485 amends D-449 / D-451 for this case ' +
      'only); above it Finance is notified and may request the full amount through `credit_limit`. Disabled by ' +
      'default — the UAT seed enables it on UAT only',
    decisions: ['D-485', 'D-501', 'D-449', 'D-451'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'b2b.credit_custom_terms',
    valueType: 'json',
    value: { minDays: 7, maxDays: 120, temporaryMaxDays: 180 },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['minDays', 'maxDays', 'temporaryMaxDays'],
      properties: {
        minDays: { type: 'integer', minimum: 1, maximum: 365 },
        maxDays: { type: 'integer', minimum: 1, maximum: 365 },
        temporaryMaxDays: { type: 'integer', minimum: 1, maximum: 730 },
      },
    },
    description:
      'D-462 staff may give a term outside b2b.credit_terms within minDays–maxDays, and a temporary limit lasting at most temporaryMaxDays',
    decisions: ['D-462'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'b2b.credit_eligibility_paid_orders',
    valueType: 'integer',
    value: 3,
    description: 'D-121 paid orders after which a prepaid company becomes eligible for credit',
    decisions: ['D-121'],
  },
  {
    key: 'b2b.overdue_rules',
    valueType: 'json',
    value: { reminderDaysBeforeDue: 7, blockCreditOrdersAfterDaysOverdue: 7 },
    description: 'D-122 overdue reminders and credit-order blocking',
    decisions: ['D-122'],
  },

  // --- Finance (B5, accounting-design.md; ⚖ items are pending the CPA)
  {
    key: 'tax.rounding_mode',
    valueType: 'enum',
    value: 'line',
    valueSchema: { enum: ['line', 'document'] },
    description:
      'D-033 / accounting-design §1.5 VAT and WHT rounding per line or per document (⚖); a document-level difference is an explicit rounding amount',
    decisions: ['D-033'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },
  {
    key: 'receivables.forfeited_deposit_policy',
    valueType: 'json',
    value: { forfeitPct: '0' },
    valueSchema: {
      type: 'object',
      required: ['forfeitPct'],
      properties: { forfeitPct: { type: 'string', pattern: '^\\d{1,3}(\\.\\d{1,4})?$' } },
    },
    description:
      'D-033 / accounting-design §10 forfeited deposit policy (⚖): % of the paid deposit kept when an order is cancelled before production; 0 until the business decides (P23)',
    decisions: ['D-033', 'D-020'],
    confirmation: 'pending_business',
    ownerRole: 'finance_manager',
  },
  // --- e-Tax Invoice by Email (D-430); sending itself is the `e_tax.sending` flag
  {
    key: 'e_tax.email_from',
    valueType: 'string',
    value: null,
    unset: true,
    description:
      'D-430 the e-mail address registered with the Revenue Department for e-Tax Invoice by Email (ก.อ.01); must be verified as a sender in SES. Unset: nothing is sent',
    decisions: ['D-430'],
    confirmation: 'pending_business',
    ownerRole: 'finance_manager',
  },
  {
    key: 'e_tax.email_cc',
    valueType: 'string',
    value: 'csemail@etax.teda.th',
    description:
      'D-430 the ETDA time-stamping address every e-Tax e-mail is copied to (production csemail@etax.teda.th; the ETDA test environment gives its own)',
    decisions: ['D-430'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'e_tax.subject_date_format',
    valueType: 'enum',
    value: 'DDMMBBBB',
    valueSchema: { enum: ['DDMMBBBB', 'DDMMYYYY', 'YYYYMMDD'] },
    description:
      'D-430 the date in the e-Tax e-mail subject `[date][INV][number]`: DDMMBBBB = day, month, Buddhist year without separators (31052569), as in common practice; confirm in the ETDA test environment',
    decisions: ['D-430'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'e_tax.email_retry',
    valueType: 'json',
    value: { backoffMinutes: [5, 15, 60, 180, 720] },
    description:
      'D-430 waits between attempts of an e-Tax e-mail the provider refused (technical); after the last one the document shows `failed` for Finance',
    decisions: ['D-430'],
    confirmation: 'proposed',
  },
  {
    key: 'receivables.allowance_rates',
    valueType: 'json',
    value: null,
    unset: true,
    description:
      'D-033 / accounting-design §10 allowance method (⚖): % of open receivables per days-overdue band for P30; not seeded — until set, Finance enters the allowance amount',
    decisions: ['D-033'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },
  {
    key: 'documents.retention_years',
    valueType: 'integer',
    value: 10,
    valueSchema: { minimum: 5, maximum: 50 },
    description:
      'D-033 / accounting-design §2 record retention of documents and ledgers (≥ 10 years, above the 5-year statutory minimum)',
    decisions: ['D-033'],
    ownerRole: 'finance_manager',
  },
  {
    key: 'banking.auto_match',
    valueType: 'json',
    value: { dateWindowDays: 3, amountTolerance: '0.00' },
    valueSchema: {
      type: 'object',
      required: ['dateWindowDays', 'amountTolerance'],
      properties: {
        dateWindowDays: { type: 'integer', minimum: 0, maximum: 31 },
        amountTolerance: { type: 'string' },
      },
    },
    description:
      'D-093 / accounting-design §6 bank auto-matching: exact amount (± tolerance) + reference + date window (proposed)',
    decisions: ['D-093', 'D-061'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.calendar',
    valueType: 'json',
    value: {
      pp30: { dayOfNextMonth: 15 },
      pnd3: { dayOfNextMonth: 7 },
      pnd53: { dayOfNextMonth: 7 },
      reminderDaysBefore: 3,
    },
    description:
      'D-033 / accounting-design §6 tax calendar: filing due day of the following month per form (paper-filing days; e-filing extensions are a Finance choice) and the reminder lead time (proposed)',
    decisions: ['D-033'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'audit.business_hours',
    valueType: 'json',
    value: { start: '08:00', end: '18:00', weekdays: [1, 2, 3, 4, 5] },
    description:
      'D-033 / accounting-design §8 exception report: manual journals posted outside these hours (Asia/Bangkok, ISO weekdays) are listed for the auditor (proposed)',
    decisions: ['D-033'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'fixed_assets.depreciation_start',
    valueType: 'enum',
    value: 'acquisition_month',
    valueSchema: { enum: ['acquisition_month', 'next_month'] },
    description:
      'D-150 first month of straight-line depreciation: the month the asset is acquired (full month) or the month after (⚖ pro-rata by days is not used)',
    decisions: ['D-150'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },
  {
    key: 'tax.gl_accounts',
    valueType: 'json',
    value: {
      output_vat: ['2210'],
      input_vat: ['1241'],
      wht_pnd3: ['2232'],
      wht_pnd53: ['2231'],
      wht_pnd1: ['2233'],
      wht_receivable: ['1230'],
    },
    description:
      'D-033 / accounting-design §7 step 7: GL control accounts each tax report and working paper reconciles to (difference must be 0); follows the chart of accounts (proposed)',
    decisions: ['D-033'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },
  {
    key: 'close.unmatched_items_threshold',
    valueType: 'integer',
    value: 0,
    valueSchema: { minimum: 0 },
    description:
      'D-033 / accounting-design §7 step 1: unmatched bank / gateway items allowed at close before each must be explained (proposed: none)',
    decisions: ['D-033'],
    confirmation: 'proposed',
    ownerRole: 'finance_manager',
  },

  // --- Orders & tax (B3.1)
  {
    key: 'orders.unpaid_expiry_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 1, maximum: 90 },
    description:
      'D-060 calendar days after placement until an unpaid order group is cancelled; legacy reads the value from a secret not in the repository, so its 7-day fallback is seeded (B3.1, 2026-09-27)',
    decisions: ['D-060'],
    confirmation: 'proposed',
  },
  {
    key: 'tax.nature_by_product_type',
    valueType: 'json',
    value: { default: 'hire_of_work', overrides: { standard_product: 'sale_of_goods' } },
    valueSchema: {
      type: 'object',
      required: ['default', 'overrides'],
      properties: {
        default: { enum: ['sale_of_goods', 'hire_of_work'] },
        overrides: { type: 'object', additionalProperties: { enum: ['sale_of_goods', 'hire_of_work'] } },
      },
    },
    description:
      'D-033 / accounting-design §2 nature of the sale per product type code (⚖): hire of work for made-to-order packaging, sale of goods for standard products; snapshotted on every order',
    decisions: ['D-033'],
    confirmation: 'pending_cpa',
    ownerRole: 'finance_manager',
  },

  // --- Payments (B3.2)
  {
    key: 'calendar.business_hours',
    valueType: 'time_of_day_window',
    value: { from: '09:00', to: '18:00', timezone: 'Asia/Bangkok' },
    description:
      'D-175 business hours of working days (national calendar) for business-hour SLAs such as the D-061 slip review',
    decisions: ['D-175', 'D-061'],
    confirmation: 'proposed',
  },
  {
    key: 'payments.qr_validity_minutes',
    valueType: 'integer',
    value: 15,
    valueSchema: { minimum: 5, maximum: 10080 },
    description:
      'D-312 (accepted 2026-10-08; was D-060 / D-176: legacy SCB_DAYS_UNTIL_EXPIRATION, sample 1 day) lifetime of one SCB QR payment attempt (minutes) — 15; a new QR can be generated after it lapses; never shortens the order expiry',
    decisions: ['D-312', 'D-060', 'D-176'],
  },
  {
    key: 'payments.method_fees',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: { type: 'object', additionalProperties: { type: 'object' } },
    description:
      'D-176 fee getpack expects per payment method ({method: {pct, fixedAmount}}), recorded on each payment for P04; not seeded — fee 0 until Finance sets it',
    decisions: ['D-176'],
    confirmation: 'pending_business',
    ownerRole: 'finance_manager',
  },
  {
    key: 'payments.slip_receiver_accounts',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: { type: 'array' },
    description:
      'D-061 collection accounts a slip must pay into ([{accountType, accountNumber}] in the Slip2Go form); not seeded — until set, no slip passes automatically (all go to Finance)',
    decisions: ['D-061'],
    confirmation: 'pending_business',
    ownerRole: 'finance_manager',
  },

  // --- Notifications (D-144)
  {
    key: 'notifications.marketing_window',
    valueType: 'time_of_day_window',
    value: { from: '09:00', to: '20:00', timezone: 'Asia/Bangkok' },
    description: 'D-144 marketing messages are sent only inside this window (transactional anytime)',
    decisions: ['D-144'],
  },

  // --- Authentication (ADR-0004). No D-### sets these values; the platform-threshold rule D-063
  // makes them superadmin settings. Chosen by the user on 2026-09-23 (conservative option),
  // seeded as `proposed` until the security review confirms them.
  {
    key: 'auth.access_token_ttl_seconds',
    valueType: 'integer',
    value: 600,
    valueSchema: { minimum: 600, maximum: 900 },
    description: 'D-063 / ADR-0004 access-token lifetime in seconds (contract §4: 10–15 minutes)',
    decisions: ['D-063'],
    confirmation: 'proposed',
  },
  {
    key: 'auth.handoff_code_ttl_seconds',
    valueType: 'integer',
    value: 60,
    valueSchema: { minimum: 30, maximum: 120 },
    description:
      'D-467 how long a one-time code that moves a signed-in customer from the storefront to the agent zone ' +
      '(agent.getpack.co) stays valid, in seconds; single use, bound to the device. A technical / security limit, ' +
      'not a business value: 60 (PLAN A-08), 30–120',
    decisions: ['D-467'],
    confirmation: 'proposed',
  },
  {
    key: 'auth.refresh_token_lifetimes',
    valueType: 'json',
    value: {
      staff: { absoluteHours: 12, idleHours: 2 },
      partner: { absoluteHours: 168, idleHours: 24 },
      customer: { absoluteHours: 720, idleHours: 168 },
    },
    description: 'D-063 / ADR-0004 refresh-token absolute and idle lifetimes per audience (hours)',
    decisions: ['D-063'],
    confirmation: 'proposed',
  },
  {
    key: 'auth.otp_policy',
    valueType: 'json',
    value: {
      codeLength: 6,
      expirySeconds: 300,
      maxAttempts: 5,
      resendCooldownSeconds: 60,
      maxPerPhonePerHour: 5,
      maxPerIpPerHour: 20,
    },
    description: 'D-063 / ADR-0004 customer phone OTP: expiry, attempts and rate limits',
    decisions: ['D-063'],
    confirmation: 'proposed',
  },
  {
    key: 'auth.password_lockout',
    valueType: 'json',
    value: { maxFailedAttempts: 5, lockMinutes: 15 },
    description: 'D-063 / ADR-0004 staff and partner password lockout after failed logins',
    decisions: ['D-063'],
    confirmation: 'proposed',
  },
  {
    key: 'auth.device_pin_policy',
    valueType: 'json',
    value: { length: 6, maxAttempts: 5, lockMinutes: 15 },
    description: 'D-063 / ADR-0004 optional partner device PIN: length and attempt limit',
    decisions: ['D-063'],
    confirmation: 'proposed',
  },

  // --- Multi-factory activation & analytics (D-101, D-044, D-160)
  {
    key: 'partners.auto_selection_min_factories',
    valueType: 'integer',
    value: 2,
    description:
      'D-101 active factories per product type before auto-selection and auto-reassignment switch on',
    decisions: ['D-101', 'D-012'],
  },
  {
    key: 'partners.peer_benchmark_min_factories',
    valueType: 'integer',
    value: 3,
    description: 'D-101 / D-044 active factories per product type before peer benchmarks are computed',
    decisions: ['D-101', 'D-044'],
  },
  {
    key: 'partners.impact_simulation_window_days',
    valueType: 'integer',
    value: 90,
    description: 'D-040 note: the impact simulation re-prices the factory quotes of the last 90 days',
    decisions: ['D-040'],
  },
  {
    key: 'partners.suggestion_deviation_band_pct',
    valueType: 'percent',
    value: null,
    unset: true,
    valueSchema: { minimum: 0, maximum: 100 },
    description:
      'D-040 / D-172 band above which a proposed buy price is flagged against its suggestion; not seeded (D-172) — no above_band flag until a superadmin sets it',
    decisions: ['D-172', 'D-040'],
    confirmation: 'pending_business',
  },
  // --- RFQ (B2.5, D-100). No decision gives the SLA: definition only (B2.5 plan, 2026-09-26).
  {
    key: 'rfq.sla_business_hours',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 1, maximum: 720 },
    description:
      'D-100 first-response SLA of a request for quote, in business hours; scoped per product type (RFQ category) with a platform fallback; not seeded — no SLA due date until set',
    decisions: ['D-100'],
    confirmation: 'pending_business',
  },

  // --- Shipping (B2.4, D-013). No decision gives these values: definitions only (B2.4 plan, 2026-09-26).
  {
    key: 'shipping.carton_spec',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      required: ['gridCm', 'maxStackHeightCm', 'maxWeightKg'],
      properties: {
        gridCm: { type: 'number', exclusiveMinimum: 0 },
        maxStackHeightCm: { type: 'number', exclusiveMinimum: 0 },
        maxWeightKg: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    description:
      'D-013 shipping carton used by the packing helper (legacy parcel logic: square footprint grid, stack height, weight limit); not seeded — no carton count until set',
    decisions: ['D-013'],
    confirmation: 'pending_business',
  },
  {
    key: 'shipping.pallet_spec',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      required: ['lengthCm', 'widthCm', 'maxHeightCm', 'maxWeightKg'],
      properties: {
        lengthCm: { type: 'number', exclusiveMinimum: 0 },
        widthCm: { type: 'number', exclusiveMinimum: 0 },
        maxHeightCm: { type: 'number', exclusiveMinimum: 0 },
        maxWeightKg: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    description:
      'D-013 pallet used to count cartons per pallet (no legacy rule exists); not seeded — no pallet count until set',
    decisions: ['D-013'],
    confirmation: 'pending_business',
  },
  {
    key: 'shipping.target_margin_pct',
    valueType: 'percent',
    value: null,
    unset: true,
    valueSchema: { minimum: 0, maximum: 100 },
    description:
      'D-040 group 5 target shipping margin: suggested factory payout = customer rate × (1 − margin); not seeded — no group-5 suggestion until set',
    decisions: ['D-040', 'D-013'],
    confirmation: 'pending_business',
  },
  {
    key: 'shipping.transit_days',
    valueType: 'json',
    value: { default: { min: 3, max: 5 }, zones: {} },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['default', 'zones'],
      properties: {
        default: TRANSIT_WINDOW_SCHEMA,
        zones: { type: 'object', additionalProperties: TRANSIT_WINDOW_SCHEMA },
      },
    },
    description:
      'C4-API-3 / D-013 carrier transit working days per shipping zone (keyed by zone code; unlisted zones use `default`): ' +
      'arrival from = ready date + min, to = ready date + max, national business calendar. D-460 (C12, Logistics values ' +
      'recommended by the assistant, delegated by the owner 2026-10-29): Bangkok & vicinity 1–2, Central & East 2–3, ' +
      'North / Northeast / South 3–5 (= `default`), remote areas and islands 4–7 once a zone exists for them. Zones are ' +
      'the rate card’s own codes (entered by Admin), so the seed holds the default only',
    decisions: ['D-013', 'D-460'],
    syncConfirmation: true,
    ownerRole: 'admin',
  },
  {
    key: 'logistics.handover_link_ttl_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-463 how long a driver handover link (`<web>/l/<token>`, the only place outside staff that shows the ' +
      'recipient’s name, phone and address) stays valid at most, in calendar days from issue; it also ends when the ' +
      'trip is delivered, cancelled or returned. Applies to links issued from the version’s effective date; links ' +
      'already issued keep their expiry. 7 = the D-463 default (business lead 2026-10-30), 1–30',
    decisions: ['D-463'],
    ownerRole: 'admin',
  },
  // --- Launch monitoring (B6.3, D-113). Operational thresholds, not business values: proposed, superadmin.
  {
    key: 'ops.alert_thresholds',
    valueType: 'json',
    value: {
      outbox_dead_letters: 1,
      outbox_backlog_minutes: 15,
      queue_depth: 1000,
      webhook_failures_24h: 5,
      payout_item_failures_7d: 1,
      ledger_posting_failures: 1,
      acceptance_overdue: 1,
      production_at_risk: 5,
      rfq_first_response_overdue: 1,
      approvals_overdue: 5,
      slip_verification_wait_hours: 4,
      // D-263: one overdue claim is worth an alert.
      claim_response_overdue: 1,
      claim_decision_overdue: 1,
      // D-300: one CS conversation past its D-221 first-response time.
      conversation_first_response_overdue: 1,
      // D-303: one journey whose conversion fell last week.
      journey_conversion_drops: 1,
    },
    valueSchema: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 } },
    description:
      'D-113 launch monitoring: value at which each operational signal raises an alert to superadmins and admins (slip wait mirrors the D-061 4-hour SLA in wall-clock hours; the rest proposed)',
    decisions: ['D-113', 'D-061', 'D-074'],
    confirmation: 'proposed',
    ownerRole: 'superadmin',
  },
  {
    key: 'analytics.prospectus_min_group_size',
    valueType: 'integer',
    value: 3,
    description: 'D-160 minimum factories per breakdown in anonymised exports and the partner prospectus',
    decisions: ['D-160', 'D-044'],
  },
  {
    key: 'analytics.target_price_min_group_size',
    valueType: 'integer',
    value: 5,
    valueSchema: { minimum: 1, maximum: 100 },
    description:
      'D-190 / D-252 minimum distinct customers per cell for any figure built from customers’ target prices (prospectus and staff views)',
    decisions: ['D-190', 'D-252'],
    ownerRole: 'superadmin',
  },
  {
    key: 'analytics.price_gap_bands_pct',
    valueType: 'json',
    value: [10, 25, 50],
    valueSchema: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      items: { type: 'number', exclusiveMinimum: 0, maximum: 1000 },
    },
    description:
      'D-252 upper bounds (% of the target) of the price-gap bands of unmet demand, ascending: [10, 25, 50] → 0-10, 10-25, 25-50, 50+',
    decisions: ['D-252'],
    confirmation: 'proposed',
    ownerRole: 'superadmin',
  },
  {
    key: 'samples.credit_pct',
    valueType: 'percent',
    value: '100',
    valueSchema: { minimum: 0, maximum: 100 },
    description:
      'D-197 / D-257 share of an approved standalone sample’s product price (freight excluded) credited on its bulk order',
    decisions: ['D-197', 'D-257'],
    ownerRole: 'superadmin',
  },
  {
    key: 'samples.credit_window_days',
    valueType: 'integer',
    value: 30,
    valueSchema: { minimum: 0, maximum: 365 },
    description: 'D-197 / D-257 days after a sample’s approval within which its bulk order gets the credit',
    decisions: ['D-197', 'D-257'],
    ownerRole: 'superadmin',
  },
  {
    key: 'quotes.lever_quantity_multipliers',
    valueType: 'json',
    value: [2, 5],
    valueSchema: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'number', exclusiveMinimum: 1, maximum: 100 },
    },
    description:
      'D-248 quantity levers when the catalogue product has no preset quantity above the quoted: the largest quoted quantity × each multiplier',
    decisions: ['D-248'],
    confirmation: 'proposed',
    ownerRole: 'superadmin',
  },

  // --- Artwork (U-B0.1): the proof approval checklist. No decision gives the items: definition only.
  {
    key: 'artwork.approval_checklist',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        required: ['key', 'labelTh', 'labelEn'],
        properties: {
          key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
          labelTh: { type: 'string', minLength: 1, maxLength: 200 },
          labelEn: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
    description:
      'D-073 items the customer confirms when approving a proof (spelling, colours, size…), kept as approval evidence; not seeded — no checklist until set',
    decisions: ['D-073'],
    confirmation: 'pending_business',
  },

  // --- PDPA requests (U-B0.1, D-222): Superadmin (D-063).
  {
    key: 'privacy.response_days',
    valueType: 'integer',
    value: 30,
    valueSchema: { minimum: 1, maximum: 90 },
    description:
      'D-222 calendar days to answer a PDPA data-subject request (export or deletion); ⚖ legal counsel may adjust',
    decisions: ['D-222'],
    ownerRole: 'superadmin',
  },
  {
    key: 'privacy.export_link_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-222 days a PDPA data export stays downloadable after the Data Protection Officer completes it',
    decisions: ['D-222'],
    ownerRole: 'superadmin',
  },

  // --- Share links (D-185; design share links U-B0.1, D-226): Superadmin (D-063).
  {
    key: 'configurations.share_link_days',
    valueType: 'integer',
    value: 15,
    valueSchema: { minimum: 1, maximum: 365 },
    description:
      'D-185 days a share link stays valid (as the D-051 quotation validity); design share links use it (D-226)',
    decisions: ['D-185', 'D-226'],
    ownerRole: 'superadmin',
  },
  {
    key: 'configurations.draft_retention_days',
    valueType: 'integer',
    value: 90,
    valueSchema: { minimum: 1, maximum: 730 },
    description: 'D-185 days a draft configuration is kept after its last change, then deleted',
    decisions: ['D-185'],
    ownerRole: 'superadmin',
  },

  // --- Specification tolerances (U2.1, D-186): platform defaults until a factory override is approved (D-173).
  {
    key: 'fulfilment.dimensional_tolerance_mm',
    valueType: 'json',
    value: { folding: '1', tag_sleeve: '1', corrugate: '3' },
    valueSchema: {
      type: 'object',
      additionalProperties: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,2})?$' },
    },
    description:
      'D-186 published dimensional tolerance ± mm per calculator (folding cartons incl. tags & sleeves ± 1, corrugated ± 3); a calculator not listed publishes none',
    decisions: ['D-186'],
    ownerRole: 'superadmin',
  },
  {
    key: 'fulfilment.colour_tolerance_delta_e',
    valueType: 'json',
    value: { standard: '3', flexo: '5' },
    valueSchema: {
      type: 'object',
      required: ['standard', 'flexo'],
      properties: {
        standard: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,2})?$' },
        flexo: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,2})?$' },
      },
    },
    description:
      'D-186 published colour tolerance, ΔE2000 against the approved proof, for printed products (≤ 3; ≤ 5 for flexo)',
    decisions: ['D-186'],
    ownerRole: 'superadmin',
  },

  // --- Style library (U3, D-212, D-243)
  {
    key: 'styles.published_wave',
    valueType: 'integer',
    value: 1,
    valueSchema: { minimum: 1, maximum: 9 },
    description:
      'D-212 / D-243 launch wave of the style library — no longer a publish gate since D-407 (every drawn style is shown); kept for reporting',
    decisions: ['D-212', 'D-243', 'D-407'],
    ownerRole: 'superadmin',
  },

  // --- Partner dieline intake (U3.B6, D-272): the standard terms v1 (D-404), Legal may publish a new version.
  {
    key: 'styles.intake_terms',
    valueType: 'json',
    value: INTAKE_TERMS_V1,
    confirmation: 'pending_business',
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['textTh', 'textEn'],
      properties: {
        textTh: { type: 'string', minLength: 1, maxLength: 20000 },
        textEn: { type: 'string', minLength: 1, maxLength: 20000 },
      },
    },
    description:
      'D-272 terms a factory accepts when it offers a dieline to the style library (permission to use, adapt and publish the structure); standard version 1 from D-404 — Legal / the Partner Manager may publish a new version',
    decisions: ['D-272', 'D-404'],
    ownerRole: 'partner_manager',
  },

  // --- Studio print checks (U4.B3, D-278 / D-279): owned by Prepress.
  {
    key: 'studio.print_rules',
    valueType: 'json',
    value: STUDIO_PRINT_RULES,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['rules'],
      properties: {
        rules: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'severity', 'evaluatedOn', 'printMethods', 'materialClasses', 'thresholds'],
            properties: {
              id: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,63}$' },
              severity: { enum: ['block', 'warn', 'info'] },
              evaluatedOn: { type: 'array', items: { enum: ['document', 'web', 'pdf'] }, minItems: 1 },
              printMethods: {
                type: ['array', 'null'],
                items: { enum: ['digital', 'offset', 'flexo', 'none'] },
              },
              materialClasses: { type: ['array', 'null'], items: { type: 'string', maxLength: 40 } },
              thresholds: {
                type: ['object', 'null'],
                additionalProperties: { type: ['number', 'string'] },
              },
            },
          },
        },
      },
    },
    description:
      'D-278 studio print-check rule catalogue served to the web and evaluated on the document and the print PDF: ' +
      'rule id, severity, where it runs, print methods / material classes, thresholds (null = off until set); ' +
      'seeded with the spec 300 / 150 ppi and the ADR-0009 bleed, safe zone and hairline values only',
    decisions: ['D-278', 'D-070'],
    confirmation: 'proposed',
    ownerRole: 'prepress',
  },
  {
    key: 'studio.soft_proof_profiles',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['profiles'],
      properties: {
        profiles: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['materialClass', 'transform'],
            properties: {
              materialClass: { type: 'string', maxLength: 40 },
              label: { type: 'string', maxLength: 200 },
              transform: { type: 'object', additionalProperties: { type: ['number', 'string'] } },
            },
          },
        },
      },
    },
    description:
      'D-215 / D-279 simplified soft-proof transforms per material class (preview, never a contract proof); not seeded — no soft proof until Prepress or the factory supplies them',
    decisions: ['D-215', 'D-279'],
    ownerRole: 'prepress',
  },

  // --- Studio funnel targets (U4.B6, D-286): the studio spec §1 launch targets, owned by Marketing.
  {
    key: 'studio.funnel_targets',
    valueType: 'json',
    value: { medianMinutesToCart: 10, artworkToCartPct: '25', preflightPassPct: '90', priceParityPct: '100' },
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['medianMinutesToCart', 'artworkToCartPct', 'preflightPassPct', 'priceParityPct'],
      properties: {
        medianMinutesToCart: { type: 'number', minimum: 0, maximum: 1440 },
        artworkToCartPct: { type: 'string', pattern: '^\\d{1,3}(\\.\\d{1,2})?$' },
        preflightPassPct: { type: 'string', pattern: '^\\d{1,3}(\\.\\d{1,2})?$' },
        priceParityPct: { type: 'string', pattern: '^\\d{1,3}(\\.\\d{1,2})?$' },
      },
    },
    description:
      'D-286 studio launch targets of the spec §1: median minutes from studio start to first add-to-cart, % of sessions adding artwork that add to cart, % of studio print files passing preflight, % of studio orders whose checkout equals the studio price',
    decisions: ['D-286'],
    ownerRole: 'marketing',
  },

  // --- Payout calendar (U2.9, D-293): definition only — the run days are Finance's to set.
  {
    key: 'payouts.run_calendar',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['weekdays'],
      properties: {
        weekdays: {
          type: 'array',
          minItems: 1,
          maxItems: 7,
          uniqueItems: true,
          items: { type: 'integer', minimum: 0, maximum: 6 },
        },
      },
    },
    description:
      'D-293 the days of week (0 = Sunday) payout runs pay on, for the partner’s expected pay-on dates (working days of the national calendar); not seeded — set by Finance',
    decisions: ['D-293', 'D-022'],
    ownerRole: 'finance_manager',
  },
  // --- B2B API (U2.7, D-207 / D-291).
  {
    key: 'api.max_keys_per_company',
    valueType: 'integer',
    value: 5,
    valueSchema: { minimum: 1, maximum: 50 },
    description: 'D-207 / D-291 active API clients a company may hold (issued by its Company Admin)',
    decisions: ['D-207', 'D-291'],
    ownerRole: 'superadmin',
  },
  // --- Call-off agreements (U2.7, D-206 / D-290).
  {
    key: 'calloff.max_months',
    valueType: 'integer',
    value: 6,
    valueSchema: { minimum: 1, maximum: 60 },
    description:
      'D-206 / D-290 longest a call-off agreement may hold a quotation’s unit price (months, from the factory’s acceptance)',
    decisions: ['D-206', 'D-290'],
    ownerRole: 'superadmin',
  },
  // --- Reorder suggestions (U2.7, D-204 / D-288): per SKU, recomputed nightly.
  {
    key: 'reorder.min_orders',
    valueType: 'integer',
    value: 3,
    valueSchema: { minimum: 2, maximum: 50 },
    description:
      'D-204 / D-288 earlier orders of a SKU (specification × approved artwork) needed before it is suggested',
    decisions: ['D-204', 'D-288'],
    ownerRole: 'superadmin',
  },
  {
    key: 'reorder.average_orders',
    valueType: 'integer',
    value: 3,
    valueSchema: { minimum: 1, maximum: 50 },
    description:
      'D-288 order intervals (the most recent) whose simple moving average gives the next need; their orders’ quantities give the suggested quantity',
    decisions: ['D-288'],
    ownerRole: 'superadmin',
  },
  {
    key: 'reorder.safety_stock_days',
    valueType: 'integer',
    value: 7,
    valueSchema: { minimum: 0, maximum: 365 },
    description:
      'D-204 / D-288 days of safety stock: the suggestion comes this many days before need − lead time',
    decisions: ['D-204', 'D-288'],
    ownerRole: 'superadmin',
  },
  // --- Tooling register (U2.7, D-205 / D-289): plates and die blocks kept at the factory that made them.
  {
    key: 'tooling.reuse_months',
    valueType: 'integer',
    value: 12,
    valueSchema: { minimum: 1, maximum: 60 },
    description:
      'D-205 / D-289 months after its last use that a registered plate set or die block is reused (the reorder waives it)',
    decisions: ['D-205', 'D-289'],
    ownerRole: 'superadmin',
  },
  // --- Free dieline download (U3.B5, D-203 / D-271): per signed-in customer; staff are not limited.
  {
    key: 'dielines.downloads_per_day',
    valueType: 'integer',
    value: 20,
    valueSchema: { minimum: 1, maximum: 1000 },
    description:
      'D-203 / D-271 dieline downloads a signed-in customer may take per Bangkok calendar day (staff are not limited)',
    decisions: ['D-203', 'D-271'],
    ownerRole: 'superadmin',
  },
  {
    key: 'dielines.downloads_per_minute',
    valueType: 'integer',
    value: 5,
    valueSchema: { minimum: 1, maximum: 100 },
    description: 'D-203 / D-271 dieline downloads a signed-in customer may take in any 60 seconds',
    decisions: ['D-203', 'D-271'],
    ownerRole: 'superadmin',
  },
  {
    key: 'dielines.anonymous_free_downloads',
    valueType: 'integer',
    value: 1,
    valueSchema: { minimum: 0, maximum: 5 },
    description:
      'D-471 free dieline downloads a browser may take without signing in (counted by the SHA-256 of its device id); ' +
      'from the next one a free sign-in is asked — never a payment. 0 = sign in for every download (before D-471)',
    decisions: ['D-471', 'D-271'],
    ownerRole: 'marketing',
  },

  // --- Structure Advisor (U2.2, D-237): definition only — not seeded in production; the advisor answers
  // `advisory.not_configured` until a Superadmin sets it (the proposal is in docs/advisory-validation.md).
  {
    key: 'advisory.rule_set',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: ADVISORY_RULE_SET_SCHEMA,
    description:
      'D-237 Structure Advisor rule set: McKee constant, ± uncertainty band %, eligible corrugate formulas, thin-margin threshold % and one factor (0 < f ≤ 1) per band of humidity, storage time, pallet pattern, pallet overhang, transport mode and fragility; not seeded — no advice until a Superadmin sets it after the D-189 sign-off',
    decisions: ['D-188', 'D-237', 'D-239'],
    ownerRole: 'superadmin',
  },

  // --- Support (U-B0.1, D-221): owned by the CS Lead.
  {
    key: 'storefront.support_channels',
    valueType: 'json',
    // D-447 (owner 2026-10-28, GLOBAL-RULES §6): only the decided opening hours; the accounts stay unset (D-005).
    value: { hours: 'ทุกวัน 09:00–18:00' },
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lineOaId: { type: ['string', 'null'], maxLength: 100 },
        phone: { type: ['string', 'null'], maxLength: 40 },
        email: { type: ['string', 'null'], maxLength: 254 },
        hours: { type: ['string', 'null'], maxLength: 200 },
        office: { type: ['string', 'null'], maxLength: 300 },
      },
    },
    description:
      'D-221 getpack support contacts on the storefront (LINE OA id, phone, e-mail, opening hours, the office line customers may visit by appointment — D-458); getpack’s own accounts (D-005) are not seeded — null until the CS Lead sets them; the opening hours are the decided daily 09:00–18:00 (D-447)',
    decisions: ['D-221', 'D-005', 'D-447', 'D-458'],
    ownerRole: 'cs_lead',
  },
  {
    key: 'support.first_response_business_days',
    valueType: 'integer',
    value: 1,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-221 first-response target of a contact-form or guided-help conversation, in business days (business hours D-175, calendar D-161)',
    decisions: ['D-221', 'D-175'],
    ownerRole: 'cs_lead',
  },
  {
    key: 'support.topic_queues',
    valueType: 'json',
    // D-458 routing (C10): sales leads and quotations to Sales, files to Prepress, payments to Finance, factory
    // applications to the Partner team; everything else stays with CS. Confirmed by the owner 2026-10-29 (C11, D-459);
    // the CS Lead may still change it from a date.
    value: {
      default: 'cs',
      topics: {
        quote: 'sales',
        business: 'sales',
        partnership: 'partner',
        artwork: 'prepress',
        payment: 'finance',
      },
    },
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['default', 'topics'],
      properties: {
        default: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
        topics: {
          type: 'object',
          maxProperties: 50,
          propertyNames: { pattern: '^[a-z][a-z0-9_]{0,39}$' },
          additionalProperties: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
        },
      },
    },
    description:
      'D-458 the team queue each contact-form topic is routed to (the CS inbox filters by queue); `default` for topics not listed. Routing confirmed by the owner (D-459, 2026-10-29) — the CS Lead may change it from a date',
    decisions: ['D-458', 'D-459', 'D-221'],
    syncConfirmation: true,
    ownerRole: 'cs_lead',
  },
  {
    key: 'support.reply_business_days_by_topic',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      maxProperties: 50,
      propertyNames: { pattern: '^[a-z][a-z0-9_]{0,39}$' },
      additionalProperties: { type: 'integer', minimum: 1, maximum: 30 },
    },
    description:
      'D-458 first-response target per contact-form topic, in business days; a topic not listed (or the setting unset) uses `support.first_response_business_days`. No decision gives per-topic targets — unset until the CS Lead sets them',
    decisions: ['D-458', 'D-221'],
    confirmation: 'pending_business',
    ownerRole: 'cs_lead',
  },
  {
    key: 'support.callback_slots',
    valueType: 'json',
    // D-459 (owner 2026-10-29, C11): three call-back windows, Asia/Bangkok, within the support hours 09:00–18:00.
    value: [
      { key: 'morning', from: '09:00', to: '12:00' },
      { key: 'midday', from: '12:00', to: '15:00' },
      { key: 'afternoon', from: '15:00', to: '18:00' },
    ],
    fillIfUnset: true,
    valueSchema: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'from', 'to'],
        properties: {
          key: { type: 'string', pattern: '^[a-z0-9_]{1,20}$' },
          from: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
          to: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
        },
      },
    },
    description:
      'D-458 the call-back windows CS offers on the contact form (Asia/Bangkok, on the next 5 business days); D-459 (owner 2026-10-29): 09:00–12:00, 12:00–15:00, 15:00–18:00 — the CS Lead may change them from a date; unset: no call-back offered',
    decisions: ['D-458', 'D-459', 'D-221'],
    ownerRole: 'cs_lead',
  },
  {
    key: 'storefront.roadmap',
    valueType: 'json',
    // D-458: the statuses the owner's business pack gives (C10): the 6 company-account features live; 5 "เร็ว ๆ นี้", plus
    // the company catalogue and budgets the page demonstrates (pack Phase 4, not built yet);
    // getpack Factory: jobs from getpack and the 6 roles live, the other modules "กำลังพัฒนา" until Admin releases them.
    value: {
      business: [
        { key: 'team', status: 'live' },
        { key: 'reorder', status: 'live' },
        { key: 'approval', status: 'live' },
        { key: 'credit', status: 'live' },
        { key: 'invoices', status: 'live' },
        { key: 'branches', status: 'live' },
        { key: 'brand_lock', status: 'soon' },
        { key: 'stock_alert', status: 'soon' },
        { key: 'production_evidence', status: 'soon' },
        { key: 'etax_export', status: 'soon' },
        { key: 'api', status: 'soon' },
        { key: 'company_catalogue', status: 'soon' },
        { key: 'budgets', status: 'soon' },
      ],
      erpModules: [
        { key: 'getpack_jobs', status: 'live' },
        { key: 'roles', status: 'live' },
        { key: 'stock', status: 'in_development' },
        { key: 'purchasing', status: 'in_development' },
        { key: 'planning', status: 'in_development' },
        { key: 'shop_floor', status: 'in_development' },
        { key: 'sales', status: 'in_development' },
        { key: 'accounting', status: 'in_development' },
        { key: 'documents', status: 'in_development' },
        { key: 'maintenance', status: 'in_development' },
        { key: 'suppliers', status: 'in_development' },
      ],
    },
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['business', 'erpModules'],
      properties: {
        business: {
          type: 'array',
          maxItems: 30,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['key', 'status'],
            properties: {
              key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
              status: { enum: ['live', 'soon'] },
            },
          },
        },
        erpModules: {
          type: 'array',
          maxItems: 30,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['key', 'status'],
            properties: {
              key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
              status: { enum: ['live', 'in_development'] },
            },
          },
        },
      },
    },
    description:
      'D-458 what /business ("เร็ว ๆ นี้") and /partner-with-us ("กำลังพัฒนา") say is live, in display order: the company-account features and the getpack Factory modules. Admin flips a key to live when the feature is released; the storefront shows only the keys it has copy for',
    decisions: ['D-458'],
    ownerRole: 'admin',
  },
  {
    key: 'artwork.first_proof_business_days',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 1, maximum: 30 },
    description:
      'D-309 business days Prepress commits to from an accepted file to the first proof, stated on the storefront; no decision gives it — null on the storefront until Prepress sets it',
    decisions: ['D-309', 'D-070'],
    confirmation: 'pending_business',
    ownerRole: 'prepress',
  },
  {
    key: 'storefront.support_hours',
    valueType: 'json',
    value: { days: 'daily', open: '09:00', close: '18:00' },
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['days', 'open', 'close'],
      properties: {
        days: { enum: ['daily', 'business_days', 'mon_fri', 'mon_sat'] },
        open: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
        close: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
      },
    },
    description:
      'D-309 hours CS answers on the storefront (Asia/Bangkok): which days and the opening and closing time; decided daily 09:00–18:00 (D-447, GLOBAL-RULES §6), the CS Lead changes it from a date',
    decisions: ['D-309', 'D-221', 'D-447'],
    ownerRole: 'cs_lead',
  },
  {
    key: 'storefront.cart_quantity_step',
    valueType: 'integer',
    value: 50,
    valueSchema: { minimum: 1, maximum: 10000 },
    description:
      'D-452 pieces the cart quantity stepper (− / +) moves by (owner C5 prompt: step 50); typed quantities are any ' +
      'whole number within the product limits — the API prices the new quantity, the step only drives the buttons',
    decisions: ['D-452'],
    ownerRole: 'admin',
  },
  {
    key: 'storefront.featured_services',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'array',
      maxItems: 3,
      uniqueItems: true,
      items: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', maxLength: 120 },
    },
    description:
      'D-447 the add-on services the storefront features (/products "บริการเสริม"), in order: up to 3 catalogue product slugs chosen by staff; unset = the catalogue\'s own service list (first 3)',
    decisions: ['D-447'],
    ownerRole: 'marketing',
  },
  {
    key: 'studio.featured_styles',
    valueType: 'json',
    // D-459 (owner 2026-10-29, C11): rank by usage once 200 Studio designs were started within 90 days; the admins'
    // list stays empty for the Admin to choose (until then, and until either, the section stays hidden).
    value: { styles: [], usage: { minDesigns: 200, windowDays: 90 } },
    fillIfUnset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['styles', 'usage'],
      properties: {
        styles: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['code', 'enabled'],
            properties: {
              code: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9-]{2,39}$' },
              enabled: { type: 'boolean' },
            },
          },
        },
        usage: {
          type: 'object',
          additionalProperties: false,
          required: ['minDesigns', 'windowDays'],
          properties: {
            minDesigns: { type: ['integer', 'null'], minimum: 1, maximum: 1000000 },
            windowDays: { type: 'integer', minimum: 7, maximum: 365 },
          },
        },
      },
    },
    description:
      'D-455 (C7, DECISIONS-STAGE-A §2) the Studio "แบบที่คนเริ่มบ่อย": the style codes admins pick, in order, each on/off (the first 6 published ones that are on are shown); once Studio designs started within usage.windowDays reach usage.minDesigns the section ranks by them instead (null = never); unset = the section is hidden (no popularity is claimed without data). D-459: usage threshold 200 designs within 90 days; the list is the Admin’s',
    decisions: ['D-455', 'D-459', 'D-286'],
    ownerRole: 'admin',
  },
  {
    key: 'storefront.style_library',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: STYLE_LIBRARY_CONTENT_SCHEMA,
    description:
      'D-448 (C1c) the /styles page content staff keep: "ค้นหาบ่อย" terms, material swatches and the trust section (certificates with number, issuer and expiry, food-grade documents, production photos, customer logos with their permission, the tax-invoice note); edited in the back office by Admin or Marketing (styles.curate, D-246); unset = every part hidden',
    decisions: ['D-448', 'D-246', 'D-010', 'D-125'],
    ownerRole: 'marketing',
  },
  {
    key: 'approvals.solo_owner_mode',
    valueType: 'json',
    value: null,
    unset: true,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'expiresAt'],
      properties: {
        enabled: { type: 'boolean' },
        expiresAt: { type: ['string', 'null'], maxLength: 40 },
      },
    },
    description:
      'D-449 A solo-owner mode (owner decision 2026-10-28): while enabled and before expiresAt a Superadmin may approve their own maker-checker request with a typed reason ("อนุมัติด้วยตนเอง", flagged, audited, daily digest); never for a step another active user could approve; off at expiry; only Superadmin changes it; unset = off',
    decisions: ['D-449', 'D-063'],
    ownerRole: 'superadmin',
  },
  {
    key: 'approvals.solo_owner_mode_max_days',
    valueType: 'integer',
    value: 90,
    valueSchema: { minimum: 1, maximum: 366 },
    description:
      'D-449 A how long solo-owner mode lasts when turned on (the default expiry and the longest one), in days; renewable by turning it on again; owner decision 2026-10-28: 90 days',
    decisions: ['D-449'],
    ownerRole: 'superadmin',
    fillIfUnset: true,
  },
  {
    key: 'support.reply_minutes',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 1, maximum: 1440 },
    description:
      'D-309 typical CS reply time in minutes within support hours, stated on the storefront; no decision gives it — null until the CS Lead sets it',
    decisions: ['D-309', 'D-221'],
    confirmation: 'pending_business',
    ownerRole: 'cs_lead',
  },
  {
    key: 'catalog.hero_presets',
    valueType: 'json',
    value: HERO_PRESETS,
    valueSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['shapes', 'sizesMm', 'materials', 'prints', 'quantities', 'default'],
      properties: {
        shapes: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'labelTh'],
            properties: {
              id: { enum: ['mailer', 'lid', 'tuck'] },
              labelTh: { type: 'string', minLength: 1, maxLength: 40 },
              styleCode: { type: 'string', pattern: '^PK-[A-Z0-9]{2,8}-[0-9]{2,3}$' },
              productSlug: { type: 'string', maxLength: 120 },
              standardSizeCodes: {
                type: 'array',
                minItems: 1,
                maxItems: 6,
                items: { type: 'string', minLength: 1, maxLength: 40 },
              },
            },
          },
        },
        sizesMm: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['w', 'd', 'h'],
            properties: {
              w: { type: 'number', exclusiveMinimum: 0, maximum: 2000 },
              d: { type: 'number', exclusiveMinimum: 0, maximum: 2000 },
              h: { type: 'number', exclusiveMinimum: 0, maximum: 2000 },
            },
          },
        },
        materials: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'labelTh'],
            properties: {
              id: { enum: ['kraft350', 'art350', 'corrE'] },
              labelTh: { type: 'string', minLength: 1, maxLength: 40 },
              optionCodes: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 80 } },
            },
          },
        },
        prints: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'labelTh'],
            properties: {
              id: { enum: ['none', 'one', 'full'] },
              labelTh: { type: 'string', minLength: 1, maxLength: 40 },
              optionCodes: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 80 } },
            },
          },
        },
        quantities: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'integer', minimum: 1 } },
        default: {
          type: 'object',
          additionalProperties: false,
          required: ['shape', 'size', 'material', 'print', 'qty'],
          properties: {
            shape: { enum: ['mailer', 'lid', 'tuck'] },
            size: { type: 'integer', minimum: 0 },
            material: { enum: ['kraft350', 'art350', 'corrE'] },
            print: { enum: ['none', 'one', 'full'] },
            qty: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    description:
      'D-310 the homepage Studio hero (product owner, 2026-10-08): shapes (by style code or catalogue product), inside sizes W×D×H mm, boards and prints with their labels, quantities and the default selection. Which product a shape opens (`productSlug` / `styleCode`) and which material / ink options a board or print means (`optionCodes`) are mapped by Admin per catalogue; an entry the catalogue cannot price is dropped on read. Priced by store.quotes.calculate. D-459: a shape may name its product’s standard sizes (`standardSizeCodes`) instead of typed sizes — the mailer offers the postal sizes A–D',
    decisions: ['D-310', 'D-043', 'D-459'],
    ownerRole: 'admin',
    amendInForce: {
      reason:
        "Seed amendment from D-459: the mailer's sizes are its product's postal sizes A–D (owner 2026-10-29, C11)",
      amend: heroPresetsAmendment,
    },
  },
  {
    key: 'notifications.deep_link_ttl_hours',
    valueType: 'integer',
    value: 72,
    valueSchema: { minimum: 1, maximum: 720 },
    description:
      'D-299 hours a notification deep link (one page of the recipient’s zone, never a sign-in) stays valid',
    decisions: ['D-299'],
    ownerRole: 'superadmin',
  },
  {
    key: 'conversations.resolution_business_days',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 1, maximum: 60 },
    description:
      'D-300 resolution target of a CS conversation, in business days from its first customer message (business hours D-175) — no decision yet: unset until the CS Lead sets it, no resolution due date until then',
    decisions: ['D-300', 'D-221'],
    ownerRole: 'cs_lead',
  },
  {
    key: 'analytics.journey_drop_alert_pct',
    valueType: 'integer',
    value: 15,
    valueSchema: { minimum: 1, maximum: 100 },
    description:
      'D-303 a scorecard journey whose first-to-last conversion fell by more than this % against the week before raises ops signal journey_conversion_drops (docs/ux/competitive-scorecard.md §4)',
    decisions: ['D-303', 'D-217'],
    ownerRole: 'superadmin',
  },
  {
    key: 'analytics.journey_alert_min_sessions',
    valueType: 'integer',
    value: 30,
    valueSchema: { minimum: 1, maximum: 100000 },
    description:
      'D-303 consented sessions at the first step a journey needs in both weeks before a week-over-week drop alerts (small samples swing)',
    decisions: ['D-303'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.provider',
    valueType: 'string',
    value: null,
    unset: true,
    valueSchema: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,40}$' },
    description:
      'D-306 / ADR-0012 the assistant model provider — unset until ADR-0012 is accepted; the assistant is off outside local until then',
    decisions: ['D-306', 'D-218'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.model',
    valueType: 'string',
    value: null,
    unset: true,
    valueSchema: { type: 'string', minLength: 1, maxLength: 80 },
    description: 'D-306 / ADR-0012 the model id of the assistant provider — unset until ADR-0012 is accepted',
    decisions: ['D-306', 'D-218'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.messages_per_minute',
    valueType: 'integer',
    value: 6,
    valueSchema: { minimum: 1, maximum: 60 },
    description: 'D-305 assistant messages one customer may send per minute (429 beyond)',
    decisions: ['D-305'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.messages_per_day',
    valueType: 'integer',
    value: 60,
    valueSchema: { minimum: 1, maximum: 1000 },
    description: 'D-305 assistant messages one customer may send per Bangkok day (429 beyond)',
    decisions: ['D-305'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.turns_per_session',
    valueType: 'integer',
    value: 30,
    valueSchema: { minimum: 1, maximum: 200 },
    description: 'D-305 turns one assistant session may hold; then it ends and a new one starts',
    decisions: ['D-305'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.session_cost_ceiling_usd',
    valueType: 'decimal',
    value: null,
    unset: true,
    valueSchema: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,6})?$' },
    description:
      'D-305 most one assistant session may cost in model usage (USD, vendor list prices of assistant.model_prices) — no decision yet: unset, the assistant answers not configured until it is set',
    decisions: ['D-305'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.model_prices',
    valueType: 'json',
    value: {
      'fake-rules-1': { inputPerMTokUsd: '0', outputPerMTokUsd: '0' },
      'claude-opus-5': { inputPerMTokUsd: '5', outputPerMTokUsd: '25' },
      'claude-sonnet-5': { inputPerMTokUsd: '2', outputPerMTokUsd: '10' },
      'claude-haiku-4-5': { inputPerMTokUsd: '1', outputPerMTokUsd: '5' },
    },
    valueSchema: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['inputPerMTokUsd', 'outputPerMTokUsd'],
        properties: {
          inputPerMTokUsd: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,6})?$' },
          outputPerMTokUsd: { type: 'string', pattern: '^\\d{1,4}(\\.\\d{1,6})?$' },
        },
      },
    },
    description:
      'D-305 vendor list prices (USD per million input / output tokens) by model id, used to count an assistant session against its cost ceiling — published list prices of the ADR-0012 options',
    decisions: ['D-305', 'D-218'],
    confirmation: 'proposed',
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.log_retention_days',
    valueType: 'integer',
    value: 30,
    valueSchema: { minimum: 1, maximum: 365 },
    description: 'D-305 days assistant sessions and turns are kept after their last turn, then purged (PDPA)',
    decisions: ['D-305', 'D-222'],
    ownerRole: 'superadmin',
  },
  {
    key: 'assistant.eval_min_pass_rate_pct',
    valueType: 'integer',
    value: null,
    unset: true,
    valueSchema: { minimum: 50, maximum: 100 },
    description:
      'D-306 share of the evaluation cases (%) the latest run of the provider must pass (with every red-team case) before the assistant flag can be switched on outside local — no decision yet: unset, never cleared',
    decisions: ['D-306', 'D-218'],
    ownerRole: 'superadmin',
  },
];

/** Entity-scoped legal data (D-092) — values come from SEED_ENTITY_* env vars, never from code. */
export const ENTITY_SETTING_KEYS = {
  legalNameTh: {
    key: 'entity.legal_name_th',
    description: 'D-092 registered legal name (Thai) of the issuing entity',
  },
  legalNameEn: {
    key: 'entity.legal_name_en',
    description: 'D-092 registered legal name (English) of the issuing entity',
  },
  taxId: { key: 'entity.tax_id', description: 'D-092 tax id (13 digits) of the issuing entity' },
  branchCode: {
    key: 'entity.branch_code',
    description: 'D-092 branch code of the issuing entity (00000 = head office)',
  },
  addressTh: {
    key: 'entity.address_th',
    description: 'D-092 registered address (Thai) printed on documents of the issuing entity',
  },
  phone: {
    key: 'entity.phone',
    description: 'D-092 contact phone printed on documents of the issuing entity',
  },
  displayName: {
    key: 'entity.display_name',
    description:
      'D-442 company display name customers and carriers see as the sender (carrier waybills, customer-facing files); seeded from SEED_ENTITY_DISPLAY_NAME',
  },
} as const;

/**
 * D-442: the issuing entity's return address — the sender address on every carrier booking (never a factory's
 * name or address). Entity-scoped and effective-dated like the other entity settings; no value is seeded for a
 * real entity (no decision gives one): a superadmin enters it, and carrier bookings are refused until then.
 * `lat` / `lng` are needed only by on-demand trucks (Deliveree).
 */
export const ENTITY_RETURN_ADDRESS_SETTING = {
  key: 'entity.return_address',
  description:
    'D-442 return address of the issuing entity: the sender address on carrier bookings (never a factory address); not seeded for a real entity — carrier bookings are refused until it is set',
  valueSchema: {
    type: 'object',
    required: ['line1', 'district', 'province', 'postcode'],
    additionalProperties: false,
    properties: {
      line1: { type: 'string', minLength: 1, maxLength: 200 },
      line2: { type: ['string', 'null'], maxLength: 200 },
      subdistrict: { type: ['string', 'null'], maxLength: 100 },
      district: { type: 'string', minLength: 1, maxLength: 100 },
      province: { type: 'string', minLength: 1, maxLength: 100 },
      postcode: { type: 'string', pattern: '^[0-9]{5}$' },
      lat: { type: ['number', 'null'], minimum: -90, maximum: 90 },
      lng: { type: ['number', 'null'], minimum: -180, maximum: 180 },
    },
  },
} as const;
