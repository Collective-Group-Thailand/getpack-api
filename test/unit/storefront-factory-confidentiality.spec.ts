import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PUBLIC_CONFIG_EXAMPLE } from '@modules/catalog/store/public-config';
import {
  EarnTaskDto,
  EarnTasksDto,
  PACKAGING_PROFILE_EXAMPLE,
  PackagingProfileDto,
  PutPackagingProfileDto,
  TASK_STATUSES,
  TASKS_EXAMPLE,
} from '@modules/loyalty/activity-rewards.dto';
import {
  ADMIN_RULE_CAMPAIGN_EXAMPLE,
  CAMPAIGN_EXAMPLE,
  LoyaltyCampaignDto,
  LoyaltyCampaignListDto,
} from '@modules/loyalty/campaigns.dto';
import {
  DATA_REFRESH_EXAMPLE,
  DataRefreshAddressDto,
  DataRefreshDto,
  DataRefreshTaxProfileDto,
  SHOWCASE_CONSENT_EXAMPLE,
  ShowcaseConsentDto,
} from '@modules/loyalty/engagement.dto';
import {
  BonusLotDto,
  ENTRY_EXAMPLE,
  EntryMultipliersDto,
  LoyaltySummaryDto,
  PointsEntryDto,
  REVIEW_EXAMPLE,
  ReviewDto,
  ReviewPhotoDto,
  SUMMARY_EXAMPLE,
} from '@modules/loyalty/loyalty.dto';
import { ActiveMultiplierDto, EntryRewardDto, LoyaltyPerkDto } from '@modules/loyalty/loyalty.dto';
import { LoyaltySurfacesDto, SURFACES_EXAMPLE } from '@modules/loyalty/loyalty-controls.dto';
import { STORE_SURFACE_KEYS, storeView } from '@modules/loyalty/loyalty-surfaces.service';
import { conditionLines } from '@modules/loyalty/rewards';
import {
  REDEMPTION_EXAMPLE,
  REWARD_ITEM_EXAMPLE,
  RewardCouponDto,
  RewardItemDto,
  RewardItemRefDto,
  RewardListDto,
  RewardPreviewDto,
  RewardRedemptionDto,
} from '@modules/loyalty/rewards.dto';
import { FOR_YOU_REASONS } from '@modules/promotions/audience';
import { benefitSummary } from '@modules/promotions/benefit-summary';
import { capacityDealDisplay } from '@modules/promotions/capacity-outlook';
import { dealBenefit, dealConditions, NOT_YET_REASONS, notYetText } from '@modules/promotions/deals';
import {
  APPLICABLE_CODES_EXAMPLE,
  ApplicableCodeDto,
  ApplicableCodesDto,
  BUNDLE_DEAL_EXAMPLE,
  DEAL_DETAIL_EXAMPLE,
  DEAL_LIST_EXAMPLE,
  DealBenefitDto,
  DealBundleDto,
  DealBundleItemDto,
  DealConditionDto,
  DealCountsDto,
  DealDetailDto,
  DealDto,
  DealFaqDto,
  DealListDto,
  DealSavedDto,
  NotYetCodeDto,
} from '@modules/promotions/deals.dto';
import { DealRewardDto, REWARD_DEAL_EXAMPLE } from '@modules/promotions/deals.dto';
import {
  LADDER_EXAMPLE,
  LadderPromoHintDto,
  LadderRowDto,
  QuoteLadderDto,
} from '@modules/quotes/quote-ladder.service';
import {
  ReorderBonusDto,
  STORE_SUGGESTION_EXAMPLE,
  StoreReorderSuggestionDto,
} from '@modules/reorders/reorder-suggestions.dto';
import {
  SURVEY_EXAMPLE,
  SurveyEnvelopeDto,
  SurveyInstanceDto,
  SurveyOptionViewDto,
  SurveyQuestionViewDto,
  SurveySubmittedDto,
} from '@modules/surveys/surveys.dto';

