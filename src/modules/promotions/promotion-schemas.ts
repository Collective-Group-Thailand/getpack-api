import { DomainException } from '@common/errors/domain.exception';
import { Ajv } from 'ajv';

import { AUDIENCE_TIERS, PACKAGING_CATEGORIES } from './audience';

/**
 * JSON schemas (v1, v2) of promotion conditions and benefits (D-053, D-494, D-497); stored with their schema version on
 * each promotion. The engine (`promotion-engine.ts`) reads exactly these shapes.
 */
const MONEY = { type: 'string', pattern: '^\\d{1,12}(\\.\\d{1,2})?$' };
const PCT = { type: 'string', pattern: '^(100(\\.0{1,4})?|\\d{1,2}(\\.\\d{1,4})?)$' };
const CODES = {
  type: 'array',
  items: { type: 'string', minLength: 1, maxLength: 64 },
  minItems: 1,
  uniqueItems: true,
};

export const CONDITIONS_SCHEMA_V1 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    channels: {
      type: 'array',
      items: { enum: ['web', 'cs', 'line', 'b2b'] },
      minItems: 1,
      uniqueItems: true,
    },
    segments: { type: 'array', items: { enum: ['new', 'returning', 'b2b'] }, minItems: 1, uniqueItems: true },
    productTypeCodes: CODES,
    categoryCodes: CODES,
    catalogProductIds: {
      type: 'array',
      items: { type: 'string', format: 'uuid' },
      minItems: 1,
      uniqueItems: true,
    },
    minQuantity: { type: 'integer', minimum: 1 },
    minOrderValue: MONEY,
    firstOrderOnly: { type: 'boolean' },
    paymentMethods: {
      type: 'array',
      items: {
        enum: ['scb_qr', 'scb_qr_cross_bank', 'card_2c2p', 'online_banking_2c2p', 'bank_transfer_slip'],
      },
      minItems: 1,
      uniqueItems: true,
    },
    zoneCodes: CODES,
  },
} as const;

/** D-494 audience segments (conditions v2): keys AND, values OR. */
export const AUDIENCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    newCustomer: { type: 'boolean' },
    tiers: { type: 'array', items: { enum: AUDIENCE_TIERS }, minItems: 1, uniqueItems: true },
    businessTypes: { type: 'array', items: { enum: PACKAGING_CATEGORIES }, minItems: 1, uniqueItems: true },
    inactiveDaysGte: { type: 'integer', minimum: 1, maximum: 3650 },
    orderedProductTypeCodes: CODES,
  },
} as const;

/** v2 = every v1 key plus `audience` and `cartProductTypeCountGte` (D-494). */
export const CONDITIONS_SCHEMA_V2 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...CONDITIONS_SCHEMA_V1.properties,
    audience: AUDIENCE_SCHEMA,
    cartProductTypeCountGte: { type: 'integer', minimum: 2, maximum: 10 },
  },
} as const;

/** The stack group a bundle promotion must use (D-494: only the best bundle applies). */
export const BUNDLE_STACK_GROUP = 'bundle';

export const BENEFIT_SCHEMA_V1 = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'pct'],
      properties: { type: { const: 'percent' }, pct: PCT, maxAmount: MONEY },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'amount'],
      properties: { type: { const: 'fixed' }, amount: MONEY },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'basis', 'tiers'],
      properties: {
        type: { const: 'tiered' },
        basis: { enum: ['quantity', 'value'] },
        maxAmount: MONEY,
        tiers: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['min'],
            properties: { min: MONEY, pct: PCT, amount: MONEY },
            oneOf: [{ required: ['pct'] }, { required: ['amount'] }],
          },
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'unitPrice'],
      properties: {
        type: { const: 'unit_price_override' },
        unitPrice: { type: 'string', pattern: '^\\d{1,9}(\\.\\d{1,6})?$' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'rounds'],
      properties: {
        type: { const: 'free_revision_rounds' },
        rounds: { type: 'integer', minimum: 1, maximum: 20 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'multiplier'],
      properties: {
        type: { const: 'points_multiplier' },
        multiplier: { type: 'string', pattern: '^\\d{1,2}(\\.\\d{1,2})?$' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'points'],
      properties: {
        type: { const: 'bonus_points' },
        points: { type: 'integer', minimum: 1, maximum: 1_000_000 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: { type: { enum: ['free_shipping', 'free_design', 'free_mockup'] } },
    },
  ],
} as const;

/**
 * Benefit v2 (D-497, API-CHANGES-P3.md): every v1 kind, `free_shipping` with an optional `maxAmount`, plus
 * `free_sample`, `free_rush` (perk), `free_addon` and `revision_round` (perk). A v1 benefit stays v1.
 */
export const BENEFIT_SCHEMA_V2 = {
  oneOf: [
    ...BENEFIT_SCHEMA_V1.oneOf.slice(0, -1),
    {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: { type: { enum: ['free_design', 'free_mockup'] } },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: { type: { const: 'free_shipping' }, maxAmount: MONEY },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: { type: { const: 'free_sample' }, maxAmount: MONEY },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'daysSaved'],
      properties: { type: { const: 'free_rush' }, daysSaved: { type: 'integer', minimum: 1, maximum: 5 } },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'addonCode'],
      properties: {
        type: { const: 'free_addon' },
        addonCode: { type: 'string', pattern: '^[a-z0-9_]{2,40}$' },
        maxAmount: MONEY,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'rounds'],
      properties: { type: { const: 'revision_round' }, rounds: { type: 'integer', minimum: 1, maximum: 3 } },
    },
  ],
} as const;

