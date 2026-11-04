import { predictStockOut, reminderSkip } from './reorder-prediction';

const RULES = { minOrders: 2, floorDays: 30, remindDaysBefore: 14 };

describe('reorder prediction (D-492)', () => {
  it('worked case: 1,000 then 1,000 after 40 days, last 1,500 → 25 pieces a day → 60 days', () => {
    const p = predictStockOut(
      [
        { orderedOn: '2026-06-01', quantity: 1000 },
        { orderedOn: '2026-07-11', quantity: 1000 },
        { orderedOn: '2026-08-20', quantity: 1500 },
      ],
      RULES,
    );
    expect(p).toEqual({
      orderCount: 3,
      avgDailyUsage: '25.0000',
      coverDays: 60,
      predictedStockOutOn: '2026-10-19',
      remindOn: '2026-10-05',
    });
  });

  it('never predicts fewer than the 30-day floor', () => {
    // 3,000 in 10 days = 300 a day; last 1,000 → 3 days → floor 30.
    const p = predictStockOut(
      [
        { orderedOn: '2026-10-01', quantity: 3000 },
        { orderedOn: '2026-10-11', quantity: 1000 },
      ],
      RULES,
    )!;
    expect(p.coverDays).toBe(30);
    expect(p.predictedStockOutOn).toBe('2026-11-10');
    expect(p.remindOn).toBe('2026-10-27');
  });

  it('gives nothing with only one order or below minOrders', () => {
    expect(predictStockOut([{ orderedOn: '2026-10-01', quantity: 1000 }], RULES)).toBeNull();
    expect(
      predictStockOut(
        [
          { orderedOn: '2026-09-01', quantity: 1000 },
          { orderedOn: '2026-10-01', quantity: 1000 },
        ],
        { ...RULES, minOrders: 3 },
      ),
    ).toBeNull();
  });

  it('ignores a zero-day interval (two orders the same day)', () => {
    const p = predictStockOut(
      [
        { orderedOn: '2026-08-01', quantity: 2000 },
        { orderedOn: '2026-08-01', quantity: 500 },
        { orderedOn: '2026-08-21', quantity: 1000 },
      ],
      RULES,
    )!;
    // Only 500 / 20 days = 25 a day counts → 1,000 / 25 = 40 days.
    expect(p.avgDailyUsage).toBe('25.0000');
    expect(p.coverDays).toBe(40);
    // Only zero-day intervals: no prediction.
    expect(
      predictStockOut(
        [
          { orderedOn: '2026-08-01', quantity: 1 },
          { orderedOn: '2026-08-01', quantity: 1 },
        ],
        RULES,
      ),
    ).toBeNull();
  });

  it('never reminds before the last order', () => {
    const p = predictStockOut(
      [
        { orderedOn: '2026-10-01', quantity: 3000 },
        { orderedOn: '2026-10-11', quantity: 1000 },
      ],
      { ...RULES, floorDays: 5, remindDaysBefore: 30 },
    )!;
    expect(p.remindOn).toBe('2026-10-11');
  });
});

describe('reorder reminder skip rules (one message per SKU cycle)', () => {
  const ok = {
    enabled: true,
    newerOrder: false,
    suggestionDismissed: false,
    d288Reminded: false,
    canReceiveMarketing: true,
  };
  it('sends only when nothing stops it', () => {
    expect(reminderSkip(ok)).toBeNull();
  });
  it('skips with the first reason that applies', () => {
    expect(reminderSkip({ ...ok, enabled: false })).toBe('disabled');
    expect(reminderSkip({ ...ok, newerOrder: true, d288Reminded: true })).toBe('reordered');
    expect(reminderSkip({ ...ok, suggestionDismissed: true })).toBe('dismissed');
    expect(reminderSkip({ ...ok, d288Reminded: true })).toBe('already_reminded');
    expect(reminderSkip({ ...ok, canReceiveMarketing: false })).toBe('opted_out');
  });
});
