import { anniversaryId, campaignErrors } from './loyalty-campaigns.service';

describe('admin-rule campaigns (D-499)', () => {
  const ok = {
    name: 'สะสมแต้มกล่องลูกฟูก ×1.5',
    multiplier: '1.50',
    startsAt: '2026-12-01T00:00:00+07:00',
    endsAt: '2026-12-31T23:59:59+07:00',
    productTypeCodes: ['corrugated_rsc'],
    audience: { tiers: ['silver', 'gold', 'platinum'] },
    reason: 'year_end_2026',
  };

  it('accepts the contract example', () => {
    expect(campaignErrors(ok)).toEqual([]);
  });

  it('refuses a multiplier outside 1.01–5.00, a window over 92 days or ending first, a bad reason or audience', () => {
    expect(campaignErrors({ ...ok, multiplier: '1.00' }).map((e) => e.path)).toEqual(['multiplier']);
    expect(campaignErrors({ ...ok, multiplier: '5.01' }).map((e) => e.path)).toEqual(['multiplier']);
    expect(campaignErrors({ ...ok, endsAt: '2027-03-15T00:00:00+07:00' }).map((e) => e.code)).toEqual([
      'range',
    ]);
    expect(campaignErrors({ ...ok, endsAt: ok.startsAt }).map((e) => e.code)).toEqual(['after']);
    expect(campaignErrors({ ...ok, reason: 'Year End' }).map((e) => e.path)).toEqual(['reason']);
    expect(campaignErrors({ ...ok, audience: { tiers: ['diamond'] } }).map((e) => e.path)[0]).toMatch(
      /^audience/,
    );
  });

  it('gives the virtual anniversary item a stable uuid per customer and month', () => {
    const a = anniversaryId('0192f3a0-7c1e-7d2a-9b1f-0000000e0001', '2026-11');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(anniversaryId('0192f3a0-7c1e-7d2a-9b1f-0000000e0001', '2026-11')).toBe(a);
    expect(anniversaryId('0192f3a0-7c1e-7d2a-9b1f-0000000e0001', '2026-12')).not.toBe(a);
  });
});