/**
 * Factory confidentiality on the storefront (D-435, GLOBAL-RULES §1, D-050): no `/v1/store/*` response — public,
 * customer or sales agent — carries a field about the factories that make getpack orders: their ids, names, codes,
 * locations, counts, coverage, capacity or machines. Checked on the committed contract at any depth, in schemas and
 * in their examples, so a new field fails CI before it reaches a browser. Runtime shapes are covered by the e2e
 * suites (`call-offs`, `agents`, `logistics`, `timeline`, `style-network`, `phase4-contract`, `claims`).
 */
const FORBIDDEN = /factory|factories|partner|machine|plant|minFactories|coverage/i;

/**
 * Field names that match the pattern but say nothing about any existing factory — each with its reason. Keep this
 * list short; adding to it needs a decision.
 */
const ALLOWED = new Set<string>([
  // The agent programme's own terms (D-419): the bounty an agent earns for bringing a new factory. A rule of the
  // programme, not an identity, count or location of any partner.
  'AgentPlanTermsDto.factoryBountyAmount',
  'AgentPlanTermsDto.factoryQualifyJobs',
  'AgentPlanTermsDto.factoryQualifyDays',
]);

/**
 * D-440: values (enum members and example strings) that name a factory or production capacity. The Thai word is the
 * one customers must never read (GLOBAL-RULES §1).
 */
const FORBIDDEN_VALUE = /factory|capacity|โรงงาน/i;

/**
 * Enums whose factory value is the sales-agent programme's own term (D-417, D-419): an agent registers a factory as a
 * lead and earns its bounty — a rule of the programme, never an existing partner's identity, count or location.
 */
const ALLOWED_ENUMS = new Set(['AgentLeadKind', 'AgentCommissionKind']);

/** Operations removed by D-435; they must not come back. */
const REMOVED_PATHS = ['/v1/store/network/stats'];

type Node = Record<string, unknown>;
interface Operation extends Node {
  operationId?: string;
  responses?: Record<string, Node>;
}
const contract = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'contract', 'openapi.json'), 'utf8'),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Node> };
};

