import { type LedgerMovement, LIABILITY_AT_SQL, liabilityMomentOf } from '@modules/loyalty/points-liability';

import { POINTS_LIABILITY_REPORT } from './operations.reports';

/** A month's roll-forward over in-memory entries, with the report's counting rule (`liabilityMomentOf`). */
function rollForward(entries: (LedgerMovement & { points: number })[], start: Date, end: Date) {
  const before = (until: Date) =>
    entries.filter((e) => {
      const at = liabilityMomentOf(e);
      return at !== null && at < until;
    });
  const sum = (list: { points: number }[]) => list.reduce((a, e) => a + e.points, 0);
  const inMonth = entries.filter((e) => {
    const at = liabilityMomentOf(e);
    return at !== null && at >= start && at < end;
  });
  return {
    opening: sum(before(start)),
    earned: sum(inMonth.filter((e) => e.entryType.startsWith('earn'))),
    closing: sum(before(end)),
  };
}

const OCT = new Date('2026-09-30T17:00:00Z');
const NOV = new Date('2026-10-31T17:00:00Z');
const at = (iso: string) => new Date(iso);

describe('points liability roll-forward (D-488)', () => {
  it('counts an activity reward credited at once (no available_at) in earned and closing', () => {
    const reward = {
      entryType: 'earn_packaging_profile',
      status: 'available' as const,
      availableAt: null,
      createdAt: at('2026-10-10T03:00:00Z'),
      points: 40,
    };
    expect(liabilityMomentOf(reward)).toEqual(reward.createdAt);
    expect(rollForward([reward], OCT, NOV)).toEqual({ opening: 0, earned: 40, closing: 40 });
  });

  it('keeps order earnings at their credit date and leaves pending ones out', () => {
    const credited = {
      entryType: 'earn_order',
      status: 'available' as const,
      availableAt: at('2026-10-20T03:00:00Z'),
      createdAt: at('2026-10-05T03:00:00Z'),
      points: 25,
    };
    const pending = { ...credited, status: 'pending' as const, points: 99 };
    expect(rollForward([credited, pending], OCT, NOV)).toEqual({ opening: 0, earned: 25, closing: 25 });
  });

  it('never counts a held reward Marketing rejected or a first-order bonus cancelled before credit', () => {
    const rejected = {
      entryType: 'earn_tax_profile',
      status: 'reversed' as const,
      availableAt: null,
      createdAt: at('2026-10-10T03:00:00Z'),
      points: 40,
    };
    const bonus = {
      entryType: 'earn_bonus',
      status: 'reversed' as const,
      availableAt: at('2026-10-25T03:00:00Z'),
      createdAt: at('2026-10-10T03:00:00Z'),
      points: 120,
    };
    expect(liabilityMomentOf(rejected)).toBeNull();
    expect(liabilityMomentOf(bonus)).toBeNull();
    expect(rollForward([rejected, bonus], OCT, NOV)).toEqual({ opening: 0, earned: 0, closing: 0 });
  });

  it('nets a fully reversed order earning against its refund reversal', () => {
    const earn = {
      entryType: 'earn_order',
      status: 'reversed' as const,
      availableAt: at('2026-10-20T03:00:00Z'),
      createdAt: at('2026-10-05T03:00:00Z'),
      points: 10,
    };
    const reversal = {
      entryType: 'reversal_claim_refund',
      status: 'available' as const,
      availableAt: null,
      createdAt: at('2026-10-12T03:00:00Z'),
      points: -10,
    };
    expect(rollForward([earn, reversal], OCT, NOV).closing).toBe(0);
  });

  it('is the rule the report SQL uses (coalesce(available_at, created_at), pending and rejected left out)', () => {
    const sql = LIABILITY_AT_SQL.sql.replace(/\s+/g, ' ');
    expect(sql).toContain("WHEN status IN ('available', 'expired') THEN COALESCE(available_at, created_at)");
    expect(sql).toContain("WHEN status = 'reversed' AND entry_type = 'earn_order'");
    expect(sql).toContain('ELSE NULL END');
    expect(POINTS_LIABILITY_REPORT.decisions).toContain('D-488');
  });
});
