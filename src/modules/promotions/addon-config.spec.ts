import { finishRefs, withoutFinishes } from './promotion-checkout.extension';

const A = '0192f3a0-7c1e-7d2a-9b1f-0000000f0001';
const B = '0192f3a0-7c1e-7d2a-9b1f-0000000f0002';

describe('free_addon configuration helpers (D-497)', () => {
  const input = {
    quantity: 1000,
    parts: [{ finish1FrontId: A, finish2: [{ finishId: B, amount: 2 }], materialId: B }],
  };

  it('finds the finishes a quote input names, not other ids', () => {
    expect(finishRefs(input).sort()).toEqual([A, B].sort());
    expect(finishRefs({ materialId: A })).toEqual([]);
  });

  it('removes the addon and keeps everything else', () => {
    expect(withoutFinishes(input, new Set([B]))).toEqual({
      quantity: 1000,
      parts: [{ finish1FrontId: A, finish2: [], materialId: B }],
    });
    expect(withoutFinishes(input, new Set([A]))).toEqual({
      quantity: 1000,
      parts: [{ finish2: [{ finishId: B, amount: 2 }], materialId: B }],
    });
  });
});
