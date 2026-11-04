/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { LOYALTY_TIERS_P3, TIER_PERKS_P3 } from '../../../prisma/seed/data/settings';
import { tierFor, type TierRule } from './points-math';
import { bangkokQuarter } from './rewards';
import {
  hasPrioritySupport,
  hasProductionSlot,
  perksOfTier,
  perksToGrant,
  type TierPerksSetting,
} from './tier-perks';
import { TierPerksService } from './tier-perks.service';

const SETTING = TIER_PERKS_P3 as unknown as TierPerksSetting;
const NOW = new Date('2026-11-04T03:00:00Z');

describe('Platinum and tier perks (D-478, D-500)', () => {
  it('reaches Platinum at THB 500,000 in 12 months with ×2', () => {
    expect(tierFor('499999.99', LOYALTY_TIERS_P3 as TierRule[]).tier).toBe('gold');
    expect(tierFor('500000.00', LOYALTY_TIERS_P3 as TierRule[])).toMatchObject({
      tier: 'platinum',
      multiplier: '2',
    });
  });

  it('lists the perks of each tier from the setting', () => {
    expect(perksOfTier(SETTING, 'member')).toEqual([]);
    expect(perksOfTier(SETTING, 'silver').map((p) => p.code)).toEqual(['quarterly_free_shipping']);
    expect(perksOfTier(SETTING, 'gold').map((p) => p.code)).toEqual([
      'free_shipping_every_order',
      'priority_support',
    ]);
    expect(perksOfTier(SETTING, 'platinum').map((p) => p.code)).toEqual([
      'free_shipping_every_order',
      'priority_support',
      'priority_production_slot',
      'quarterly_free_rush',
    ]);
    expect([hasPrioritySupport(SETTING, 'silver'), hasPrioritySupport(SETTING, 'gold')]).toEqual([
      false,
      true,
    ]);
    expect([hasProductionSlot(SETTING, 'gold'), hasProductionSlot(SETTING, 'platinum')]).toEqual([
      false,
      true,
    ]);
  });

  it('grants what is missing, and on an upgrade only when grantOnUpgrade', () => {
    expect(
      perksToGrant({ setting: SETTING, tier: 'platinum', changedThisRun: false, alreadyGranted: new Set() }),
    ).toEqual([{ code: 'quarterly_free_rush', item: 'free_rush', qty: 1 }]);
    expect(
      perksToGrant({
        setting: SETTING,
        tier: 'platinum',
        changedThisRun: false,
        alreadyGranted: new Set(['quarterly_free_rush']),
      }),
    ).toEqual([]);
    expect(
      perksToGrant({
        setting: { ...SETTING, grantOnUpgrade: false },
        tier: 'silver',
        changedThisRun: true,
        alreadyGranted: new Set(),
      }),
    ).toEqual([]);
    expect(
      perksToGrant({ setting: SETTING, tier: 'silver', changedThisRun: true, alreadyGranted: new Set() }),
    ).toHaveLength(1);
  });
});

