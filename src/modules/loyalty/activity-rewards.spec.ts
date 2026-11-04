import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type DomainEventEnvelope } from '@platform/domain-events/domain-event';

import {
  ACTIVITY_EVENTS,
  ACTIVITY_RULES,
  type ActivityRewards,
  buildChecklist,
  CAPPED_BONUS_REASONS,
  CAPPED_ENTRY_TYPES,
  ENGAGEMENT_RULES,
  HELD_REASON,
  holdApplies,
  ONE_OFF_ENTRY_TYPES,
  rulesFor,
  TASK_CODES,
  taskCodeOf,
  type TaskEntry,
} from './activity-rewards';
import { ActivityRewardsService, REWARD_REVIEW_POLICY } from './activity-rewards.service';

const REWARDS: ActivityRewards = {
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
  reviewBaht: '25.00',
  reviewPhotoBaht: '25.00',
  firstSampleBaht: '50.00',
  surveyBaht: '20.00',
  showcaseConsentBaht: '100.00',
  dataRefreshBaht: '30.00',
};
const AT = new Date('2026-11-04T08:00:00Z');
const entry = (over: Partial<TaskEntry>): TaskEntry => ({
  entryType: 'earn_signup',
  status: 'available',
  points: 20,
  meta: null,
  createdAt: AT,
  ...over,
});

describe('activity rewards rules map (D-475)', () => {
  it('maps every P1 entry type to its event, setting key and once-per rule', () => {
    expect(ACTIVITY_RULES.map((r) => [r.entryType, r.bahtKey, r.oncePer])).toEqual([
      ['earn_identity_link', 'identityLinkBaht', 'provider'],
      ['earn_phone_verified', 'phoneVerifiedBaht', 'account'],
      ['earn_profile_completed', 'profileCompletedBaht', 'account'],
      ['earn_tax_profile', 'taxProfileBaht', 'account'],
      ['earn_address', 'addressBaht', 'account'],
      ['earn_brand_kit', 'brandKitBaht', 'account'],
      ['earn_first_design', 'firstDesignBaht', 'account'],
      ['earn_team_invite', 'teamInviteBaht', 'account'],
      ['earn_packaging_profile', 'packagingProfileBaht', 'account'],
      ['earn_line_oa_friend', 'lineOaFriendBaht', 'account'],
    ]);
    // Every baht key is a seeded setting key.
    for (const r of ACTIVITY_RULES) expect(REWARDS[r.bahtKey]).toMatch(/^\d+\.\d{2}$/);
  });

  it('routes the real event names (verified against the emitters) to their rules', () => {
    const types = (event: string) => rulesFor(event).map((r) => r.entryType);
    expect(types('customer.identity_linked')).toEqual(['earn_identity_link', 'earn_line_oa_friend']);
    expect(types('customer.phone_verified')).toEqual(['earn_phone_verified']);
    expect(types('customer.profile_completed')).toEqual(['earn_profile_completed']);
    expect(types('customer.tax_profile_created')).toEqual(['earn_tax_profile']);
    expect(types('customer.address_created')).toEqual(['earn_address']);
    expect(types('brand_kit.created')).toEqual(['earn_brand_kit']);
    expect(types('company.brand_asset_added')).toEqual(['earn_brand_kit']);
    expect(types('design.saved')).toEqual(['earn_first_design']);
    expect(types('company.member_joined')).toEqual(['earn_team_invite']);
    expect(types('customer.packaging_profile_completed')).toEqual(['earn_packaging_profile']);
    expect(types('customer.line_oa_followed')).toEqual(['earn_line_oa_friend']);
    expect(types('customer.profile_updated')).toEqual([]);
    // Identity links keep their own consumer (`loyalty.line_link`); the generic consumer takes the rest.
    expect(ACTIVITY_EVENTS).not.toContain('customer.identity_linked');
    expect(new Set(ACTIVITY_EVENTS).size).toBe(ACTIVITY_EVENTS.length);
  });

  it('keeps the one-off list equal to the partial unique index of the migration', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '..',
        '..',
        '..',
        'prisma',
        'migrations',
        // Recreated with the P2 one-off types (first sample, showcase consent) by the P2 lifecycle migration.
        '20270101000006_loyalty_p2_lifecycle',
        'migration.sql',
      ),
      'utf8',
    );
    const index = sql.slice(sql.indexOf('CREATE UNIQUE INDEX "ux_points_ledger__one_off_rewards"'));
    const inIndex = [
      ...index.slice(0, index.indexOf(';')).matchAll(/'(earn_[a-z_]+)'::points_entry_type/g),
    ].map((m) => m[1]);
    expect([...inIndex].sort()).toEqual([...ONE_OFF_ENTRY_TYPES].sort());
    expect(index).toContain(`COALESCE("meta" ->> 'provider', '')`);
  });

  it('caps activity and bonus rewards only, never order or referral earnings (D-476)', () => {
    expect(CAPPED_ENTRY_TYPES).toEqual(expect.arrayContaining(['earn_signup', 'earn_review', 'earn_bonus']));
    expect(CAPPED_ENTRY_TYPES).not.toContain('earn_order');
    expect(CAPPED_ENTRY_TYPES).not.toContain('earn_referral');
  });

  it('names the checklist task of an entry, identity links by provider', () => {
    expect(taskCodeOf('earn_identity_link', 'google')).toBe('google_link');
    expect(taskCodeOf('earn_identity_link', 'apple')).toBe('apple_link');
    expect(taskCodeOf('earn_identity_link', 'line')).toBe('line_link');
    expect(taskCodeOf('earn_line_link')).toBe('line_link');
    expect(taskCodeOf('earn_order')).toBeNull();
    expect(taskCodeOf('earn_review')).toBeNull();
  });
});