const V2_ONLY = new Set(['free_sample', 'free_rush', 'free_addon', 'revision_round']);

/** The benefit schema version a benefit needs: 2 for a v2 kind or a capped free shipping (D-497), else 1. */
export function benefitVersionOf(benefit: unknown): 1 | 2 {
  const b = (benefit ?? {}) as Record<string, unknown>;
  if (V2_ONLY.has(String(b['type']))) return 2;
  return b['type'] === 'free_shipping' && b['maxAmount'] !== undefined ? 2 : 1;
}

/**
 * D-497: the benefit schema version to store. A requested v1 with a v2 benefit is refused (`version_required`);
 * without a request the version the benefit needs is used.
 */
export function assertBenefitVersion(benefit: unknown, requested?: 1 | 2): 1 | 2 {
  const needed = benefitVersionOf(benefit);
  if (requested === 1 && needed === 2)
    throw new DomainException('validation.failed', {
      errors: [
        {
          path: 'benefitSchemaVersion',
          code: 'version_required',
          message: 'this benefit needs benefitSchemaVersion 2',
        },
      ],
    });
  return requested ?? needed;
}

const ajv = new Ajv({ allErrors: true, strict: false });
ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const validateConditions = ajv.compile(CONDITIONS_SCHEMA_V1);
const validateConditionsV2 = ajv.compile(CONDITIONS_SCHEMA_V2);
const validateBenefit = ajv.compile(BENEFIT_SCHEMA_V1);
const validateBenefitV2 = ajv.compile(BENEFIT_SCHEMA_V2);

type FieldError = { path: string; code: string; message: string };

/** The conditions schema version a conditions object needs: 2 when it uses a v2 key (D-494), else 1. */
export function conditionsVersionOf(conditions: unknown): 1 | 2 {
  const c = (conditions ?? {}) as Record<string, unknown>;
  return 'audience' in c || 'cartProductTypeCountGte' in c ? 2 : 1;
}

/**
 * D-494 rules across fields: `segments` and `audience` are exclusive; a bundle (`cartProductTypeCountGte ≥ 2`) uses
 * stack group `bundle` and only a bundle does; a `matching_only` listing needs an audience; `display.bundle` only on a
 * bundle promotion.
 */
export function crossErrors(input: {
  conditions: unknown;
  stackGroup: string | null;
  display?: { listing?: string; bundle?: unknown } | null;
}): FieldError[] {
  const c = (input.conditions ?? {}) as {
    segments?: unknown;
    audience?: unknown;
    cartProductTypeCountGte?: number;
  };
  const errors: FieldError[] = [];
  if (c.segments !== undefined && c.audience !== undefined)
    errors.push({
      path: 'conditions.segments',
      code: 'exclusive',
      message: 'use audience instead of segments',
    });
  const isBundle = (c.cartProductTypeCountGte ?? 0) >= 2;
  if (isBundle && input.stackGroup !== BUNDLE_STACK_GROUP)
    errors.push({ path: 'stackGroup', code: 'bundle_pair', message: "a bundle uses stack group 'bundle'" });
  if (!isBundle && input.stackGroup === BUNDLE_STACK_GROUP)
    errors.push({
      path: 'conditions.cartProductTypeCountGte',
      code: 'bundle_pair',
      message: "stack group 'bundle' needs cartProductTypeCountGte ≥ 2",
    });
  if (input.display?.listing === 'matching_only' && c.audience === undefined)
    errors.push({
      path: 'display.listing',
      code: 'listing_requires_audience',
      message: 'a matching-only deal needs an audience',
    });
  if (input.display?.bundle && !isBundle)
    errors.push({
      path: 'display.bundle',
      code: 'bundle_pair',
      message: 'only a bundle promotion has bundle items',
    });
  return errors;
}

/**
 * Refuses conditions or a benefit that do not match their schema (v1, or v2 when `version` is 2 or a v2 key is used),
 * and the D-494 cross-field rules (422 with field paths).
 */
export function assertPromotionShape(
  conditions: unknown,
  benefit: unknown,
  opts: {
    version?: 1 | 2;
    stackGroup?: string | null;
    display?: { listing?: string; bundle?: unknown } | null;
    /** D-497: the benefit schema version (default: what the benefit needs). */
    benefitVersion?: 1 | 2;
  } = {},
): 1 | 2 {
  const version = opts.version ?? conditionsVersionOf(conditions);
  const validate = version === 2 ? validateConditionsV2 : validateConditions;
  const errors: FieldError[] = [];
  if (!validate(conditions))
    for (const e of validate.errors ?? [])
      errors.push({
        path: `conditions${e.instancePath.replace(/\//g, '.')}`,
        code: e.keyword,
        message: e.message ?? 'invalid',
      });
  const benefitVersion = opts.benefitVersion ?? benefitVersionOf(benefit);
  const checkBenefit = benefitVersion === 2 ? validateBenefitV2 : validateBenefit;
  if (!checkBenefit(benefit))
    errors.push(
      benefitVersion === 1 && validateBenefitV2(benefit)
        ? { path: 'benefitSchemaVersion', code: 'version_required', message: 'this benefit needs version 2' }
        : { path: 'benefit', code: 'schema', message: 'not a known benefit (D-053, D-497)' },
    );
  if (version === 2 || opts.stackGroup !== undefined || opts.display)
    errors.push(
      ...crossErrors({ conditions, stackGroup: opts.stackGroup ?? null, display: opts.display ?? null }),
    );
  if (errors.length) throw new DomainException('validation.failed', { errors });
  return version;
}
