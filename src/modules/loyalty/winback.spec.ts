import { endOfBangkokDayAfter, LoyaltyLifecycleService } from './lifecycle.service';
import { winbackEligible } from './reorder-prediction';

const DAY = 86_400_000;
const NOW = new Date('2026-11-04T03:30:00Z');
const days = (n: number) => new Date(NOW.getTime() - n * DAY);
const base = {
  lastOrderAt: days(91),
  lastWinbackAt: null,
  canReceiveMarketing: true,
  inactiveDays: 90,
  minDaysBetween: 180,
  now: NOW,
};

describe('win-back eligibility (D-493)', () => {
  it('needs more than 90 days since the last placed order', () => {
    expect(winbackEligible(base)).toBe(true);
    expect(winbackEligible({ ...base, lastOrderAt: days(90) })).toBe(false);
    expect(winbackEligible({ ...base, lastOrderAt: days(30) })).toBe(false);
    expect(winbackEligible({ ...base, lastOrderAt: null })).toBe(false);
  });

  it('is at most once per 180 days', () => {
    expect(winbackEligible({ ...base, lastWinbackAt: days(179) })).toBe(false);
    expect(winbackEligible({ ...base, lastWinbackAt: days(180) })).toBe(true);
    expect(winbackEligible({ ...base, lastWinbackAt: days(400) })).toBe(true);
  });

  it('needs marketing consent on e-mail or LINE (no silent lots)', () => {
    expect(winbackEligible({ ...base, canReceiveMarketing: false })).toBe(false);
  });

  it('expires at the end of the Bangkok day 30 days later', () => {
    // 2026-11-04 10:30 Bangkok + 30 days → 2026-12-04 23:59:59 Bangkok.
    expect(endOfBangkokDayAfter(NOW, 30).toISOString()).toBe('2026-12-04T16:59:59.000Z');
  });
});

describe('LoyaltyLifecycleService.winback', () => {
  function harness(outcome: unknown, consent = true) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      pointsEntry: { findFirst: jest.fn().mockResolvedValue(null) },
      notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
      consentRecord: { findFirst: jest.fn().mockResolvedValue({ granted: consent }) },
      user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ publicId: 'customer-1' }) },
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ user_id: 7n, last_at: days(120), last_id: 'order-1' }]),
      withTx: (fn: (t: unknown) => unknown) => fn(tx),
    };
    const settings = {
      at: jest.fn().mockResolvedValue({
        value: {
          firstOrderBaht: '300.00',
          winback: {
            enabled: true,
            bonusBaht: '100.00',
            inactiveDays: 90,
            expiryDays: 30,
            minDaysBetween: 180,
          },
        },
        versionId: 1n,
      }),
    };
    const rewards = { earnFor: jest.fn().mockResolvedValue(outcome) };
    const events = { record: jest.fn().mockResolvedValue({ id: 'e' }) };
    const service = new LoyaltyLifecycleService(
      prisma as never,
      settings as never,
      rewards as never,
      events as never,
      {} as never,
      {} as never,
    );
    return { service, rewards, events };
  }

  it('grants a 40-point lot (THB 100) expiring in 30 days with its notification, cycle = the last order', async () => {
    const h = harness({ outcome: 'credited', entry: { publicId: 'entry-1', points: 40 } });
    expect(await h.service.winback(NOW)).toBe(1);
    expect(h.rewards.earnFor).toHaveBeenCalledWith(
      expect.anything(),
      7n,
      'earn_bonus',
      {
        baht: '100.00',
        meta: { reason: 'winback', cycle: 'order-1' },
        expiresAt: new Date('2026-12-04T16:59:59.000Z'),
      },
      NOW,
    );
    expect(h.events.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'loyalty.winback_bonus',
        payload: expect.objectContaining({ customerId: 'customer-1', points: 40 }),
      }),
      expect.anything(),
    );
  });

  it('sends nothing when the D-476 cap refuses the lot', async () => {
    const h = harness({ outcome: 'refused_cap', points: 40, remainingPoints: 10 });
    expect(await h.service.winback(NOW)).toBe(0);
    expect(h.events.record).not.toHaveBeenCalled();
  });

  it('gives nothing to a customer without marketing consent', async () => {
    const h = harness({ outcome: 'credited', entry: { publicId: 'entry-1', points: 40 } }, false);
    expect(await h.service.winback(NOW)).toBe(0);
    expect(h.rewards.earnFor).not.toHaveBeenCalled();
  });
});