describe('earn checklist (store.loyalty.tasks)', () => {
  const base = {
    rewards: REWARDS,
    pointValue: '2.50',
    capPoints: 600,
    capUsedPoints: 0,
    lineOaConfigured: true,
  };

  it('lists todo by points with one recommended task, then done by date; sums earned and remaining', () => {
    const list = buildChecklist({
      ...base,
      entries: [
        entry({ entryType: 'earn_signup', points: 20, createdAt: new Date('2026-11-01T00:00:00Z') }),
        entry({ entryType: 'earn_phone_verified', points: 8, createdAt: new Date('2026-11-02T03:10:00Z') }),
      ],
      capUsedPoints: 28,
    });
    expect(list.tasks.map((t) => [t.code, t.status, t.points, t.recommended])).toEqual([
      ['tax_profile', 'todo', 40, true],
      ['packaging_profile', 'todo', 40, false],
      ['showcase_consent', 'todo', 40, false],
      ['profile_completed', 'todo', 20, false],
      ['brand_kit', 'todo', 20, false],
      ['team_invite', 'todo', 20, false],
      ['first_sample', 'todo', 20, false],
      ['data_refresh', 'todo', 12, false],
      ['line_link', 'todo', 8, false],
      ['google_link', 'todo', 8, false],
      ['apple_link', 'todo', 8, false],
      ['address', 'todo', 8, false],
      ['first_design', 'todo', 8, false],
      ['line_oa_friend', 'todo', 8, false],
      ['phone_verified', 'done', 8, false],
      ['signup', 'done', 20, false],
    ]);
    expect(list.earnedPoints).toBe(28);
    expect(list.remainingPoints).toBe(260);
    expect(list.capRemainingPoints).toBe(572);
    expect(list.tasks.filter((t) => t.recommended)).toHaveLength(1);
    expect(list.tasks.find((t) => t.code === 'signup')!.doneAt).toEqual(new Date('2026-11-01T00:00:00Z'));
  });

  it('shows a held reward as held with the enum reason, and omits a rejected one for good (D-477)', () => {
    const list = buildChecklist({
      ...base,
      entries: [
        entry({
          entryType: 'earn_tax_profile',
          status: 'pending',
          points: 40,
          meta: { reason: HELD_REASON },
        }),
        entry({ entryType: 'earn_address', status: 'reversed', points: 8, meta: { reason: HELD_REASON } }),
      ],
    });
    const tax = list.tasks.find((t) => t.code === 'tax_profile')!;
    expect(tax).toMatchObject({ status: 'held', heldReason: 'duplicate_identity', recommended: false });
    expect(list.tasks.find((t) => t.code === 'address')).toBeUndefined();
    expect(list.tasks.find((t) => t.recommended)!.code).toBe('packaging_profile');
  });

  it('counts an identity link per provider and the pre-P1 LINE reward as the LINE task', () => {
    const list = buildChecklist({
      ...base,
      entries: [
        entry({ entryType: 'earn_line_link', points: 8 }),
        entry({ entryType: 'earn_identity_link', points: 8, meta: { provider: 'google' } }),
      ],
    });
    const status = (code: string) => list.tasks.find((t) => t.code === code)?.status;
    expect([status('line_link'), status('google_link'), status('apple_link')]).toEqual([
      'done',
      'done',
      'todo',
    ]);
  });

  it('omits tasks worth 0 points and the OA task without a LINE OA; caps the remaining points', () => {
    const list = buildChecklist({
      ...base,
      rewards: { ...REWARDS, brandKitBaht: '0.00', teamInviteBaht: '2.00' },
      lineOaConfigured: false,
      entries: [],
      capUsedPoints: 590,
    });
    const codes = list.tasks.map((t) => t.code);
    expect(codes).not.toContain('brand_kit');
    expect(codes).not.toContain('team_invite');
    expect(codes).not.toContain('line_oa_friend');
    expect(list.remainingPoints).toBe(10);
    expect(list.capRemainingPoints).toBe(10);
    expect(codes.length).toBe(TASK_CODES.length - 3);
  });

  it('P2: the data refresh is done for 12 months with its next due date, then todo again (D-490)', () => {
    const confirmed = new Date('2026-01-10T03:00:00Z');
    const within = buildChecklist({
      ...base,
      now: new Date('2026-11-04T00:00:00Z'),
      dataRefreshMonths: 12,
      entries: [entry({ entryType: 'earn_data_refresh', points: 12, createdAt: confirmed })],
    });
    expect(within.tasks.find((t) => t.code === 'data_refresh')).toMatchObject({
      status: 'done',
      nextDueAt: new Date('2027-01-10T03:00:00Z'),
    });
    expect(within.tasks.filter((t) => t.code !== 'data_refresh').every((t) => t.nextDueAt === null)).toBe(
      true,
    );
    const later = buildChecklist({
      ...base,
      now: new Date('2027-01-10T03:00:00Z'),
      dataRefreshMonths: 12,
      entries: [entry({ entryType: 'earn_data_refresh', points: 12, createdAt: confirmed })],
    });
    expect(later.tasks.find((t) => t.code === 'data_refresh')).toMatchObject({ status: 'todo', points: 12 });
  });

  it('reads lineLinkingBaht for versions written before P1 and recommends nothing when all is done', () => {
    const old = { signupBaht: '50.00', lineLinkingBaht: '20.00', reviewBaht: '10.00' };
    const list = buildChecklist({ ...base, rewards: old, entries: [entry({})] });
    expect(list.tasks.map((t) => [t.code, t.status])).toEqual([
      ['line_link', 'todo'],
      ['google_link', 'todo'],
      ['apple_link', 'todo'],
      ['signup', 'done'],
    ]);
    const done = buildChecklist({
      ...base,
      rewards: { signupBaht: '50.00', reviewBaht: '10.00' },
      entries: [entry({})],
    });
    expect(done.tasks.some((t) => t.recommended)).toBe(false);
    expect(done.remainingPoints).toBe(0);
  });
});

