/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { type ActivityRewards, buildChecklist } from './activity-rewards';
import { ActivityRewardsService } from './activity-rewards.service';
import { COMPANY_ONE_OFF_TYPES, companyClaim, CompanyClaimsService, companyScoped } from './company-claims';

/** D-508 first-time rewards once per verified company: the rule, the check, the stamp and the checklist row. */
const REWARDS = {
  signupBaht: '50.00',
  identityLinkBaht: '20.00',
  phoneVerifiedBaht: '20.00',
  profileCompletedBaht: '50.00',
  taxProfileBaht: '50.00',
  addressBaht: '20.00',
  brandKitBaht: '50.00',
  firstDesignBaht: '20.00',
  teamInviteBaht: '50.00',
  packagingProfileBaht: '100.00',
  lineOaFriendBaht: '20.00',
  reviewBaht: '25.00',
} as ActivityRewards;
const MEMBER_B = { id: 8n, publicId: 'member-b', kind: 'customer', status: 'active', anonymisedAt: null };
const COMPANY = { id: 3n, publicId: 'company-3', taxId: '0105555000003' };

function db(o: { companies?: (typeof COMPANY)[]; hit?: Record<string, unknown> | null } = {}) {
  const sql: string[] = [];
  return {
    sql,
    companyMember: {
      findMany: jest.fn(async () => (o.companies ?? [COMPANY]).map((company) => ({ company }))),
    },
    $queryRaw: jest.fn(async (q: { strings?: string[]; sql?: string }) => {
      sql.push(q.sql ?? (q.strings ?? []).join('?'));
      return o.hit ? [o.hit] : [];
    }),
  };
}

describe('company one-off rewards (D-508)', () => {
  it('scopes the 14 one-off types and the first-order bonus, nothing else', () => {
    expect(COMPANY_ONE_OFF_TYPES).toHaveLength(14);
    for (const t of COMPANY_ONE_OFF_TYPES) expect(companyScoped(t)).toBe(true);
    expect(companyScoped('earn_bonus', { reason: 'first_order' })).toBe(true);
    expect(companyScoped('earn_bonus', { reason: 'winback' })).toBe(false);
    for (const t of ['earn_order', 'earn_review', 'earn_survey', 'earn_data_refresh', 'earn_referral'])
      expect(companyScoped(t)).toBe(false);
  });

  it('skips a second member of a verified company (company_claimed), stamps the first', async () => {
    const claimed = db({ hit: { company_tax_id: COMPANY.taxId, company_id: null } });
    expect(await companyClaim(claimed as never, 8n, 'earn_tax_profile')).toEqual({
      claimed: true,
      companyPublicId: 'company-3',
    });
    // The check never counts a reversed (rejected held) entry, so a rejection frees the company.
    expect(claimed.sql[0]).toMatch(/status <> 'reversed'/);
    const first = db();
    expect(await companyClaim(first as never, 7n, 'earn_tax_profile')).toEqual({
      claimed: false,
      stamp: { companyId: 3n, companyTaxId: '0105555000003' },
    });
    // The first-order bonus is checked by its reason.
    const bonus = db();
    await companyClaim(bonus as never, 7n, 'earn_bonus', { reason: 'first_order' });
    expect(bonus.sql[0]).toMatch(/first_order/);
  });

  it('keeps per-account behaviour without a verified company, and for rewards that are not one-off', async () => {
    const none = db({ companies: [] });
    expect(await companyClaim(none as never, 7n, 'earn_tax_profile')).toEqual({
      claimed: false,
      stamp: null,
    });
    const review = db();
    expect(await companyClaim(review as never, 7n, 'earn_review')).toEqual({ claimed: false, stamp: null });
    expect(review.companyMember.findMany).not.toHaveBeenCalled();
  });

  it('audits the skip without naming the other user', async () => {
    const audit = { record: jest.fn(async () => undefined) };
    const s = new CompanyClaimsService(audit as never);
    const r = await s.check(
      db({ hit: { company_tax_id: COMPANY.taxId, company_id: null } }) as never,
      MEMBER_B,
      'earn_brand_kit',
    );
    expect(r).toEqual({ skip: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'loyalty.reward_skipped_company',
        resourcePublicId: 'member-b',
        data: {
          entryType: 'earn_brand_kit',
          provider: null,
          companyId: 'company-3',
          reason: 'company_claimed',
        },
      }),
    );
  });

  it('writes nothing for a claimed reward and stamps the company on a first one', async () => {
    const reward = jest.fn(
      async (_t: unknown, _u: bigint, entryType: string, baht: string, links: unknown) => ({
        id: 1n,
        entryType,
        baht,
        links,
      }),
    );
    const tx = {
      pointsEntry: {
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({ _sum: { points: 0 } })),
        findMany: jest.fn(async () => []),
      },
      $queryRaw: jest.fn(async () => []),
    };
    const settings = {
      at: jest.fn(
        async (key: string) =>
          ({
            'loyalty.activity_rewards': { value: REWARDS, versionId: 1n },
            'loyalty.point_value': { value: '2.50', versionId: 2n },
            'loyalty.activity_cap': { value: { bahtPer12m: '1500.00' }, versionId: 3n },
          })[key],
      ),
    };
    const claims = { check: jest.fn(async () => ({ skip: true })) };
    const s = new ActivityRewardsService(
      {} as never,
      { reward } as never,
      settings as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => 'x' } as never,
      undefined,
      claims as never,
    );
    expect(await s.earn(tx as never, MEMBER_B as never, 'earn_tax_profile', null)).toEqual({
      outcome: 'skipped',
      reason: 'company_claimed',
    });
    expect(reward).not.toHaveBeenCalled();
    claims.check.mockResolvedValueOnce({
      skip: false,
      stamp: { companyId: 3n, companyTaxId: COMPANY.taxId },
    } as never);
    await s.earn(tx as never, MEMBER_B as never, 'earn_brand_kit', null);
    expect(reward.mock.calls[0]![4]).toMatchObject({
      company: { companyId: 3n, companyTaxId: COMPANY.taxId },
    });
  });

  it('shows claimed tasks as claimed_by_company, after todo, out of remainingPoints, naming no one', () => {
    const list = buildChecklist({
      rewards: REWARDS,
      pointValue: '2.50',
      entries: [],
      capPoints: 600,
      capUsedPoints: 0,
      lineOaConfigured: true,
      claimedByCompany: new Set(['tax_profile', 'brand_kit']),
    });
    const claimed = list.tasks.filter((t) => t.status === 'claimed_by_company');
    expect(claimed.map((t) => t.code).sort()).toEqual(['brand_kit', 'tax_profile']);
    const firstClaimed = list.tasks.findIndex((t) => t.status === 'claimed_by_company');
    expect(list.tasks.slice(firstClaimed).every((t) => t.status !== 'todo')).toBe(true);
    const todo = list.tasks.filter((t) => t.status === 'todo').reduce((a, t) => a + t.points, 0);
    expect(list.remainingPoints).toBe(Math.min(todo, 600));
    expect(claimed.every((t) => !t.recommended && t.doneAt === null)).toBe(true);
    expect(Object.keys(claimed[0]!).sort()).toEqual(
      ['code', 'doneAt', 'heldReason', 'nextDueAt', 'points', 'recommended', 'status'].sort(),
    );
  });
});
