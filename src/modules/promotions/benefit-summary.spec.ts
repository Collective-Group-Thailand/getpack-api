import { benefitSummary } from './benefit-summary';

describe('benefitSummary (U-B0.2)', () => {
  it('words each benefit kind in Thai and English', () => {
    expect(benefitSummary({ type: 'percent', pct: '10', maxAmount: '500.00' })).toEqual({
      th: 'ลด 10% สูงสุด 500.00 บาท',
      en: '10% off, up to THB 500.00',
    });
    expect(benefitSummary({ type: 'fixed', amount: '200.00' })).toEqual({
      th: 'ลด 200.00 บาท',
      en: 'THB 200.00 off',
    });
    expect(
      benefitSummary({
        type: 'tiered',
        basis: 'quantity',
        tiers: [
          { min: '1000', pct: '5' },
          { min: '5000', pct: '8' },
        ],
      }),
    ).toEqual({
      th: '1000 ชิ้นขึ้นไป ลด 5%, 5000 ชิ้นขึ้นไป ลด 8%',
      en: '1000+ pieces: 5% off; 5000+ pieces: 8% off',
    });
    expect(benefitSummary({ type: 'free_shipping' }).en).toBe('Free shipping');
    expect(benefitSummary({ type: 'bonus_points', points: 50 }).th).toBe('รับแต้มพิเศษ 50 แต้ม');
    expect(benefitSummary(null)).toEqual({ th: '—', en: '—' });
  });
});

describe('benefit v2 summaries (D-497)', () => {
  it('says the v2 kinds in the customer words of the contract', () => {
    expect(benefitSummary({ type: 'free_sample' }).th).toBe('ตัวอย่างฟรี');
    expect(benefitSummary({ type: 'free_rush', daysSaved: 2 }).th).toBe('ผลิตด่วนฟรี (ตามคิว)');
    expect(benefitSummary({ type: 'free_addon', addonCode: 'spot_uv' }).th).toBe(
      'อัปเกรดงานพิมพ์ฟรี: Spot UV',
    );
    expect(benefitSummary({ type: 'revision_round', rounds: 1 }).th).toBe('แก้แบบเพิ่มฟรี 1 รอบ');
    expect(benefitSummary({ type: 'free_shipping', maxAmount: '300.00' }).th).toBe(
      'ส่งฟรี สูงสุด 300.00 บาท',
    );
    for (const b of [{ type: 'free_rush' }, { type: 'free_addon', addonCode: 'foil' }])
      expect(JSON.stringify(benefitSummary(b))).not.toMatch(/factory|โรงงาน|capacity|กำลังผลิต/i);
  });
});