// --- the handler ---------------------------------------------------------------------------------------

type Mock = jest.Mock;
const USER = {
  id: 7n,
  publicId: '0195f0d0-0000-7000-8000-000000000007',
  kind: 'customer',
  status: 'active',
  anonymisedAt: null,
};

function harness(opts: {
  existing?: unknown;
  legacyLine?: number;
  used?: number;
  matches?: string[];
  rewards?: Partial<ActivityRewards>;
}) {
  const created: Record<string, unknown>[] = [];
  const tx = {
    user: { findUnique: jest.fn().mockResolvedValue(USER) },
    sample: { findUnique: jest.fn() },
    surveyInstance: { findUnique: jest.fn() },
    pointsEntry: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
      count: jest.fn().mockResolvedValue(opts.legacyLine ?? 0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { points: opts.used ?? 0 } }),
      create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        const row = { id: 99n, publicId: 'entry-99', createdAt: AT, ...data };
        created.push(row);
        return Promise.resolve(row);
      }),
      findUnique: jest.fn(),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 99n, userId: USER.id, points: 40, ...data }),
        ),
    },
    pointsLot: { create: jest.fn().mockResolvedValue({}) },
    approvalRequest: { findUnique: jest.fn() },
    $queryRaw: jest
      .fn()
      .mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(
          strings.join('?').includes('LIMIT 20')
            ? [{ public_id: 'other-customer' }]
            : (opts.matches ?? []).map((kind) => ({ kind })),
        ),
      ),
  };
  const settings = {
    at: jest.fn().mockImplementation((key: string) =>
      Promise.resolve(
        {
          'loyalty.activity_rewards': { value: { ...REWARDS, ...opts.rewards }, versionId: 1n },
          'loyalty.point_value': { value: '2.50', versionId: 2n },
          'loyalty.activity_cap': { value: { bahtPer12m: '1500.00' }, versionId: 3n },
          'loyalty.points_expiry': { value: { monthsPerEarning: 12, reminderDaysBefore: 30 }, versionId: 4n },
          'loyalty.data_refresh': { value: { monthsBetween: 12, reminderDaysBefore: 14 }, versionId: 5n },
        }[key],
      ),
    ),
  };
  const loyalty = {
    reward: jest
      .fn()
      .mockImplementation((_tx, userId: bigint, entryType: string, baht: string, links) =>
        Promise.resolve({ id: 98n, userId, entryType, baht, meta: links.meta, status: 'available' }),
      ),
    issued: jest.fn().mockResolvedValue(undefined),
    record: jest.fn().mockResolvedValue(undefined),
  };
  const approvals = { create: jest.fn().mockResolvedValue({ id: 5n, publicId: 'approval-5' }) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue('secret') };
  const service = new ActivityRewardsService(
    {} as never,
    loyalty as never,
    settings as never,
    approvals as never,
    audit as never,
    realtime as never,
    config as never,
  );
  return { service, tx, loyalty, approvals, audit, realtime, created };
}

