/* eslint-disable @typescript-eslint/require-await -- async jest mocks stand in for Prisma calls */
import { CapacityDealsService } from '@modules/promotions/capacity-deals.service';
import { StoreDealsController } from '@modules/promotions/deals.controller';
import { QuoteRecoveryService } from '@modules/promotions/quote-recovery.service';

import { StoreLoyaltyController } from './loyalty.controller';
import {
  LoyaltySurfacesService,
  STORE_SURFACE_KEYS,
  storeView,
  SURFACES_ON,
} from './loyalty-surfaces.service';
import { StoreRewardsController } from './rewards.controller';
import { ROLLOUT_ALL } from './rollout';
import { TierPerksService } from './tier-perks.service';

/** D-509 surfaces: flags ∧ cohort per caller, 404 `loyalty.feature_disabled`, workers that respect the flags. */
const KEY = 'getpack:loyalty-surface';
const surfaceOf = (fn: unknown) => Reflect.getMetadata(KEY, fn as object) as string | undefined;

function service(flags: Partial<typeof SURFACES_ON>, o: { stage?: string; inCohort?: boolean } = {}) {
  const settings = {
    at: jest.fn(async (key: string) => {
      if (key === 'loyalty.surfaces') return { value: { ...SURFACES_ON, ...flags } };
      throw new Error(key);
    }),
  };
  const rollout = {
    setting: jest.fn(async () => ({ ...ROLLOUT_ALL, stage: o.stage ?? 'all' })),
    inCohort: jest.fn(async () => o.inCohort ?? true),
  };
  return new LoyaltySurfacesService({} as never, settings as never, rollout as never);
}

describe('loyalty surfaces (D-509)', () => {
  it('serves seven store flags, never capacityDeals', () => {
    expect(Object.keys(storeView(SURFACES_ON, true)).sort()).toEqual([...STORE_SURFACE_KEYS].sort());
    expect(STORE_SURFACE_KEYS).not.toContain('capacityDeals' as never);
    expect(Object.values(storeView(SURFACES_ON, false)).every((v) => v === false)).toBe(true);
  });

  it('is the setting ∧ the cohort for a customer, the setting only at stage all for a visitor', async () => {
    expect((await service({ deals: false }).effective(7n)).deals).toBe(false);
    expect((await service({}, { inCohort: false }).effective(7n)).redeem).toBe(false);
    expect((await service({}, { stage: 'percent' }).effective(null)).deals).toBe(false);
    expect((await service({}, { stage: 'all' }).effective(null)).deals).toBe(true);
  });

  it('answers loyalty.feature_disabled (404) with the surface when it is off for the caller', async () => {
    const customer = { type: 'user', audience: 'customer', userId: 7n } as never;
    await expect(service({ redeem: false }).assert(customer, 'redeem')).rejects.toMatchObject({
      code: 'loyalty.feature_disabled',
      params: { surface: 'redeem' },
    });
    await expect(service({}, { inCohort: false }).assert(customer, 'deals')).rejects.toMatchObject({
      code: 'loyalty.feature_disabled',
    });
    await expect(service({ capacityDeals: false }).assert(undefined, 'capacityDeals')).rejects.toMatchObject({
      params: { surface: 'capacityDeals' },
    });
    await expect(service({}).assert(customer, 'checklist')).resolves.toBeUndefined();
  });

  it('guards the deals, rewards and checklist endpoints; my coupons and their cancel stay open', () => {
    const deals = StoreDealsController.prototype;
    const rewards = StoreRewardsController.prototype;
    const loyalty = StoreLoyaltyController.prototype;
    expect([surfaceOf(deals.list), surfaceOf(deals.get), surfaceOf(deals.save)]).toEqual([
      'deals',
      'deals',
      'deals',
    ]);
    expect([surfaceOf(rewards.list), surfaceOf(rewards.preview), surfaceOf(rewards.redeem)]).toEqual([
      'redeem',
      'redeem',
      'redeem',
    ]);
    expect([surfaceOf(rewards.listMine), surfaceOf(rewards.cancel)]).toEqual([undefined, undefined]);
    expect(surfaceOf(loyalty.tasks)).toBe('checklist');
    expect([surfaceOf(loyalty.summary), surfaceOf(loyalty.ledger)]).toEqual([undefined, undefined]);
  });

  it('stops the workers while their surface is off (issued coupons and drafts stay)', async () => {
    const off = { enabled: jest.fn(async () => false), openFor: jest.fn(async () => false) };
    const deals = new CapacityDealsService(
      { capacityDealDraft: { findMany: jest.fn(async () => []) } } as never,
      { at: jest.fn(async () => ({ value: { enabled: true, horizonWeeks: 1 } })) } as never,
      null as never,
      null as never,
      null as never,
      null as never,
      off as never,
    );
    expect(await deals.run(new Date('2026-11-05T00:20:00Z'))).toBe(0);
    const recovery = new QuoteRecoveryService(
      { quoteRecoveryState: { findMany: jest.fn(async () => []), updateMany: jest.fn() } } as never,
      { at: jest.fn(async () => ({ value: { enabled: true, day1: 3, day2: 6 } })) } as never,
      null as never,
      null as never,
      off as never,
    );
    await expect(recovery.run(new Date('2026-11-05T03:00:00Z'))).resolves.toBe(0);
    const perks = new TierPerksService(
      null as never,
      { at: jest.fn() } as never,
      null as never,
      null as never,
      null as never,
      off as never,
    );
    expect(await perks.grantFor({} as never, 7n, 'gold', true, new Date())).toBe(0);
  });
});
