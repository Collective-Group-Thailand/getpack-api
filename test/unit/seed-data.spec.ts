import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROLES } from '@modules/iam/roles.catalog';

import { APPROVAL_POLICIES } from '../../prisma/seed/data/approval-policies';
import { PRODUCT_TYPES } from '../../prisma/seed/data/catalog';
import { SOD_RULES } from '../../prisma/seed/data/reference';
import { amendOrderMultipliersP3, amendTiersP3, SETTINGS } from '../../prisma/seed/data/settings';
import { assertSettingValue } from '../../prisma/seed/reference-seed';

/** Decision ids that exist in docs/decisions.md. */
const DECISIONS = new Set(
  [
    ...readFileSync(join(__dirname, '..', '..', 'docs', 'decisions.md'), 'utf8').matchAll(/\| (D-\d{3}) \|/g),
  ].map((m) => m[1]),
);
const ROLE_KEYS = new Set(ROLES.map((r) => r.key));

describe('seed data (B1.2 step 3)', () => {
  it('gives every setting a valid value, a unique key and existing decision ids cited in its description', () => {
    const keys = SETTINGS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const setting of SETTINGS) {
      if (!setting.unset) expect(() => assertSettingValue(setting)).not.toThrow();
      expect(setting.decisions.length).toBeGreaterThan(0);
      for (const id of setting.decisions)
        expect([setting.key, id, DECISIONS.has(id)]).toEqual([setting.key, id, true]);
      expect(setting.decisions.some((id) => setting.description.includes(id))).toBe(true);
    }
  });

  it('flags the ⚖ values still pending the CPA and the proposed auth limits instead of seeding them as confirmed', () => {
    const flagged = Object.fromEntries(
      SETTINGS.filter((s) => s.confirmation).map((s) => [s.key, s.confirmation]),
    );
    expect(flagged).toEqual({
      'loyalty.expected_redemption_rate_pct': 'pending_cpa',
      // D-430: the registered e-Tax sender is the business's; the subject date and retries are proposed.
      'e_tax.email_from': 'pending_business',
      // B-API-6: what the engine can price per print side, until the business answers.
      'catalog.print_limits': 'pending_business',
      'e_tax.subject_date_format': 'proposed',
      'e_tax.email_retry': 'proposed',
      // ADR-0004 values chosen on 2026-09-23, pending the security review (B1.3).
      'auth.access_token_ttl_seconds': 'proposed',
      'auth.refresh_token_lifetimes': 'proposed',
      // D-462: the custom-term bounds and the longest temporary limit, Finance Manager confirms.
      'b2b.credit_custom_terms': 'proposed',
      'auth.otp_policy': 'proposed',
      'auth.password_lockout': 'proposed',
      'auth.device_pin_policy': 'proposed',
      // D-467: the hand-off code lifetime is a technical / security limit.
      'auth.handoff_code_ttl_seconds': 'proposed',
      // D-468: how long a business-card photo is kept (PDPA), proposed.
      'agents.card_scan_retention_days': 'proposed',
      // D-172: defined without a value until the business sets it.
      'partners.suggestion_deviation_band_pct': 'pending_business',
      // B2.4: no decision gives the carton, the pallet or the target shipping margin.
      'shipping.carton_spec': 'pending_business',
      'shipping.pallet_spec': 'pending_business',
      'shipping.target_margin_pct': 'pending_business',
      // B2.5: no decision gives the RFQ SLA.
      'rfq.sla_business_hours': 'pending_business',
      // D-469: P-05's 4 working hours proposed for sales enquiries; the per-rep cap is the Sales Manager's.
      'sales.first_response_hours': 'proposed',
      'sales.max_open_per_rep': 'pending_business',
      // D-470: no decision gives a bad-debt rate.
      'finance.bad_debt_provision_pct': 'pending_business',
      // D-471: the studio idle days come from the prompt pack (3), proposed; the scoring weights are a proposal.
      'capture.studio_idle_days': 'proposed',
      'sales.scoring_rules': 'proposed',
      // D-472: the GL mapping of the P&L lines is a proposal for the accountant.
      'pnl.line_catalogue': 'proposed',
      'pnl.forecast_rules': 'proposed',
      'tax.cit_rates': 'pending_cpa',
      // B3.1: D-060's legacy value is a secret not in the repository — its 7-day fallback, proposed.
      'orders.unpaid_expiry_days': 'proposed',
      // B3.1: nature of the sale per product type (accounting-design §2 ⚖).
      'tax.nature_by_product_type': 'pending_cpa',
      // B3.2: D-175 business hours are proposed; fees and receiver accounts open (the QR lifetime: D-312, accepted).
      'calendar.business_hours': 'proposed',
      'payments.method_fees': 'pending_business',
      'payments.slip_receiver_accounts': 'pending_business',
      'promotions.code_attempt_limits': 'proposed',
      // U2.3: the price-gap bands and the quantity-lever multipliers are proposed (D-248, D-252).
      'analytics.price_gap_bands_pct': 'proposed',
      // D-417 / D-420 sales agent programme figures for the business to confirm.
      'agents.rules': 'proposed',
      'quotes.lever_quantity_multipliers': 'proposed',
      // B4.1: no approval checklist yet (the preflight thresholds: decided, D-460).
      'artwork.approval_checklist': 'pending_business',
      // U4.B3: the studio rule catalogue reuses the spec and ADR-0009 values; severities not stated are proposed (D-278).
      'studio.print_rules': 'proposed',
      // D-404 standard intake terms v1, Legal may publish a revision.
      'styles.intake_terms': 'pending_business',
      'artwork.prepress_sla_business_hours': 'pending_business',
      // D-305 vendor list prices of the ADR-0012 options (proposed until the ADR is accepted).
      'assistant.model_prices': 'proposed',
      // B5: accounting-design ⚖ positions and proposed operating values of Finance.
      'tax.rounding_mode': 'pending_cpa',
      'receivables.forfeited_deposit_policy': 'pending_business',
      'receivables.allowance_rates': 'pending_cpa',
      'banking.auto_match': 'proposed',
      'tax.calendar': 'proposed',
      'close.unmatched_items_threshold': 'proposed',
      'tax.gl_accounts': 'proposed',
      'fixed_assets.depreciation_start': 'pending_cpa',
      'audit.business_hours': 'proposed',
      // B6.3: operational alert thresholds (launch monitoring), no decision gives them.
      'ops.alert_thresholds': 'proposed',
      // UX r2 Phase 4 (D-309): storefront figures CS / Prepress have not given yet.
      'artwork.first_proof_business_days': 'pending_business',
      'support.reply_minutes': 'pending_business',
      // C10 (D-458): per-topic targets not given yet (the routing and call-back windows: confirmed, D-459).
      'support.reply_business_days_by_topic': 'pending_business',
      // P4 (D-506, D-507, D-510): the budget figure and the rollout gates are proposed; the co-funding treatment ⚖.
      'loyalty.programme_budget': 'proposed',
      'loyalty.rollout': 'proposed',
      'promotions.cofunding': 'pending_cpa',
    });
  });

  it('C11 (D-459): seeds the decided call-back windows, confirms the routing and makes the ink count must-fix', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    expect(byKey('support.callback_slots')).toMatchObject({
      fillIfUnset: true,
      value: [
        { key: 'morning', from: '09:00', to: '12:00' },
        { key: 'midday', from: '12:00', to: '15:00' },
        { key: 'afternoon', from: '15:00', to: '18:00' },
      ],
    });
    expect(byKey('support.topic_queues')).toMatchObject({ syncConfirmation: true });
    expect(byKey('support.topic_queues').confirmation).toBeUndefined();
    expect(byKey('support.reply_business_days_by_topic').unset).toBe(true);
    expect(byKey('studio.featured_styles')).toMatchObject({
      fillIfUnset: true,
      value: { styles: [], usage: { minDesigns: 200, windowDays: 90 } },
    });
    const rules = byKey('artwork.preflight_rules');
    expect((rules.value as { severities: Record<string, string> }).severities['ink_count']).toBe('block');
  });

  it('C12 (D-460): seeds the Prepress thresholds with the corrugated profile and amends a database once', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    const rules = byKey('artwork.preflight_rules');
    expect(rules).toMatchObject({ syncConfirmation: true });
    expect(rules.confirmation).toBeUndefined();
    expect(rules.value).toMatchObject({
      bleedMm: '3',
      safeZoneMm: '3',
      minEffectivePpi: 300,
      blockBelowPpi: 150,
      minTextPt: '6',
      minTextReversedPt: '8',
      blackOnlyTextBelowPt: '12',
      minLineWidthPt: '0.25',
      maxInkCoveragePct: 300,
      severities: {
        fonts_not_embedded: 'block',
        die_layer: 'block',
        ink_count: 'block',
        small_text_black: 'warn',
      },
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
    });
    const amend = rules.amendInForce!.amend;
    // A database still on the earlier seed (C11) takes every decided value.
    const c11 = {
      severities: { size_mismatch: 'block', fonts_not_embedded: 'info', ink_count: 'block' },
      bleedMm: '3',
      sizeToleranceMm: '1',
      minEffectivePpi: 300,
      safeZoneMm: '3',
      minLineWidthPt: '0.25',
      maxInkCoveragePct: 300,
    };
    const amended = amend(c11) as Record<string, unknown>;
    expect(amended).toMatchObject({
      blockBelowPpi: 150,
      minTextPt: '6',
      severities: { fonts_not_embedded: 'block', die_layer: 'block', size_mismatch: 'block' },
    });
    expect(amended['profiles']).toBeDefined();
    expect(amend(amended)).toBeUndefined();
    // Prepress's own values are kept: a changed threshold, a severity, a text size.
    const own = amend({
      ...c11,
      minEffectivePpi: 250,
      minTextPt: '5',
      severities: { fonts_not_embedded: 'warn' },
    });
    expect(own).toMatchObject({
      minEffectivePpi: 250,
      minTextPt: '5',
      severities: { fonts_not_embedded: 'warn' },
    });
    expect(amend(null)).toBeUndefined();
    expect(byKey('shipping.transit_days').confirmation).toBeUndefined();
    expect(byKey('shipping.transit_days')).toMatchObject({
      syncConfirmation: true,
      value: { default: { min: 3, max: 5 }, zones: {} },
    });
  });

  it('D-463: seeds the driver handover link lifetime as a bounded, Admin-owned setting (7 days, 1–30)', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    expect(byKey('logistics.handover_link_ttl_days')).toMatchObject({
      valueType: 'integer',
      value: 7,
      valueSchema: { minimum: 1, maximum: 30 },
      decisions: ['D-463'],
      ownerRole: 'admin',
    });
    expect(byKey('logistics.handover_link_ttl_days').unset).toBeUndefined();
  });

  it('D-475 / D-476: seeds every P1 activity reward and the 12-month activity cap, and amends a database once', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    const rewards = byKey('loyalty.activity_rewards');
    expect(rewards.value).toEqual({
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
      // D-490 (P2): review THB 10 → 25 and the engagement rewards.
      reviewBaht: '25.00',
      reviewPhotoBaht: '25.00',
      firstSampleBaht: '50.00',
      surveyBaht: '20.00',
      showcaseConsentBaht: '100.00',
      dataRefreshBaht: '30.00',
    });
    expect(rewards.decisions).toEqual(expect.arrayContaining(['D-135', 'D-475', 'D-490']));
    expect(byKey('loyalty.activity_cap')).toMatchObject({ value: { bahtPer12m: '1500.00' } });
    expect(byKey('loyalty.activity_cap').decisions).toContain('D-476');
    // Shape: a baht value must be a 2-decimal string; unknown keys are refused.
    expect(() =>
      assertSettingValue({ ...rewards, value: { ...(rewards.value as object), taxProfileBaht: 100 } }),
    ).toThrow();
    expect(() =>
      assertSettingValue({ ...rewards, value: { ...(rewards.value as object), quizBaht: '20.00' } }),
    ).toThrow();
    expect(() =>
      assertSettingValue({ ...byKey('loyalty.activity_cap'), value: { bahtPer12m: '1500' } }),
    ).toThrow();

    // A database seeded before P1: the missing keys are added once, the values someone set are kept.
    const amend = rewards.amendInForce!.amend;
    const before = { signupBaht: '60.00', lineLinkingBaht: '25.00', reviewBaht: '10.00' };
    const amended = amend(before) as Record<string, string>;
    expect(amended).toMatchObject({
      signupBaht: '60.00',
      lineLinkingBaht: '25.00',
      identityLinkBaht: '25.00',
    });
    expect(amended['taxProfileBaht']).toBe('100.00');
    // P2 (D-490): the engagement keys are added and the earlier seed's review THB 10 becomes 25, in the same version.
    expect(amended).toMatchObject({ reviewBaht: '25.00', surveyBaht: '20.00', dataRefreshBaht: '30.00' });
    expect(() => assertSettingValue({ ...rewards, value: amended })).not.toThrow();
    expect(amend(amended)).toBeUndefined();
    expect(amend(rewards.value)).toBeUndefined();
    expect(amend(null)).toBeUndefined();
    // A P1 database whose review reward Marketing set to 15.00 keeps it; a later change back to 10.00 is never undone.
    const p1 = { ...(amend({ signupBaht: '50.00', reviewBaht: '15.00' }) as object) } as Record<
      string,
      string
    >;
    for (const k of [
      'reviewPhotoBaht',
      'firstSampleBaht',
      'surveyBaht',
      'showcaseConsentBaht',
      'dataRefreshBaht',
    ])
      expect(p1[k]).toBeDefined();
    expect(p1['reviewBaht']).toBe('15.00');
    expect(amend({ ...p1, reviewBaht: '10.00' })).toBeUndefined();
  });

  it('D-497…D-503: seeds the P3 settings (Platinum, perks, rewards, multipliers, free rush, capacity deal, uplift)', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    expect(byKey('loyalty.tiers').value).toContainEqual({
      tier: 'platinum',
      minSpend12m: '500000.00',
      multiplier: '2',
    });
    expect(byKey('loyalty.rewards').value).toEqual({
      couponValidityDays: 90,
      cancelWindowDays: 7,
      maxOpenPerItem: 2,
      expiryReminderDaysBefore: 7,
    });
    expect(byKey('loyalty.order_multipliers').value).toMatchObject({
      maxCombined: '3.00',
      anniversary: { multiplier: '2.00' },
      earlyPay: { multiplier: '1.20', minDaysBeforeDue: 1 },
    });
    expect(byKey('b2b.credit_tier_uplift')).toMatchObject({
      ownerRole: 'finance_manager',
      value: { enabled: false, capAmount: '1000000.00', factors: { gold: '1.50', platinum: '2.00' } },
    });
    expect(byKey('promotions.capacity_deal').value).toMatchObject({ minFreePct: 30, discountPct: 5 });
    expect(byKey('promotions.free_rush').value).toEqual({ daysSaved: 2 });
    // C11 amendments: once, and never over a person's change.
    const gold3 = [
      { tier: 'member', minSpend12m: '0.00', multiplier: '1' },
      { tier: 'silver', minSpend12m: '50000.00', multiplier: '1.25' },
      { tier: 'gold', minSpend12m: '200000.00', multiplier: '1.5' },
    ];
    const amended = amendTiersP3(gold3) as { tier: string }[];
    expect(amended.map((t) => t.tier)).toEqual(['member', 'silver', 'gold', 'platinum']);
    expect(amendTiersP3(amended)).toBeUndefined();
    const p2 = { paymentMethod: { multiplier: '1.20', methods: ['scb_qr'] }, maxCombined: '3.00' };
    const m = amendOrderMultipliersP3(p2) as Record<string, unknown>;
    expect(m).toMatchObject({ ...p2, anniversary: { multiplier: '2.00' } });
    expect(amendOrderMultipliersP3(m)).toBeUndefined();
    expect(amendOrderMultipliersP3({ ...m, anniversary: { multiplier: '1.50' } })).toBeUndefined();
    expect(() => assertSettingValue({ ...byKey('promotions.free_rush'), value: { daysSaved: 9 } })).toThrow();
  });

  it('D-506…D-510: seeds the P4 settings (budget, surfaces, rollout, co-funding) with their rules', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    expect(byKey('loyalty.programme_budget')).toMatchObject({
      ownerRole: 'finance_manager',
      approvalPolicy: 'programme_budget_override',
      value: { monthlyBaht: '200000.00', alertPcts: [80, 100], monthOverrides: {} },
    });
    expect(Object.values(byKey('loyalty.surfaces').value as Record<string, boolean>)).toHaveLength(8);
    expect(byKey('loyalty.rollout')).toMatchObject({
      ownerRole: 'marketing',
      value: { stage: 'internal', percent: 0, allowlistCompanyIds: [], allowlistUserIds: [] },
    });
    expect(byKey('loyalty.rollout').approvalPolicy).toBeUndefined();
    expect(byKey('promotions.cofunding')).toMatchObject({
      ownerRole: 'finance_manager',
      value: { accountingTreatment: 'contra_discount', offerResponseDays: 3 },
    });
    const bad = (key: string, value: unknown) => () => assertSettingValue({ ...byKey(key), value });
    const budget = byKey('loyalty.programme_budget').value as Record<string, unknown>;
    expect(bad('loyalty.programme_budget', { ...budget, alertPcts: [80] })).toThrow(/100/);
    expect(bad('loyalty.programme_budget', { ...budget, alertPcts: [100, 80] })).toThrow();
    expect(bad('loyalty.programme_budget', { ...budget, monthlyBaht: '0.00' })).toThrow();
    expect(bad('loyalty.programme_budget', { ...budget, monthOverrides: { '2026-13': '1.00' } })).toThrow();
    expect(() =>
      assertSettingValue({
        ...byKey('loyalty.programme_budget'),
        value: { ...budget, monthOverrides: { '2026-11': '250000.00' } },
      }),
    ).not.toThrow();
    const rollout = byKey('loyalty.rollout').value as Record<string, unknown>;
    expect(bad('loyalty.rollout', { ...rollout, stage: 'percent', percent: 0 })).toThrow();
    expect(bad('loyalty.rollout', { ...rollout, stage: 'all', percent: 10 })).toThrow();
    expect(() =>
      assertSettingValue({
        ...byKey('loyalty.rollout'),
        value: { ...rollout, stage: 'percent', percent: 10 },
      }),
    ).not.toThrow();
    const cofunding = byKey('promotions.cofunding').value as Record<string, unknown>;
    expect(bad('promotions.cofunding', { ...cofunding, accountingTreatment: 'supplier_discount' })).toThrow(
      /contra_discount/,
    );
    const policies = Object.fromEntries(APPROVAL_POLICIES.map((p) => [p.key, p]));
    expect(policies['programme_budget_override']!.steps.map((s) => s.role)).toEqual([
      'finance_manager',
      'c_level',
    ]);
    expect(policies['loyalty_rollout_advance']!.steps.map((s) => s.role)).toEqual(['finance_manager']);
  });

  it('D-490…D-495: seeds the P2 loyalty settings with owners, decisions and bounded shapes', () => {
    const byKey = (key: string) => SETTINGS.find((s) => s.key === key)!;
    expect(byKey('loyalty.data_refresh')).toMatchObject({
      value: { monthsBetween: 12, reminderDaysBefore: 14 },
      ownerRole: 'marketing',
    });
    expect(byKey('loyalty.order_multipliers')).toMatchObject({
      value: {
        paymentMethod: { multiplier: '1.20', methods: ['scb_qr', 'scb_qr_cross_bank', 'bank_transfer_slip'] },
        maxCombined: '3.00',
      },
    });
    expect(byKey('loyalty.lifecycle_bonuses').value).toEqual({
      firstOrderBaht: '300.00',
      winback: { enabled: true, bonusBaht: '100.00', inactiveDays: 90, expiryDays: 30, minDaysBetween: 180 },
    });
    expect(byKey('loyalty.reorder_reminder').value).toEqual({
      enabled: true,
      minOrders: 2,
      floorDays: 30,
      remindDaysBefore: 14,
      bonusMultiplier: '1.50',
      windowDays: 7,
    });
    expect(byKey('surveys.rules').value).toMatchObject({
      postDeliveryDelayDays: 3,
      minDaysBetweenSurveys: 30,
    });
    expect(byKey('loyalty.analytics')).toMatchObject({
      ownerRole: 'finance_manager',
      value: { breakageMinMonths: 12 },
    });
    const multipliers = byKey('loyalty.order_multipliers');
    expect(() =>
      assertSettingValue({
        ...multipliers,
        value: { ...(multipliers.value as object), maxCombined: '9.00' },
      }),
    ).toThrow();
    expect(() =>
      assertSettingValue({
        ...multipliers,
        value: { paymentMethod: { multiplier: '1.20', methods: ['store_credit'] }, maxCombined: '3.00' },
      }),
    ).toThrow();
  });

  it('does not seed values a decision leaves open', () => {
    const keys = SETTINGS.map((s) => s.key);
    expect(keys.filter((k) => /expir(y|ed)_at|code_format/.test(k))).toEqual([]);
  });

  it('seeds the D-060 unpaid expiry as the legacy 7-day fallback, flagged proposed (B3.1)', () => {
    const expiry = SETTINGS.find((s) => s.key === 'orders.unpaid_expiry_days');
    expect(expiry).toMatchObject({ value: 7, decisions: ['D-060'], confirmation: 'proposed' });
  });

  it('rejects values that do not match their type', () => {
    expect(() => assertSettingValue({ key: 'x.y', valueType: 'money', value: 20000 })).toThrow();
    expect(() => assertSettingValue({ key: 'x.y', valueType: 'integer', value: '15' })).toThrow();
    expect(() =>
      assertSettingValue({ key: 'x.y', valueType: 'enum', value: 'later', valueSchema: { enum: ['now'] } }),
    ).toThrow();
  });

  it('routes approval steps to seeded roles and cites existing decisions', () => {
    for (const policy of APPROVAL_POLICIES) {
      expect(policy.steps.length).toBeGreaterThan(0);
      for (const step of policy.steps)
        expect([policy.key, step.role, ROLE_KEYS.has(step.role)]).toEqual([policy.key, step.role, true]);
      for (const id of policy.decisions)
        expect([policy.key, id, DECISIONS.has(id)]).toEqual([policy.key, id, true]);
    }
  });

  it('routes discount memos to the matching tier only (D-162)', () => {
    const memo = APPROVAL_POLICIES.find((p) => p.key === 'discount_memo')!;
    expect(memo.steps.map((s) => s.role)).toEqual(['director', 'vp', 'c_level']);
    expect(memo.steps.every((s) => s.condition !== undefined)).toBe(true);
    expect(memo.expiryRule).toEqual({ withSubject: 'quote.valid_until' });
  });

  it('references seeded roles in SoD role pairs', () => {
    for (const rule of SOD_RULES.filter((r) => r.kind === 'role_pair')) {
      for (const role of rule.roles!) expect(ROLE_KEYS.has(role)).toBe(true);
    }
  });

  it('seeds the D-100 product types: 7 calculators once each, the rest RFQ-only (B2.1)', () => {
    const codes = PRODUCT_TYPES.map((t) => t.code);
    expect(new Set(codes).size).toBe(14);
    for (const code of codes) expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
    const calculators = PRODUCT_TYPES.flatMap((t) => (t.calculatorKey ? [t.calculatorKey] : []));
    expect(calculators.sort()).toEqual(
      ['corrugate', 'folding', 'label', 'pouch', 'service', 'standard_product', 'tag_sleeve'].sort(),
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        'rigid_box',
        'paper_bag',
        'food_packaging',
        'tube',
        'custom_tape',
        'pop_display',
        'other',
      ]),
    );
  });
});