const event = (type: string, payload: Record<string, unknown> = {}): DomainEventEnvelope => ({
  id: 'event-1',
  type,
  aggregateType: 'customer',
  aggregateId: USER.publicId,
  entityId: null,
  actor: { type: 'user', userId: '7' },
  occurredAt: AT.toISOString(),
  correlationId: 'c',
  causationId: null,
  payloadSchemaVersion: 1,
  payload: { customerId: USER.publicId, ...payload },
});

describe('ActivityRewardsService.onActivity (D-475…D-477)', () => {
  const ruleOf = (entryType: string) => ACTIVITY_RULES.find((r) => r.entryType === entryType)!;

  it('credits a first tax profile at THB 100 = 40 points through the lot path, once per account', async () => {
    const h = harness({});
    const out = await h.service.onActivity(
      h.tx as never,
      ruleOf('earn_tax_profile'),
      event('customer.tax_profile_created'),
      AT,
    );
    expect(out.outcome).toBe('credited');
    expect(h.loyalty.reward).toHaveBeenCalledWith(
      h.tx,
      USER.id,
      'earn_tax_profile',
      '100.00',
      expect.objectContaining({ meta: {} }),
      expect.objectContaining({ type: 'system' }),
      AT,
    );

    const again = harness({ existing: { id: 1n } });
    const repeat = await again.service.onActivity(
      again.tx as never,
      ruleOf('earn_tax_profile'),
      event('customer.tax_profile_created'),
      AT,
    );
    expect(repeat).toEqual({ outcome: 'skipped', reason: 'already_earned' });
    expect(again.loyalty.reward).not.toHaveBeenCalled();
  });

  it('rewards identity links once per provider, and LINE not again after a pre-P1 earn_line_link', async () => {
    const h = harness({});
    const out = await h.service.onActivity(
      h.tx as never,
      ruleOf('earn_identity_link'),
      event('customer.identity_linked', { provider: 'firebase_google' }),
      AT,
    );
    expect(out.outcome).toBe('credited');
    expect(h.tx.pointsEntry.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: USER.id,
          entryType: 'earn_identity_link',
          meta: { path: ['provider'], equals: 'google' },
        },
      }),
    );
    expect((h.loyalty.reward as Mock).mock.calls[0][4]).toMatchObject({ meta: { provider: 'google' } });

    const legacy = harness({ legacyLine: 1 });
    expect(
      await legacy.service.onActivity(
        legacy.tx as never,
        ruleOf('earn_identity_link'),
        event('customer.identity_linked', { provider: 'line' }),
        AT,
      ),
    ).toEqual({ outcome: 'skipped', reason: 'already_earned' });

    const phone = harness({});
    expect(
      await phone.service.onActivity(
        phone.tx as never,
        ruleOf('earn_identity_link'),
        event('customer.identity_linked', { provider: 'phone_otp' }),
        AT,
      ),
    ).toEqual({ outcome: 'skipped', reason: 'filtered' });
  });

  it('credits up to the 600th point and refuses the 601st with an audit note (D-476)', async () => {
    const fits = harness({ used: 592 });
    expect(
      (
        await fits.service.onActivity(
          fits.tx as never,
          ruleOf('earn_address'),
          event('customer.address_created'),
          AT,
        )
      ).outcome,
    ).toBe('credited');

    const over = harness({ used: 593 });
    const out = await over.service.onActivity(
      over.tx as never,
      ruleOf('earn_address'),
      event('customer.address_created'),
      AT,
    );
    expect(out).toEqual({ outcome: 'refused_cap', points: 8, remainingPoints: 7 });
    expect(over.loyalty.reward).not.toHaveBeenCalled();
    expect(over.tx.pointsEntry.create).not.toHaveBeenCalled();
    expect(over.audit.record).toHaveBeenCalledWith(
      over.tx,
      expect.objectContaining({
        category: 'finance',
        action: 'loyalty.activity_reward_refused',
        outcome: 'denied',
        resourcePublicId: USER.publicId,
        data: expect.objectContaining({
          points: 8,
          usedPoints: 593,
          capPoints: 600,
          reason: 'activity_cap_12m',
        }),
      }),
    );
    // The cap counts activity + bonus entries of the last 365 days, held ones included.
    expect(over.tx.pointsEntry.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ['pending', 'available', 'expired'] } }),
      }),
    );
  });

  it('holds a reward whose tax ID matches another account for Marketing, without telling the customer who (D-477)', async () => {
    const h = harness({ matches: ['tax_id'] });
    const out = await h.service.onActivity(
      h.tx as never,
      ruleOf('earn_tax_profile'),
      event('customer.tax_profile_created'),
      AT,
    );
    expect(out.outcome).toBe('held');
    expect(h.loyalty.reward).not.toHaveBeenCalled();
    expect(h.created[0]).toMatchObject({
      entryType: 'earn_tax_profile',
      points: 40,
      status: 'pending',
      bahtValue: '100.00',
      meta: { reason: HELD_REASON, matches: ['tax_id'] },
    });
    expect(h.created[0]).not.toHaveProperty('availableAt');
    expect(h.tx.pointsLot.create).not.toHaveBeenCalled();
    expect(h.approvals.create).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        policyKey: REWARD_REVIEW_POLICY,
        subject: { type: 'points_entry', id: 99n, publicId: 'entry-99' },
        flags: ['duplicate_tax_id'],
        payload: expect.objectContaining({ matchedCustomerIds: ['other-customer'] }),
      }),
    );
    // The customer-visible activity names only the reward.
    expect(h.loyalty.record).toHaveBeenCalledWith(
      h.tx,
      USER.id,
      expect.anything(),
      'points.reward_held',
      { entryType: 'earn_tax_profile', points: 40 },
      expect.anything(),
    );
  });

  it('approving a held reward credits it (lot + points.issued); rejecting reverses it', async () => {
    const held = { id: 99n, userId: USER.id, points: 40, status: 'pending', entryType: 'earn_tax_profile' };
    const approved = harness({});
    approved.tx.approvalRequest.findUnique.mockResolvedValue({ subjectType: 'points_entry', subjectId: 99n });
    approved.tx.pointsEntry.findUnique.mockResolvedValue(held);
    await approved.service.onReviewOutcome(
      { ...event('approval.approved', { policyKey: REWARD_REVIEW_POLICY }), aggregateId: 'approval-5' },
      approved.tx as never,
    );
    expect(approved.tx.pointsEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'available' }) }),
    );
    expect(approved.tx.pointsLot.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ earnEntryId: 99n, points: 40, remaining: 40 }),
    });
    expect(approved.loyalty.issued).toHaveBeenCalled();

    const rejected = harness({});
    rejected.tx.approvalRequest.findUnique.mockResolvedValue({ subjectType: 'points_entry', subjectId: 99n });
    rejected.tx.pointsEntry.findUnique.mockResolvedValue(held);
    await rejected.service.onReviewOutcome(
      { ...event('approval.rejected', { policyKey: REWARD_REVIEW_POLICY }), aggregateId: 'approval-5' },
      rejected.tx as never,
    );
    expect(rejected.tx.pointsEntry.update).toHaveBeenCalledWith({
      where: { id: 99n },
      data: { status: 'reversed' },
    });
    expect(rejected.tx.pointsLot.create).not.toHaveBeenCalled();
    expect(rejected.loyalty.issued).not.toHaveBeenCalled();

    // Another policy's outcome is not ours.
    const other = harness({});
    await other.service.onReviewOutcome(
      event('approval.approved', { policyKey: 'referral_review' }),
      other.tx as never,
    );
    expect(other.tx.approvalRequest.findUnique).not.toHaveBeenCalled();
  });

  it('skips a reward worth 0 points and accounts that are not active customers', async () => {
    const zero = harness({ rewards: { brandKitBaht: '0.00' } });
    expect(
      await zero.service.onActivity(
        zero.tx as never,
        ruleOf('earn_brand_kit'),
        { ...event('brand_kit.created'), aggregateType: 'brand_kit', aggregateId: 'kit-1' },
        AT,
      ),
    ).toEqual({ outcome: 'skipped', reason: 'zero_reward' });

    const staff = harness({});
    staff.tx.user.findUnique.mockResolvedValue({ ...USER, kind: 'staff' });
    expect(
      await staff.service.onActivity(
        staff.tx as never,
        ruleOf('earn_address'),
        event('customer.address_created'),
        AT,
      ),
    ).toEqual({ outcome: 'skipped', reason: 'not_customer' });
  });

  it('signals loyalty.points_awarded with type and id only, for checklist rewards', async () => {
    const h = harness({});
    await h.service.onAwarded({
      ...event('points.issued', { entryType: 'earn_tax_profile', entryId: 'entry-99', points: 40 }),
      aggregateType: 'user',
    });
    expect(h.realtime.publish).toHaveBeenCalledWith(`user:${USER.publicId}`, {
      type: 'loyalty.points_awarded',
      id: 'entry-99',
    });
    await h.service.onAwarded(event('points.issued', { entryType: 'earn_order', entryId: 'entry-1' }));
    expect(h.realtime.publish).toHaveBeenCalledTimes(1);
  });
});

