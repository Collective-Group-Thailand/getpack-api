/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { seedUatP4, UAT_P4_EMAILS } from '../../../prisma/seed/uat/uat-p4';

/**
 * A generic in-memory stand-in for the Prisma client (as the P3 seed spec): every model is a table; `where` matches on
 * plain equal fields (compound unique keys are flattened, relation filters are ignored), enough to replay the seed.
 */
function fakePrisma(seed: Record<string, Record<string, unknown>[]>) {
  const tables = new Map<string, Record<string, unknown>[]>(Object.entries(seed));
  let seq = 1000n;
  const flat = (where: Record<string, unknown> = {}): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(where)) {
      if (v instanceof Date || typeof v !== 'object' || v === null) out[k] = v;
      else if (k.includes('_')) Object.assign(out, flat(v as Record<string, unknown>));
      else if ('in' in v) out[k] = v; // operator filters are kept; relation filters are ignored
    }
    return out;
  };
  const eq = (a: unknown, b: unknown): boolean => {
    if (b && typeof b === 'object' && !(b instanceof Date) && 'in' in b)
      return (b as { in: unknown[] }).in.includes(a);
    return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
  };
  const match = (row: Record<string, unknown>, where?: Record<string, unknown>) =>
    Object.entries(flat(where)).every(([k, v]) => eq(row[k], v));
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    const rows = tables.get(name)!;
    const create = async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: (seq += 1n), publicId: `${name}-${String(seq)}`, ...data };
      rows.push(row);
      return row;
    };
    return {
      rows,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        rows.filter((r) => match(r, where)),
      findFirst: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        rows.find((r) => match(r, where)) ?? null,
      findUnique: async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) => match(r, where)) ?? null,
      count: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        rows.filter((r) => match(r, where)).length,
      create,
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
        for (const d of data) await create({ data: d });
        return { count: data.length };
      },
      upsert: async ({
        where,
        create: c,
      }: {
        where: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => rows.find((r) => match(r, where)) ?? create({ data: c }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = rows.find((r) => match(r, where))!;
        Object.assign(row, data);
        return row;
      },
    };
  };
  const tx = new Proxy(
    {},
    {
      get: (_t, name: string) => (name === 'tables' ? tables : table(name)),
    },
  );
  return { $transaction: async (fn: (t: unknown) => unknown) => fn(tx), tx };
}

describe('UAT P4 rehearsal data (seed)', () => {
  const ROLLOUT = {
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
  };
  const world = () =>
    fakePrisma({
      entity: [{ id: 1n, isDefault: true, status: 'active' }],
      setting: [
        { id: 20n, key: 'loyalty.rollout', scopeType: 'platform' },
        { id: 21n, key: 'loyalty.programme_budget', scopeType: 'platform' },
      ],
      settingVersion: [
        {
          id: 200n,
          settingId: 20n,
          versionNo: 1,
          status: 'approved',
          effectiveFrom: new Date(0),
          value: ROLLOUT,
        },
        {
          id: 210n,
          settingId: 21n,
          versionNo: 1,
          status: 'approved',
          effectiveFrom: new Date(0),
          value: { monthlyBaht: '200000.00', alertPcts: [80, 100], monthOverrides: {} },
        },
      ],
      user: [
        { id: 2n, publicId: 'marketing-user', kind: 'staff', email: 'marketing@example.invalid' },
        { id: 3n, publicId: 'p1-user', kind: 'customer', email: 'points-p1@example.invalid' },
      ],
      company: [{ id: 30n, publicId: 'company-p3', legalName: 'UAT · บริษัท ทดสอบวงเงิน จำกัด' }],
      factory: [
        { id: 40n, publicId: 'factory-b', code: 'F9001', status: 'active' },
        { id: 41n, publicId: 'factory-a', code: 'F9002', status: 'trial' },
      ],
      capacityDealDraft: [
        {
          id: 50n,
          promotionId: 60n,
          weekStart: new Date('2026-11-09'),
          productType: { code: 'corrugated', nameTh: 'กล่องลูกฟูก' },
          promotion: {
            id: 60n,
            entityId: 1n,
            name: 'UAT · ดีลคิวว่าง — กล่องลูกฟูก สัปดาห์ 2026-11-09',
            benefit: { type: 'percent', pct: '5' },
            startsAt: new Date('2026-11-05T00:00:00Z'),
            endsAt: new Date('2026-11-15T16:59:59Z'),
            visibility: 'hidden',
          },
        },
      ],
    });

  it('stages the rollout at uat with the UAT allowlists, sets the UAT budget, the offers and the company claims', async () => {
    const prisma = world();
    const first = await seedUatP4(prisma as never);
    expect(first).toMatchObject({
      uat_p4_company_members: 1,
      uat_p4_rollout_uat: 1,
      uat_p4_programme_budget: 1,
      uat_p4_cofunding_offers: 2,
    });
    const tables = (prisma.tx as unknown as { tables: Map<string, Record<string, unknown>[]> }).tables;
    const versions = tables.get('settingVersion')!;
    const rollout = versions.filter((v) => v['settingId'] === 20n).at(-1)!['value'] as Record<
      string,
      unknown
    >;
    expect(rollout).toMatchObject({ stage: 'uat', percent: 0 });
    const outside = tables.get('user')!.find((u) => u['email'] === UAT_P4_EMAILS.outside)!;
    expect(rollout['allowlistUserIds']).not.toContain(outside['publicId']);
    expect(rollout['allowlistUserIds']).toContain('p1-user');
    expect(rollout['allowlistCompanyIds']).toEqual(expect.arrayContaining(['company-p3']));
    const budget = versions.filter((v) => v['settingId'] === 21n).at(-1)!['value'];
    expect(budget).toMatchObject({ monthlyBaht: '30000.00', alertPcts: [80, 100] });
    const offers = tables.get('cofundingOffer')!;
    expect(offers.map((o) => [o['factoryId'], o['status'] ?? 'proposed', o['sharePct']])).toEqual([
      [40n, 'accepted', '40.00'],
      [41n, 'proposed', '30.00'],
    ]);
    expect(offers[0]).toMatchObject({ capAmount: '2000.00' });
    const stamped = tables.get('pointsEntry')!.filter((e) => e['companyTaxId'] === '0999999999401');
    expect(stamped.map((e) => e['entryType']).sort()).toEqual(['earn_brand_kit', 'earn_tax_profile']);
    expect(tables.get('company')!.find((c) => c['taxId'] === '0999999999401')).toMatchObject({
      status: 'active',
    });
    expect(offers[0]!['termsSnapshot']).toMatchObject({ productTypeName: 'กล่องลูกฟูก', discountPct: '5' });
  });

  it('is idempotent: a second run adds nothing', async () => {
    const prisma = world();
    await seedUatP4(prisma as never);
    expect(await seedUatP4(prisma as never)).toEqual({});
  });
});
