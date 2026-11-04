/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { upliftDecision, upliftPlan, type UpliftSetting } from './credit-uplift';
import { CreditUpliftService } from './credit-uplift.service';

const SETTING: UpliftSetting = {
  enabled: true,
  factors: { gold: '1.50', platinum: '2.00' },
  capAmount: '1000000.00',
};

describe('credit-limit tier uplift (D-485, D-501)', () => {
  it('raises the base ×1.5 for Gold and ×2 for Platinum', () => {
    expect(upliftPlan('200000.00', 'gold', SETTING)).toEqual({
      factor: '1.50',
      target: '300000.00',
      auto: '300000.00',
      capped: false,
      aboveCapTarget: null,
    });
    expect(upliftPlan('200000.00', 'platinum', SETTING).auto).toBe('400000.00');
    // Other tiers: factor 1 — back to (never below) the base.
    expect(upliftPlan('200000.00', 'silver', SETTING)).toMatchObject({ factor: '1.00', auto: '200000.00' });
    expect(upliftPlan('200000.00', 'member', SETTING).auto).toBe('200000.00');
  });

  it('caps the automatic amount at THB 1,000,000 and carries the full target for Finance', () => {
    expect(upliftPlan('600000.00', 'platinum', SETTING)).toEqual({
      factor: '2.00',
      target: '1200000.00',
      auto: '1000000.00',
      capped: true,
      aboveCapTarget: '1200000.00',
    });
    expect(upliftPlan('500000.00', 'platinum', SETTING)).toMatchObject({ auto: '1000000.00', capped: false });
  });

  it('does nothing automatic when the base is at or above the cap', () => {
    expect(upliftPlan('1000000.00', 'platinum', SETTING)).toMatchObject({ auto: null, aboveCapTarget: null });
    expect(upliftPlan('1500000.00', 'gold', SETTING).auto).toBeNull();
  });

  it('writes a version only in auto mode, when enabled, and when the amount changes', () => {
    const plan = upliftPlan('200000.00', 'gold', SETTING);
    expect(upliftDecision({ mode: 'auto', enabled: true, plan, inForce: '200000.00' })).toBe('300000.00');
    expect(upliftDecision({ mode: 'auto', enabled: true, plan, inForce: '300000.00' })).toBeNull();
    expect(upliftDecision({ mode: 'frozen', enabled: true, plan, inForce: '200000.00' })).toBeNull();
    expect(upliftDecision({ mode: 'off', enabled: true, plan, inForce: '200000.00' })).toBeNull();
    expect(upliftDecision({ mode: 'auto', enabled: false, plan, inForce: '200000.00' })).toBeNull();
  });

  it('brings a downgraded company back to its base, never below', () => {
    const plan = upliftPlan('200000.00', 'silver', SETTING);
    expect(upliftDecision({ mode: 'auto', enabled: true, plan, inForce: '300000.00' })).toBe('200000.00');
  });

  it('routes the amount above the cap to an approval request, never automatic', () => {
    const plan = upliftPlan('800000.00', 'platinum', SETTING);
    expect(plan.auto).toBe('1000000.00');
    expect(plan.aboveCapTarget).toBe('1600000.00');
    expect(upliftDecision({ mode: 'auto', enabled: true, plan, inForce: '800000.00' })).toBe('1000000.00');
  });
});

describe('CreditUpliftService (D-501)', () => {
  const dec = (v: string) => ({ toString: () => v, toFixed: () => v });
  function harness(opts: { mode?: string; spend?: string; base?: string; enabled?: boolean } = {}) {
    const created: Record<string, unknown>[] = [];
    const recorded: { type: string; data: Record<string, unknown> }[] = [];
    const base = {
      id: 5n,
      versionNo: 1,
      limitAmount: dec(opts.base ?? '600000.00'),
      termDays: 30,
      eligibilityBasis: 'paid_orders',
      customTerm: false,
    };
    const tx = {
      companyCreditLimit: {
        findUniqueOrThrow: async () => ({
          id: 1n,
          companyId: 9n,
          upliftMode: opts.mode ?? 'auto',
          company: { publicId: 'c', legalName: 'บริษัท ตัวอย่าง จำกัด' },
        }),
        findMany: async () => [{ id: 1n }],
      },
      companyCreditLimitVersion: {
        findFirst: async ({ orderBy }: { orderBy: unknown }) => (Array.isArray(orderBy) ? base : base),
        create: async ({ data }: { data: Record<string, unknown> }) => {
          created.push(data);
          return { publicId: 'v2', ...data };
        },
      },
      $queryRaw: async () => [{ spend: opts.spend ?? '612400.00' }],
    };
    const settings = {
      at: async (key: string) => ({
        value:
          key === 'loyalty.tiers'
            ? [
                { tier: 'member', minSpend12m: '0.00', multiplier: '1' },
                { tier: 'gold', minSpend12m: '200000.00', multiplier: '1.5' },
                { tier: 'platinum', minSpend12m: '500000.00', multiplier: '2' },
              ]
            : { ...SETTING, enabled: opts.enabled ?? true },
      }),
    };
    const companies = {
      record: async (_tx: unknown, _c: unknown, type: string, data: Record<string, unknown>) =>
        void recorded.push({ type, data }),
    };
    const audit = { record: async () => undefined };
    const prisma = { ...tx, withTx: (fn: (t: unknown) => unknown) => fn(tx) };
    const s = new CreditUpliftService(prisma as never, settings as never, companies as never, audit as never);
    return { s, tx, created, recorded };
  }

  it('writes a capped tier_uplift version and tells Finance the above-cap target', async () => {
    const h = harness();
    expect(await h.s.applyOne(h.tx as never, 1n, { ...SETTING }, new Date('2026-11-05T03:10:00+07:00'))).toBe(
      true,
    );
    expect(h.created[0]).toMatchObject({
      origin: 'tier_uplift',
      status: 'approved',
      limitAmount: '1000000.00',
      baseVersionId: 5n,
      upliftFactor: '2.00',
      companyTier: 'platinum',
      aboveCapTarget: '1200000.00',
      termDays: 30,
    });
    expect(h.recorded.map((r) => r.type)).toEqual([
      'company.credit_limit_uplifted',
      'credit_limit.tier_uplift',
    ]);
    expect(h.recorded[1]!.data).toMatchObject({
      newLimit: '1000000.00',
      capped: true,
      aboveCapTarget: '1200000.00',
    });
  });

  it('writes nothing when frozen, and the job does nothing while the setting is disabled', async () => {
    const frozen = harness({ mode: 'frozen' });
    expect(await frozen.s.applyOne(frozen.tx as never, 1n, { ...SETTING }, new Date())).toBe(false);
    const off = harness({ enabled: false });
    expect(await off.s.run(new Date())).toBe(0);
    expect(off.created).toEqual([]);
  });

  it('refuses a mode change without a reason of 10 characters', async () => {
    const h = harness();
    await expect(h.s.setMode({ userId: 1n } as never, 'c', 'frozen', 'สั้น')).rejects.toMatchObject({
      code: 'validation.failed',
    });
  });
});
