import { currentQuantity, ladderRows, promoHint } from './quote-ladder';

/** The options of a saved quotation, as `quote_options` holds them (unit price incl. VAT, 6 decimals). */
const options = [
  { quantity: 1000, unitPrice: '13.310000', productGross: '13310.00' },
  { quantity: 300, unitPrice: '16.200000', productGross: '4860.00' },
  { quantity: 500, unitPrice: '14.790000', productGross: '7395.00' },
  { quantity: 2000, unitPrice: '12.100000', productGross: '24200.00' },
];

/** P1.5 volume ladder: quotation options only, no new price (D-452 (4), D-220). */
describe('quote ladder', () => {
  it('lists exactly the quotation options, sorted, at their own unit prices', () => {
    const rows = ladderRows(options, 500);
    expect(rows.map((r) => [r.quantity, r.unitPrice])).toEqual(
      [...options]
        .sort((a, b) => a.quantity - b.quantity)
        .map((o) => [o.quantity, Number(o.unitPrice).toFixed(2)]),
    );
    expect(rows.filter((r) => r.current).map((r) => r.quantity)).toEqual([500]);
  });

  it('shows the per-piece saving of larger quantities only, rounded down', () => {
    expect(ladderRows(options, 500).map((r) => r.savingPct)).toEqual([null, null, '10', '18']);
    expect(ladderRows(options, 2000).every((r) => r.savingPct === null)).toBe(true);
  });

  it('picks the quantity in view: asked, else the cart, else the smallest', () => {
    expect(currentQuantity(options, 1000, 500)).toBe(1000);
    expect(currentQuantity(options, 750, undefined)).toBeNull();
    expect(currentQuantity(options, undefined, 500)).toBe(500);
    expect(currentQuantity(options, undefined, 700)).toBe(300);
    expect(currentQuantity([], undefined, undefined)).toBeNull();
  });

  it('hints the next percent deal above the current quantity with a capped estimate', () => {
    const promotions = [
      { publicId: 'far', minQuantity: 2000, benefit: { type: 'percent', pct: '15' } },
      { publicId: 'next', minQuantity: 1000, benefit: { type: 'percent', pct: '10', maxAmount: '1000.00' } },
      { publicId: 'fixed', minQuantity: 800, benefit: { type: 'fixed', amount: '300.00' } },
      { publicId: 'below', minQuantity: 300, benefit: { type: 'percent', pct: '20' } },
    ];
    expect(promoHint(promotions, options, 500)).toEqual({
      promotionId: 'next',
      pct: '10',
      minQuantity: 1000,
      estimatedTotal: '12310.00',
    });
    expect(promoHint(promotions, options, 2000)).toBeNull();
  });
});
