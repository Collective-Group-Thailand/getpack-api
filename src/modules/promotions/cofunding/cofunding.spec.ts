import {
  accrualOf,
  baht,
  capReached,
  countsOrder,
  nettable,
  offerProblem,
  partnerNextActions,
  shareOf,
  termsText,
  withinCap,
} from './cofunding';

/** D-506 co-funding math: the share, the cap, netting bounded by the order's payable, the window and the words. */
describe('co-funding share and cap (D-506)', () => {
  const pct = {
    mode: 'pct_of_discount' as const,
    sharePct: '40.00',
    fixedAmount: null,
    capAmount: '2000.00',
  };
  const fixed = {
    mode: 'fixed_per_order' as const,
    sharePct: null,
    fixedAmount: '150.00',
    capAmount: '2000.00',
  };

  it('takes round2(discount × pct) or min(fixed, discount)', () => {
    expect(shareOf(pct, '1200.00').toFixed(2)).toBe('480.00');
    expect(shareOf(pct, '333.33').toFixed(2)).toBe('133.33');
    expect(shareOf({ ...pct, sharePct: '33.33' }, '100.05').toFixed(2)).toBe('33.35');
    expect(shareOf(fixed, '1200.00').toFixed(2)).toBe('150.00');
    expect(shareOf(fixed, '90.00').toFixed(2)).toBe('90.00');
    expect(shareOf(pct, '-5').toFixed(2)).toBe('0.00');
  });

  it('cuts the last share at the cap (capped) and stops at 0', () => {
    expect(withinCap('480.00', '2000.00', '1800.00')).toMatchObject({ capped: true });
    expect(withinCap('480.00', '2000.00', '1800.00').share.toFixed(2)).toBe('200.00');
    expect(withinCap('480.00', '2000.00', '0.00')).toMatchObject({ capped: false });
    expect(accrualOf(pct, '1200.00', '2000.00')).toBeNull();
    expect(accrualOf(pct, '1200.00', '1800.00')).toEqual({
      discount: '1200.00',
      share: '200.00',
      capped: true,
    });
    expect(capReached('2000.00', '2000.00')).toBe(true);
    expect(capReached('2000.00', '1999.99')).toBe(false);
  });

  it('gets cap room back when a share is reversed', () => {
    // 1800 accrued, a 480 share reversed → 1320: the next 480 fits whole.
    expect(accrualOf(pct, '1200.00', '1320.00')).toEqual({
      discount: '1200.00',
      share: '480.00',
      capped: false,
    });
  });

  it('bounds netting by the order’s own payable', () => {
    expect(nettable('480.00', '300.00')).toMatchObject({ capped: true });
    expect(nettable('480.00', '300.00').share.toFixed(2)).toBe('300.00');
    expect(nettable('480.00', '900.00').share.toFixed(2)).toBe('480.00');
    expect(nettable('480.00', '0.00').share.toFixed(2)).toBe('0.00');
  });

  it('counts orders placed in [max(answeredAt, validFrom), min(validTo, withdrawnAt)]', () => {
    const w = {
      answeredAt: new Date('2026-11-10T03:00:00Z'),
      validFrom: new Date('2026-11-09T00:00:00Z'),
      validTo: new Date('2026-11-15T16:59:59Z'),
      withdrawnAt: null,
    };
    expect(countsOrder(w, new Date('2026-11-09T12:00:00Z'))).toBe(false);
    expect(countsOrder(w, new Date('2026-11-10T03:00:00Z'))).toBe(true);
    expect(countsOrder(w, new Date('2026-11-16T00:00:00Z'))).toBe(false);
    expect(
      countsOrder({ ...w, withdrawnAt: new Date('2026-11-12T00:00:00Z') }, new Date('2026-11-13T00:00:00Z')),
    ).toBe(false);
    expect(countsOrder({ ...w, answeredAt: null }, new Date('2026-11-12T00:00:00Z'))).toBe(false);
  });

  it('words the terms once, in Thai', () => {
    expect(termsText({ ...pct, capAmount: '20000.00' })).toBe('40 % ของส่วนลดดีล สูงสุด ฿20,000');
    expect(termsText({ ...fixed, capAmount: '20000.00' })).toBe('฿150 ต่อออเดอร์ สูงสุด ฿20,000');
    expect(termsText({ ...pct, sharePct: '12.50' })).toBe('12.50 % ของส่วนลดดีล สูงสุด ฿2,000');
    expect(baht('1234567.5')).toBe('฿1,234,567.50');
  });

  it('offers accept / decline only while proposed, before respondBy, with the permission', () => {
    const now = new Date('2026-11-06T00:00:00Z');
    const offer = { status: 'proposed', respondBy: new Date('2026-11-07T16:59:59Z') };
    expect(partnerNextActions(offer, now, true)).toEqual(['accept', 'decline']);
    expect(partnerNextActions(offer, now, false)).toEqual([]);
    expect(partnerNextActions({ ...offer, status: 'accepted' }, now, true)).toEqual([]);
    expect(partnerNextActions(offer, new Date('2026-11-08T00:00:00Z'), true)).toEqual([]);
  });

  it('refuses mismatched terms, values above the setting and windows outside the deal', () => {
    const deal = { startsAt: new Date('2026-11-09T00:00:00Z'), endsAt: new Date('2026-11-15T16:59:59Z') };
    const limits = { maxFixedPerOrder: '5000.00', maxCapAmount: '200000.00' };
    const now = new Date('2026-11-05T00:00:00Z');
    const ok = {
      mode: 'pct_of_discount',
      sharePct: '40.00',
      fixedAmount: null,
      capAmount: '20000.00',
      validFrom: deal.startsAt,
      validTo: deal.endsAt,
      respondBy: new Date('2026-11-07T16:59:59Z'),
    };
    expect(offerProblem(ok, deal, limits, now)).toBeNull();
    expect(offerProblem({ ...ok, fixedAmount: '10.00' }, deal, limits, now)?.code).toBe(
      'mode_value_mismatch',
    );
    expect(offerProblem({ ...ok, sharePct: '101' }, deal, limits, now)?.code).toBe('above_max');
    expect(
      offerProblem(
        { ...ok, mode: 'fixed_per_order', sharePct: null, fixedAmount: '5000.01' },
        deal,
        limits,
        now,
      )?.code,
    ).toBe('above_max');
    expect(offerProblem({ ...ok, capAmount: '200000.01' }, deal, limits, now)?.code).toBe('above_max');
    expect(offerProblem({ ...ok, validTo: new Date('2026-11-16T00:00:00Z') }, deal, limits, now)?.code).toBe(
      'out_of_deal_window',
    );
    expect(
      offerProblem({ ...ok, validFrom: new Date('2026-11-08T00:00:00Z') }, deal, limits, now)?.code,
    ).toBe('out_of_deal_window');
    expect(
      offerProblem({ ...ok, respondBy: new Date('2026-11-16T00:00:00Z') }, deal, limits, now)?.code,
    ).toBe('respond_by_after_end');
  });
});