/** Every property name reachable from a schema (`Owner.field`), following `$ref`s once each. */
function fieldsOf(node: unknown, seen = new Set<string>(), out: string[] = [], owner = ''): string[] {
  if (Array.isArray(node)) {
    for (const child of node) fieldsOf(child, seen, out, owner);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const record = node as Node;
  if (typeof record.$ref === 'string') {
    const name = record.$ref.split('/').pop()!;
    if (!seen.has(name)) {
      seen.add(name);
      fieldsOf(contract.components.schemas[name], seen, out, name);
    }
    return out;
  }
  for (const key of Object.keys((record.properties as Node | undefined) ?? {})) out.push(`${owner}.${key}`);
  for (const [key, child] of Object.entries(record))
    if (key !== 'example' && key !== 'examples') fieldsOf(child, seen, out, owner);
  return out;
}

/** Every object key inside the examples reachable from a response (inline and on the referenced schemas). */
function exampleKeysOf(
  node: unknown,
  seen = new Set<string>(),
  out: string[] = [],
  inExample = false,
): string[] {
  if (Array.isArray(node)) {
    for (const child of node) exampleKeysOf(child, seen, out, inExample);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const record = node as Node;
  if (!inExample && typeof record.$ref === 'string') {
    const name = record.$ref.split('/').pop()!;
    if (!seen.has(name)) {
      seen.add(name);
      exampleKeysOf(contract.components.schemas[name], seen, out);
    }
    return out;
  }
  for (const [key, child] of Object.entries(record)) {
    if (inExample) out.push(key);
    exampleKeysOf(child, seen, out, inExample || key === 'example' || key === 'examples');
  }
  return out;
}

/** Every named enum component reachable from a schema, with its values. */
function enumsOf(
  node: unknown,
  seen = new Set<string>(),
  out = new Map<string, unknown[]>(),
): Map<string, unknown[]> {
  if (Array.isArray(node)) {
    for (const child of node) enumsOf(child, seen, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const record = node as Node;
  if (typeof record.$ref === 'string') {
    const name = record.$ref.split('/').pop()!;
    if (seen.has(name)) return out;
    seen.add(name);
    const schema = contract.components.schemas[name];
    if (schema && Array.isArray(schema.enum)) out.set(name, schema.enum as unknown[]);
    enumsOf(schema, seen, out);
    return out;
  }
  for (const [key, child] of Object.entries(record))
    if (key !== 'example' && key !== 'examples') enumsOf(child, seen, out);
  return out;
}

/** Every string inside the examples of a response (inline ones; component examples are shared with staff). */
function exampleStringsOf(node: unknown, out: string[] = [], inExample = false): string[] {
  if (typeof node === 'string') {
    if (inExample) out.push(node);
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) exampleStringsOf(child, out, inExample);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  for (const [key, child] of Object.entries(node as Node)) {
    if (!inExample && key === 'schema') continue;
    exampleStringsOf(child, out, inExample || key === 'example' || key === 'examples');
  }
  return out;
}

const storeOperations = Object.entries(contract.paths)
  .filter(([path]) => path.startsWith('/v1/store/'))
  .flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([, operation]) => operation && typeof operation === 'object' && 'responses' in operation)
      .map(([method, operation]) => ({ path, method, operation })),
  );

describe('storefront responses never carry factory data (D-435, GLOBAL-RULES §1)', () => {
  it('covers the store surface', () => {
    expect(storeOperations.length).toBeGreaterThan(200);
  });

  it('has no factory, partner, machine, plant or coverage field in any store response schema', () => {
    const leaks: string[] = [];
    for (const { operation } of storeOperations) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        for (const field of fieldsOf(response)) {
          if (FORBIDDEN.test(field.split('.').pop()!) && !ALLOWED.has(field))
            leaks.push(`${operation.operationId} ${status}: ${field}`);
        }
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });

  it('has no such key in any successful store response example', () => {
    const allowedKeys = new Set([...ALLOWED].map((f) => f.split('.').pop()!));
    const leaks: string[] = [];
    for (const { operation } of storeOperations) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        // Error examples are keyed by their problem `code` (checked by the error-code test below), not payload keys.
        if (!status.startsWith('2')) continue;
        for (const key of exampleKeysOf(response)) {
          if (FORBIDDEN.test(key) && !allowedKeys.has(key))
            leaks.push(`${operation.operationId} ${status}: ${key}`);
        }
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });

  it('carries no factory- or capacity-named enum value in any store response (D-440)', () => {
    const leaks: string[] = [];
    for (const { operation } of storeOperations) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        for (const [name, values] of enumsOf(response))
          for (const value of values)
            if (FORBIDDEN_VALUE.test(String(value)) && !ALLOWED_ENUMS.has(name))
              leaks.push(`${operation.operationId}: ${name}.${String(value)}`);
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });

  it('shows customers no factory word in any store success example (D-440)', () => {
    const leaks: string[] = [];
    for (const { operation } of storeOperations) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        for (const text of exampleStringsOf(response))
          // The agent programme's lead kind `factory` is its own term (ALLOWED_ENUMS).
          if (FORBIDDEN_VALUE.test(text) && text !== 'factory' && text !== 'factory_bounty')
            leaks.push(`${operation.operationId} ${status}: ${text}`);
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });

  it('answers no store problem whose code names a factory or capacity (D-440)', () => {
    const codes = new Set<string>();
    for (const { operation } of storeOperations)
      for (const response of Object.values(operation.responses ?? {}))
        for (const text of exampleStringsOf(response))
          if (/^[a-z_]+\.[a-z_]+$/.test(text) && FORBIDDEN_VALUE.test(text))
            codes.add(`${operation.operationId}: ${text}`);
    expect([...codes]).toEqual([]);
  });

  it('no longer publishes network statistics', () => {
    for (const path of REMOVED_PATHS) expect(contract.paths[path]).toBeUndefined();
    expect(Object.keys(contract.paths).filter((p) => p.startsWith('/v1/store/network'))).toEqual([]);
  });

  it('flags a factory field if one is added (self-test of the walker)', () => {
    const probe = { properties: { factoryName: { type: 'string' } } };
    expect(fieldsOf(probe, new Set(), [], 'Probe').some((f) => FORBIDDEN.test(f.split('.').pop()!))).toBe(
      true,
    );
    expect(exampleKeysOf({ example: { partnersCount: 3 } })).toContain('partnersCount');
    expect(exampleStringsOf({ example: { statusLabelAdminTh: 'รอโรงงานรับงาน' } })).toContain(
      'รอโรงงานรับงาน',
    );
  });
});

/** `@nestjs/swagger`'s metadata key for a DTO's documented property names (`DECORATORS.API_MODEL_PROPERTIES_ARRAY`). */
const SWAGGER_PROPERTIES = 'swagger/apiModelPropertiesArray';

/** P1 loyalty (API-CHANGES-P1.md): the earn checklist and the packaging profile are store responses too. */
describe('P1 loyalty store responses carry no factory data (D-435, GLOBAL-RULES §1)', () => {
  const P1_OPERATIONS = [
    'store.loyalty.tasks',
    'store.loyalty.getPackagingProfile',
    'store.loyalty.updatePackagingProfile',
  ];

  it('are in the committed contract and pass the walkers above (run `pnpm contract:build` after an endpoint change)', () => {
    const ids = new Set(storeOperations.map(({ operation }) => operation.operationId));
    expect(P1_OPERATIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('declare no factory field and show no factory word in their DTOs and examples', () => {
    const fields = [EarnTasksDto, EarnTaskDto, PackagingProfileDto, PutPackagingProfileDto].flatMap((dto) =>
      ((Reflect.getMetadata(SWAGGER_PROPERTIES, dto.prototype) as string[] | undefined) ?? []).map(
        (name) => `${dto.name}.${name.replace(/^:/, '')}`,
      ),
    );
    expect(fields.length).toBeGreaterThan(15);
    expect(fields.filter((f) => FORBIDDEN.test(f.split('.').pop()!))).toEqual([]);
    const texts = exampleStringsOf({ example: [TASKS_EXAMPLE, PACKAGING_PROFILE_EXAMPLE] });
    expect(texts.length).toBeGreaterThan(5);
    expect(texts.filter((t) => FORBIDDEN_VALUE.test(t))).toEqual([]);
    expect(
      exampleKeysOf({ example: [TASKS_EXAMPLE, PACKAGING_PROFILE_EXAMPLE] }).filter((k) => FORBIDDEN.test(k)),
    ).toEqual([]);
  });
});

/** P1.5 deals surface (API-CHANGES-P15.md, D-481): deal cards, the deal page, held codes and the ladder are public. */
describe('P1.5 deals store responses carry no factory data (D-435, D-481, GLOBAL-RULES §1)', () => {
  const P15_OPERATIONS = [
    'store.promotions.listPublic',
    'store.promotions.getPublic',
    'store.promotions.save',
    'store.cart.applicableCodes',
    'store.quotes.ladder',
  ];
  const DTOS = [
    DealListDto,
    DealDto,
    DealDetailDto,
    DealBenefitDto,
    DealConditionDto,
    DealFaqDto,
    DealCountsDto,
    DealSavedDto,
    ApplicableCodesDto,
    ApplicableCodeDto,
    NotYetCodeDto,
    QuoteLadderDto,
    LadderRowDto,
    LadderPromoHintDto,
  ];
  const EXAMPLES = [DEAL_LIST_EXAMPLE, DEAL_DETAIL_EXAMPLE, APPLICABLE_CODES_EXAMPLE, LADDER_EXAMPLE];

  it('are in the committed contract and pass the walkers above (run `pnpm contract:build` after an endpoint change)', () => {
    const ids = new Set(storeOperations.map(({ operation }) => operation.operationId));
    expect(P15_OPERATIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('declare no factory field and show no factory word in their DTOs and examples', () => {
    const fields = DTOS.flatMap((dto) =>
      ((Reflect.getMetadata(SWAGGER_PROPERTIES, dto.prototype) as string[] | undefined) ?? []).map(
        (name) => `${dto.name}.${name.replace(/^:/, '')}`,
      ),
    );
    expect(fields.length).toBeGreaterThan(40);
    expect(fields.filter((f) => FORBIDDEN.test(f.split('.').pop()!))).toEqual([]);
    const texts = exampleStringsOf({ example: EXAMPLES });
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter((t) => FORBIDDEN_VALUE.test(t))).toEqual([]);
    expect(exampleKeysOf({ example: EXAMPLES }).filter((k) => FORBIDDEN.test(k))).toEqual([]);
  });

  it('build deal words (benefit, conditions, reasons, FAQ-facing labels) without a factory word', () => {
    const words = [
      ...['th', 'en'].flatMap((lang) =>
        [
          { type: 'percent', pct: '10', maxAmount: '1500.00' },
          { type: 'fixed', amount: '300.00' },
          { type: 'free_shipping' },
          { type: 'points_multiplier', multiplier: '2' },
          { type: 'tiered', basis: 'quantity', tiers: [{ min: '2000', pct: '5' }] },
          { type: 'free_design' },
        ].map((b) => dealBenefit(b, lang as 'th' | 'en').summary),
      ),
      ...dealConditions(
        {
          productTypeCodes: ['x'],
          minQuantity: 1,
          minOrderValue: '1.00',
          firstOrderOnly: true,
          zoneCodes: ['z'],
        },
        'exclusive',
        'th',
        new Map(),
      ).flatMap((c) => [c.label, c.value]),
      ...Object.values(NOT_YET_REASONS).flatMap((r) => [notYetText(r, 'th'), notYetText(r, 'en')]),
    ];
    expect(words.filter((t) => FORBIDDEN_VALUE.test(t))).toEqual([]);
  });
});

/**
 * P2 (API-CHANGES-P2.md, D-490…D-495): surveys, campaigns, data refresh, showcase consent, reorder suggestions with the
 * reorder bonus, review photos, bundle deals and the "สำหรับคุณ" reasons are store responses too.
 */
describe('P2 loyalty store responses carry no factory data (D-435, D-481, D-494, GLOBAL-RULES §1)', () => {
  const P2_OPERATIONS = [
    'store.surveys.next',
    'store.surveys.get',
    'store.surveys.markSeen',
    'store.surveys.dismiss',
    'store.surveys.submit',
    'store.loyalty.campaigns',
    'store.loyalty.getDataRefresh',
    'store.loyalty.confirmDataRefresh',
    'store.loyalty.getShowcaseConsent',
    'store.loyalty.updateShowcaseConsent',
    'store.reviews.addPhotos',
    'store.promotions.addBundle',
    'store.reorderSuggestions.list',
  ];
  const DTOS = [
    SurveyEnvelopeDto,
    SurveyInstanceDto,
    SurveyQuestionViewDto,
    SurveyOptionViewDto,
    SurveySubmittedDto,
    LoyaltyCampaignListDto,
    LoyaltyCampaignDto,
    DataRefreshDto,
    DataRefreshTaxProfileDto,
    DataRefreshAddressDto,
    ShowcaseConsentDto,
    StoreReorderSuggestionDto,
    ReorderBonusDto,
    DealBundleDto,
    DealBundleItemDto,
    LoyaltySummaryDto,
    BonusLotDto,
    PointsEntryDto,
    EntryMultipliersDto,
    ReviewDto,
    ReviewPhotoDto,
  ];
  const EXAMPLES = [
    { survey: SURVEY_EXAMPLE },
    { items: [CAMPAIGN_EXAMPLE] },
    DATA_REFRESH_EXAMPLE,
    SHOWCASE_CONSENT_EXAMPLE,
    [STORE_SUGGESTION_EXAMPLE],
    BUNDLE_DEAL_EXAMPLE,
    SUMMARY_EXAMPLE,
    ENTRY_EXAMPLE,
    REVIEW_EXAMPLE,
  ];

  it('are in the committed contract and pass the walkers above (run `pnpm contract:build` after an endpoint change)', () => {
    const ids = new Set(storeOperations.map(({ operation }) => operation.operationId));
    expect(P2_OPERATIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('declare no factory field and show no factory word in their DTOs and examples', () => {
    const fields = DTOS.flatMap((dto) =>
      ((Reflect.getMetadata(SWAGGER_PROPERTIES, dto.prototype) as string[] | undefined) ?? []).map(
        (name) => `${dto.name}.${name.replace(/^:/, '')}`,
      ),
    );
    expect(fields.length).toBeGreaterThan(60);
    expect(fields.filter((f) => FORBIDDEN.test(f.split('.').pop()!))).toEqual([]);
    const texts = exampleStringsOf({ example: EXAMPLES });
    expect(texts.length).toBeGreaterThan(30);
    expect(texts.filter((t) => FORBIDDEN_VALUE.test(t))).toEqual([]);
    expect(exampleKeysOf({ example: EXAMPLES }).filter((k) => FORBIDDEN.test(k))).toEqual([]);
  });

  it('never discloses an internal audience attribute as a "for you" reason or in deal words (D-494)', () => {
    expect([...FOR_YOU_REASONS]).toEqual(['new_customer', 'tier', 'ordered_product_type']);
    expect(FOR_YOU_REASONS.some((r) => /inactive|business/.test(r))).toBe(false);
    const words = [
      ...dealConditions(
        { audience: { inactiveDaysGte: 90, businessTypes: ['food'] }, cartProductTypeCountGte: 2 },
        'stackable',
        'th',
        new Map(),
      ),
      ...dealConditions({ audience: { businessTypes: ['food'] } }, 'stackable', 'en', new Map()),
    ].flatMap((c) => [c.label, c.value]);
    expect(
      words.filter((w) => /ไม่ได้สั่ง|ห่างหาย|inactive|ประเภทธุรกิจ|business|food|อาหาร/i.test(w)),
    ).toEqual([]);
    expect([notYetText('audience', 'th'), notYetText('audience', 'en')].join(' ')).not.toMatch(
      /inactive|business|ไม่ได้สั่ง|ประเภทธุรกิจ/i,
    );
  });
});

/**
 * P3 (API-CHANGES-P3.md, D-497…D-503): the reward catalogue, my coupons, the deals points tab, tier perks and active
 * multipliers are store responses too; capacity deals are aggregated per product type and their copy never names a
 * factory or capacity.
 */
describe('P3 loyalty store responses carry no factory data (D-435, D-481, D-502, GLOBAL-RULES §1)', () => {
  const P3_OPERATIONS = [
    'store.rewards.list',
    'store.rewards.preview',
    'store.rewards.redeem',
    'store.rewards.listMine',
    'store.rewards.cancel',
    'store.promotions.listPublic',
    'store.loyalty.get',
    'store.loyalty.campaigns',
  ];
  const DTOS = [
    RewardListDto,
    RewardItemDto,
    RewardPreviewDto,
    RewardRedemptionDto,
    RewardItemRefDto,
    RewardCouponDto,
    DealRewardDto,
    LoyaltyPerkDto,
    ActiveMultiplierDto,
    EntryRewardDto,
    LoyaltySummaryDto,
    LoyaltyCampaignDto,
  ];
  const EXAMPLES = [
    { balance: 214, items: [REWARD_ITEM_EXAMPLE] },
    REDEMPTION_EXAMPLE,
    REWARD_DEAL_EXAMPLE,
    SUMMARY_EXAMPLE,
    { items: [ADMIN_RULE_CAMPAIGN_EXAMPLE] },
  ];

  it('are in the committed contract and pass the walkers above (run `pnpm contract:build` after an endpoint change)', () => {
    const ids = new Set(storeOperations.map(({ operation }) => operation.operationId));
    expect(P3_OPERATIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('declare no factory field and show no factory word in their DTOs and examples', () => {
    const fields = DTOS.flatMap((dto) =>
      ((Reflect.getMetadata(SWAGGER_PROPERTIES, dto.prototype) as string[] | undefined) ?? []).map(
        (name) => `${dto.name}.${name.replace(/^:/, '')}`,
      ),
    );
    expect(fields.length).toBeGreaterThan(50);
    expect(fields.filter((f) => FORBIDDEN.test(f.split('.').pop()!))).toEqual([]);
    const texts = exampleStringsOf({ example: EXAMPLES });
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter((t) => FORBIDDEN_VALUE.test(t))).toEqual([]);
    expect(exampleKeysOf({ example: EXAMPLES }).filter((k) => FORBIDDEN.test(k))).toEqual([]);
  });

  it('words rewards, perks and capacity deals without a factory or capacity word (D-497, D-502)', () => {
    const words = [
      ...(['th', 'en'] as const).flatMap((lang) => [
        ...conditionLines(
          {
            kind: 'free_rush',
            constraints: { minOrderValue: '2000.00', perUserEveryMonths: 3 },
            tierRequired: 'gold',
          },
          lang,
        ),
        notYetText('rush_unavailable', lang),
        notYetText('no_sample_line', lang),
        notYetText('addon_not_selected', lang),
        notYetText('no_design_service', lang),
        notYetText('points_cap', lang),
      ]),
      ...[
        { type: 'free_rush', daysSaved: 2 },
        { type: 'free_sample', maxAmount: '500.00' },
        { type: 'free_addon', addonCode: 'spot_uv' },
        { type: 'revision_round', rounds: 1 },
      ].flatMap((b) => Object.values(benefitSummary(b))),
      ...(
        Object.values(
          capacityDealDisplay(
            { th: 'กล่องลูกฟูก', en: 'corrugated boxes' },
            {
              enabled: true,
              minFreePct: 30,
              discountPct: 5,
              leadTimeDaysSaved: 3,
              horizonWeeks: 1,
              minWeeklyCapacityUnits: 1,
              validityDays: 7,
            },
            true,
          ),
        ) as unknown[]
      )
        .filter((v): v is Record<string, string> => !!v && typeof v === 'object')
        .flatMap((v) => Object.values(v)),
    ];
    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((w) => /factory|โรงงาน|capacity|กำลังการผลิต|partner|พาร์ตเนอร์/i.test(w))).toEqual(
      [],
    );
  });
});

/**
 * P4 (API-CHANGES-P4.md, D-506…D-510): the surfaces flags, the public config's anonymous view and the checklist's
 * `claimed_by_company` status are store responses too. They carry no funder, no factory, no budget or rollout word and
 * never the `capacityDeals` flag (P4-PLAN §0.1 item 2); co-funding lives only on admin and partner surfaces.
 */
describe('P4 loyalty store responses carry no factory or funder data (D-440, D-502, D-506, D-509)', () => {
  const P4_OPERATIONS = ['store.loyalty.surfaces', 'store.publicConfig.get', 'store.loyalty.tasks'];

  it('are in the committed contract and pass the walkers above (run `pnpm contract:build` after an endpoint change)', () => {
    const ids = new Set(storeOperations.map(({ operation }) => operation.operationId));
    expect(P4_OPERATIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('expose seven surface flags and never capacityDeals, in the DTO, the example and the anonymous view', () => {
    const fields = (
      (Reflect.getMetadata(SWAGGER_PROPERTIES, LoyaltySurfacesDto.prototype) as string[] | undefined) ?? []
    ).map((n) => n.replace(/^:/, ''));
    expect(fields.sort()).toEqual([...STORE_SURFACE_KEYS].sort());
    expect(fields.filter((f) => FORBIDDEN.test(f) || /capacity|fund|budget|rollout|cohort/i.test(f))).toEqual(
      [],
    );
    expect(Object.keys(SURFACES_EXAMPLE)).not.toContain('capacityDeals');
    expect(Object.keys(PUBLIC_CONFIG_EXAMPLE.loyaltySurfaces)).not.toContain('capacityDeals');
    const view = storeView(
      {
        deals: true,
        dealsLiff: true,
        redeem: true,
        tierPerks: true,
        capacityDeals: true,
        checklist: true,
        pointsLiff: true,
        quoteRecovery: true,
      },
      true,
    );
    expect(Object.keys(view)).not.toContain('capacityDeals');
  });

  it('names the claimed checklist task without a factory, funder or colleague', () => {
    expect(TASK_STATUSES).toContain('claimed_by_company');
    expect(TASK_STATUSES.filter((s) => FORBIDDEN_VALUE.test(s))).toEqual([]);
    // The checklist row of `store.loyalty.tasks` has no field naming who claimed the reward.
    const fields = (
      (Reflect.getMetadata(SWAGGER_PROPERTIES, EarnTaskDto.prototype) as string[] | undefined) ?? []
    ).map((n) => n.replace(/^:/, ''));
    expect(fields.filter((f) => /user|member|colleague|company|claimedBy/i.test(f))).toEqual([]);
  });

  it('keeps the co-funding operations off the store surface', () => {
    const storeIds = storeOperations.map(({ operation }) => operation.operationId ?? '');
    expect(storeIds.filter((id) => /cofunding|programmeBudget|loyaltyRollout/i.test(id))).toEqual([]);
  });
});