describe('P2 engagement rewards (D-490, D-491, D-493, D-495)', () => {
  it('maps every P2 reward to its trigger, setting key, once-per rule and hold', () => {
    expect(ENGAGEMENT_RULES.map((r) => [r.entryType, r.bahtKey, r.oncePer, r.hold])).toEqual([
      ['earn_review', 'reviewBaht', 'review', false],
      ['earn_review_photo', 'reviewPhotoBaht', 'review', true],
      ['earn_first_sample', 'firstSampleBaht', 'account', true],
      ['earn_survey', 'surveyBaht', 'instance', true],
      ['earn_showcase_consent', 'showcaseConsentBaht', 'account', false],
      ['earn_data_refresh', 'dataRefreshBaht', 'period', true],
    ]);
    for (const r of ENGAGEMENT_RULES) expect(REWARDS[r.bahtKey]).toMatch(/^\d+\.\d{2}$/);
    expect(ONE_OFF_ENTRY_TYPES).toEqual(
      expect.arrayContaining(['earn_first_sample', 'earn_showcase_consent']),
    );
    expect(ONE_OFF_ENTRY_TYPES).not.toContain('earn_survey');
    expect(holdApplies('earn_tax_profile')).toBe(true);
    expect(holdApplies('earn_survey')).toBe(true);
    expect(holdApplies('earn_review')).toBe(false);
    expect(holdApplies('earn_bonus')).toBe(false);
  });

  it('counts every P2 activity type and the first-order / win-back bonuses in the D-476 cap, never multipliers', () => {
    for (const t of [
      'earn_review',
      'earn_review_photo',
      'earn_first_sample',
      'earn_survey',
      'earn_showcase_consent',
      'earn_data_refresh',
      'earn_bonus',
    ] as const)
      expect(CAPPED_ENTRY_TYPES).toContain(t);
    expect(CAPPED_ENTRY_TYPES).not.toContain('earn_order');
    expect(CAPPED_BONUS_REASONS).toEqual(['first_order', 'winback']);
  });

  it('sums the cap over activity types and capped bonus reasons only (a promotion bonus is not counted)', async () => {
    const h = harness({ used: 120 });
    expect(await h.service.capUsed(h.tx as never, USER.id, AT)).toBe(120);
    const where = (
      (h.tx.pointsEntry.aggregate as Mock).mock.calls[0] as [
        {
          where: {
            OR: [{ entryType: { in: string[] } }, ...{ meta: { equals: string } }[]];
            status: { in: string[] };
          };
        },
      ]
    )[0].where;
    expect(where.OR[0].entryType.in).not.toContain('earn_bonus');
    expect(where.OR[0].entryType.in).toEqual(expect.arrayContaining(['earn_survey', 'earn_data_refresh']));
    expect(where.OR.slice(1).map((o) => (o as { meta: { equals: string } }).meta.equals)).toEqual([
      'first_order',
      'winback',
    ]);
    expect(JSON.stringify(where.OR)).not.toContain('promotion');
    expect(where.status.in).toEqual(['pending', 'available', 'expired']);
  });

  it('pays a survey once per instance (meta.surveyInstanceId), at THB 20 = 8 points', async () => {
    const h = harness({});
    h.tx.surveyInstance.findUnique.mockResolvedValue({
      publicId: 'survey-1',
      userId: USER.id,
      status: 'completed',
      template: { rewardEnabled: true },
    });
    const out = await h.service.earnSurvey(h.tx as never, 'survey-1');
    expect(out.outcome).toBe('credited');
    expect(h.loyalty.reward).toHaveBeenCalledWith(
      h.tx,
      USER.id,
      'earn_survey',
      '20.00',
      expect.objectContaining({ meta: { surveyInstanceId: 'survey-1' } }),
      expect.anything(),
      expect.any(Date),
    );
    const firstLookup = (h.tx.pointsEntry.findFirst as Mock).mock.calls[0][0];
    expect(firstLookup.where.meta).toEqual({ path: ['surveyInstanceId'], equals: 'survey-1' });

    const again = harness({ existing: { id: 1n } });
    again.tx.surveyInstance.findUnique.mockResolvedValue({
      publicId: 'survey-1',
      userId: USER.id,
      status: 'completed',
      template: { rewardEnabled: true },
    });
    expect(await again.service.earnSurvey(again.tx as never, 'survey-1')).toEqual({
      outcome: 'skipped',
      reason: 'already_earned',
    });
    // A template without a reward, or an instance that is not completed, earns nothing.
    const off = harness({});
    off.tx.surveyInstance.findUnique.mockResolvedValue({
      publicId: 'survey-2',
      userId: USER.id,
      status: 'completed',
      template: { rewardEnabled: false },
    });
    expect((await off.service.earnSurvey(off.tx as never, 'survey-2')).outcome).toBe('skipped');
  });

  it('refuses a survey reward whole over the cap with an audit note (DEC-4 with the P2 types)', async () => {
    const h = harness({ used: 595 });
    h.tx.surveyInstance.findUnique.mockResolvedValue({
      publicId: 'survey-3',
      userId: USER.id,
      status: 'completed',
      template: { rewardEnabled: true },
    });
    expect(await h.service.earnSurvey(h.tx as never, 'survey-3')).toEqual({
      outcome: 'refused_cap',
      points: 8,
      remainingPoints: 5,
    });
    expect(h.loyalty.reward).not.toHaveBeenCalled();
    expect(h.audit.record).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        action: 'loyalty.activity_reward_refused',
        data: expect.objectContaining({ entryType: 'earn_survey', reason: 'activity_cap_12m' }),
      }),
    );
  });

  it('pays the data refresh at most once per 12 months (a rejected one does not count)', async () => {
    const h = harness({});
    const out = await h.service.earnFor(h.tx as never, USER.id, 'earn_data_refresh', {}, AT);
    expect(out.outcome).toBe('credited');
    const lookup = (h.tx.pointsEntry.findFirst as Mock).mock.calls[0][0].where;
    expect(lookup).toMatchObject({ entryType: 'earn_data_refresh', status: { not: 'reversed' } });
    expect(lookup.createdAt.gt).toEqual(new Date('2025-11-04T08:00:00Z'));
    const twice = harness({ existing: { id: 3n } });
    expect(await twice.service.earnFor(twice.tx as never, USER.id, 'earn_data_refresh', {}, AT)).toEqual({
      outcome: 'skipped',
      reason: 'already_earned',
    });
  });

  it('pays the first sample once, for a paid sample only', async () => {
    const free = harness({});
    free.tx.sample.findUnique.mockResolvedValue({ customerUserId: USER.id, paidAt: null });
    expect((await free.service.onSampleDelivered(event('sample.delivered'), free.tx as never)).outcome).toBe(
      'skipped',
    );
    const paid = harness({});
    paid.tx.sample.findUnique.mockResolvedValue({ customerUserId: USER.id, paidAt: AT });
    expect((await paid.service.onSampleDelivered(event('sample.delivered'), paid.tx as never)).outcome).toBe(
      'credited',
    );
    expect(paid.loyalty.reward).toHaveBeenCalledWith(
      paid.tx,
      USER.id,
      'earn_first_sample',
      '50.00',
      expect.anything(),
      expect.anything(),
      expect.any(Date),
    );
  });

  it('holds a P2 activity reward whose phone matches another account, like P1 (D-477)', async () => {
    const h = harness({ matches: ['phone'] });
    const out = await h.service.earnFor(h.tx as never, USER.id, 'earn_data_refresh', {}, AT);
    expect(out.outcome).toBe('held');
    expect(h.approvals.create).toHaveBeenCalled();
    // A showcase reward was already decided by Marketing: no second review.
    const showcase = harness({ matches: ['phone'] });
    expect(
      (
        await showcase.service.earnFor(
          showcase.tx as never,
          USER.id,
          'earn_showcase_consent',
          { hold: false },
          AT,
        )
      ).outcome,
    ).toBe('credited');
  });

  it('writes a first-order bonus pending until the order earning is credited; once per account', async () => {
    const h = harness({});
    const pendingUntil = new Date('2026-11-20T00:00:00Z');
    (h.loyalty as unknown as { rewardPending: Mock }).rewardPending = jest.fn().mockResolvedValue({
      id: 97n,
      userId: USER.id,
      entryType: 'earn_bonus',
      status: 'pending',
      points: 120,
    });
    const out = await h.service.earnFor(
      h.tx as never,
      USER.id,
      'earn_bonus',
      { baht: '300.00', meta: { reason: 'first_order' }, links: { orderId: 5n }, pendingUntil },
      AT,
    );
    expect(out.outcome).toBe('pending');
    const again = harness({});
    again.tx.pointsEntry.findMany.mockResolvedValue([{ meta: { reason: 'first_order' } }]);
    expect(
      (
        await again.service.earnFor(
          again.tx as never,
          USER.id,
          'earn_bonus',
          { baht: '300.00', meta: { reason: 'first_order' }, pendingUntil },
          AT,
        )
      ).outcome,
    ).toBe('skipped');
  });
});
