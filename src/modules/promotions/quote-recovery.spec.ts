import { daysBetween, lifecycleOf, type RecoveryFacts, recoveryStep } from './quote-recovery';

const setting = { day1: 3, day2: 6 };
const facts = (f: Partial<RecoveryFacts>): RecoveryFacts => ({
  sends: 0,
  ageDays: 0,
  daysSinceFirst: null,
  ordered: false,
  lifecycle: 'live',
  optedOut: false,
  ...f,
});

/** Saved-quotation recovery scheduling (D-484, PLAN §3.5.4). */
describe('quote recovery scheduling', () => {
  it('waits until day 1, sends the first message, then the second on day 2', () => {
    expect(recoveryStep(setting, facts({ ageDays: 2 }))).toEqual({ kind: 'wait' });
    expect(recoveryStep(setting, facts({ ageDays: 3 }))).toEqual({ kind: 'send', message: 1 });
    expect(recoveryStep(setting, facts({ sends: 1, ageDays: 5, daysSinceFirst: 2 }))).toEqual({
      kind: 'wait',
    });
    expect(recoveryStep(setting, facts({ sends: 1, ageDays: 6, daysSinceFirst: 3 }))).toEqual({
      kind: 'send',
      message: 2,
    });
  });

  it('never sends two messages for one quotation on the same day (late enablement)', () => {
    expect(recoveryStep(setting, facts({ ageDays: 9 }))).toEqual({ kind: 'send', message: 1 });
    expect(recoveryStep(setting, facts({ sends: 1, ageDays: 9, daysSinceFirst: 0 }))).toEqual({
      kind: 'wait',
    });
    expect(recoveryStep(setting, facts({ sends: 1, ageDays: 10, daysSinceFirst: 1 }))).toEqual({
      kind: 'send',
      message: 2,
    });
  });

  it('sends at most two messages', () => {
    expect(recoveryStep(setting, facts({ sends: 2, ageDays: 30, daysSinceFirst: 27 }))).toEqual({
      kind: 'stop',
      reason: 'completed',
    });
  });

  it('stops on order, expiry, closing and opt-out — the order wins', () => {
    expect(recoveryStep(setting, facts({ ageDays: 3, ordered: true, optedOut: true }))).toEqual({
      kind: 'stop',
      reason: 'ordered',
    });
    expect(recoveryStep(setting, facts({ ageDays: 3, lifecycle: 'expired' }))).toEqual({
      kind: 'stop',
      reason: 'expired',
    });
    expect(recoveryStep(setting, facts({ sends: 1, ageDays: 6, lifecycle: 'closed' }))).toEqual({
      kind: 'stop',
      reason: 'closed',
    });
    expect(recoveryStep(setting, facts({ ageDays: 3, optedOut: true }))).toEqual({
      kind: 'stop',
      reason: 'opted_out',
    });
  });

  it('counts Bangkok calendar days and reads the quotation lifecycle', () => {
    expect(daysBetween('2026-11-01', '2026-11-04')).toBe(3);
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    const at = new Date('2026-11-04T03:00:00Z');
    const valid = new Date('2026-11-16T00:00:00Z');
    expect(lifecycleOf({ status: 'saved', validUntil: valid }, at)).toBe('live');
    expect(lifecycleOf({ status: 'shared', validUntil: at }, at)).toBe('expired');
    expect(lifecycleOf({ status: 'superseded', validUntil: valid }, at)).toBe('expired');
    expect(lifecycleOf({ status: 'declined', validUntil: valid }, at)).toBe('closed');
    expect(lifecycleOf({ status: 'routed_to_rfq', validUntil: valid }, at)).toBe('closed');
  });
});