describe('TierPerksService.grantFor (D-500)', () => {
  function harness() {
    const grants: {
      id: bigint;
      userId: bigint;
      tier: string;
      period: string;
      perkCode: string;
      redemptionId: bigint | null;
    }[] = [];
    const issued: {
      item: string;
      source: string;
      pointsSpent: number;
      perkPeriod: string;
      expiresAt: Date;
    }[] = [];
    let seq = 0n;
    const tx = {
      tierPerkGrant: {
        findMany: jest.fn(async ({ where }: { where: { userId: bigint; tier: string; period: string } }) =>
          grants.filter(
            (g) => g.userId === where.userId && g.tier === where.tier && g.period === where.period,
          ),
        ),
        createMany: jest.fn(
          async ({
            data,
          }: {
            data: { userId: bigint; tier: string; period: string; perkCode: string }[];
          }) => {
            let count = 0;
            for (const d of data) {
              if (
                grants.some(
                  (g) =>
                    g.userId === d.userId &&
                    g.tier === d.tier &&
                    g.period === d.period &&
                    g.perkCode === d.perkCode,
                )
              )
                continue;
              grants.push({ ...d, id: (seq += 1n), redemptionId: null });
              count += 1;
            }
            return { count };
          },
        ),
        findUniqueOrThrow: jest.fn(
          async ({ where }: { where: { userId_tier_period_perkCode: { perkCode: string; tier: string } } }) =>
            grants.find(
              (g) =>
                g.perkCode === where.userId_tier_period_perkCode.perkCode &&
                g.tier === where.userId_tier_period_perkCode.tier,
            )!,
        ),
        update: jest.fn(
          async ({ where, data }: { where: { id: bigint }; data: { redemptionId: bigint } }) => {
            grants.find((g) => g.id === where.id)!.redemptionId = data.redemptionId;
          },
        ),
      },
      rewardCatalogItem: {
        findUnique: jest.fn(async ({ where }: { where: { code: string } }) =>
          ['free_shipping', 'free_rush'].includes(where.code)
            ? { id: 1n, code: where.code, promotionId: 9n }
            : null,
        ),
      },
      user: { findUniqueOrThrow: jest.fn(async () => ({ publicId: 'u' })) },
    };
    const rewards = {
      issueCoupon: jest.fn(
        async (
          _tx: unknown,
          input: {
            item: { code: string };
            source: string;
            pointsSpent: number;
            perkPeriod: string;
            expiresAt: Date;
          },
        ) => {
          issued.push({
            item: input.item.code,
            source: input.source,
            pointsSpent: input.pointsSpent,
            perkPeriod: input.perkPeriod,
            expiresAt: input.expiresAt,
          });
          return { id: (seq += 1n), publicId: `r${String(seq)}` };
        },
      ),
    };
    const events = { record: jest.fn() };
    const settings = { at: jest.fn(async () => ({ value: SETTING, versionId: 1n })) };
    const s = new TierPerksService(
      null as never,
      settings as never,
      rewards as never,
      events as never,
      { publish: jest.fn() } as never,
    );
    return { s, tx, grants, issued, events };
  }

  it('grants once per user × tier × quarter × perk; a re-run is a no-op', async () => {
    const h = harness();
    expect(await h.s.grantFor(h.tx as never, 7n, 'platinum', false, NOW)).toBe(1);
    expect(await h.s.grantFor(h.tx as never, 7n, 'platinum', false, NOW)).toBe(0);
    expect(h.grants).toEqual([
      expect.objectContaining({ tier: 'platinum', period: '2026-Q4', perkCode: 'quarterly_free_rush' }),
    ]);
    expect(h.issued).toEqual([
      {
        item: 'free_rush',
        source: 'tier_perk',
        pointsSpent: 0,
        perkPeriod: '2026-Q4',
        expiresAt: new Date('2026-12-31T16:59:59.000Z'),
      },
    ]);
    expect(h.events.record).toHaveBeenCalledTimes(1);
  });

  it('grants the new tier on an upgrade mid-quarter and again next quarter', async () => {
    const h = harness();
    await h.s.grantFor(h.tx as never, 7n, 'silver', false, NOW);
    await h.s.grantFor(h.tx as never, 7n, 'platinum', true, NOW);
    expect(h.grants.map((g) => `${g.tier}:${g.perkCode}`)).toEqual([
      'silver:quarterly_free_shipping',
      'platinum:quarterly_free_rush',
    ]);
    const nextQuarter = new Date('2027-01-02T03:00:00Z');
    expect(bangkokQuarter(nextQuarter)).toBe('2027-Q1');
    await h.s.grantFor(h.tx as never, 7n, 'platinum', false, nextQuarter);
    expect(h.grants).toHaveLength(3);
  });

  it('keeps coupons on a downgrade: nothing is revoked, the lower tier is granted its own perk', async () => {
    const h = harness();
    await h.s.grantFor(h.tx as never, 7n, 'platinum', false, NOW);
    await h.s.grantFor(h.tx as never, 7n, 'silver', true, NOW);
    expect(h.grants.map((g) => g.tier)).toEqual(['platinum', 'silver']);
    expect(h.grants.every((g) => g.redemptionId !== null)).toBe(true);
    expect(
      Object.getOwnPropertyNames(TierPerksService.prototype).filter((m) => /revoke|cancel/i.test(m)),
    ).toEqual([]);
  });
});
