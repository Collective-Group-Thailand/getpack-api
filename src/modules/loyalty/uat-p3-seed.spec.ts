/* eslint-disable @typescript-eslint/require-await -- the in-memory Prisma stand-in mirrors the async client */
import { seedUatP3, UAT_REWARD_ITEMS } from '../../../prisma/seed/uat/uat-p3';
import { assertPromotionShape } from '../promotions/promotion-schemas';
import { itemErrors, type RewardConstraints } from './rewards';

/**
 * A generic in-memory stand-in for the Prisma client: every model is a table; `where` matches on plain equal fields
 * (compound unique keys are flattened, relation filters are ignored), enough to replay the seed twice.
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

describe('UAT P3 rehearsal data (seed)', () => {
  it('has the 8 contract items, each valid as an item and as the benefit v2 of its promotion', () => {
    expect(UAT_REWARD_ITEMS.map((i) => [i.code, i.costPoints])).toEqual([
      ['cash_off_50', 20],
      ['cash_off_100', 40],
      ['cash_off_250', 100],
      ['free_shipping', 60],
      ['free_sample', 80],
      ['free_rush', 120],
      ['print_upgrade', 100],
      ['artwork_round', 40],
    ]);
    for (const item of UAT_REWARD_ITEMS) {
      const errors = itemErrors({
        kind: item.kind,
        value: item.value,
        constraints: item.constraints as RewardConstraints,
        costPoints: item.costPoints,
        validityDays: 90,
        activeFrom: new Date(),
        activeTo: null,
      });
      expect({ code: item.code, errors }).toEqual({ code: item.code, errors: [] });
      expect(() => assertPromotionShape({}, item.value, { benefitVersion: 2 })).not.toThrow();
      expect(JSON.stringify(item)).not.toMatch(/factory|โรงงาน|capacity/i);
    }
  });

  it('is idempotent: a second run adds nothing', async () => {
    const prisma = fakePrisma({
      entity: [{ id: 1n, isDefault: true, status: 'active' }],
      productType: [{ id: 5n, code: 'corrugated', nameTh: 'กล่องกระดาษลูกฟูก', nameEn: 'Corrugated box' }],
      setting: [{ id: 9n, key: 'b2b.credit_tier_uplift', scopeType: 'platform' }],
      settingVersion: [
        {
          id: 90n,
          settingId: 9n,
          versionNo: 1,
          status: 'approved',
          effectiveFrom: new Date(0),
          value: { enabled: false },
        },
      ],
    });
    const first = await seedUatP3(prisma as never);
    expect(first).toMatchObject({
      uat_p3_reward_items: 8,
      uat_p3_platinum_customers: 1,
      uat_p3_uplift_companies: 1,
      uat_p3_uplift_enabled: 1,
      uat_p3_admin_campaigns: 1,
      uat_p3_capacity_deals: 1,
    });
    expect(await seedUatP3(prisma as never)).toEqual({});
    const tables = (prisma.tx as unknown as { tables: Map<string, Record<string, unknown>[]> }).tables;
    // Every promotion is hidden; the capacity deal is a draft (no discount applies before approval).
    expect(tables.get('promotion')!.every((p) => p['visibility'] === 'hidden')).toBe(true);
    expect(tables.get('promotion')!.find((p) => p['origin'] === 'capacity_deal')).toMatchObject({
      status: 'draft',
    });
    expect(tables.get('settingVersion')!.at(-1)).toMatchObject({
      value: expect.objectContaining({ enabled: true }),
    });
  });
});
