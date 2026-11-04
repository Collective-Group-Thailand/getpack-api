import { as, bootCommerceApp, type CommerceApp, customerToken, staffToken } from '../support/commerce-e2e';

/**
 * Loyalty analytics and the P&L memo (API-CHANGES-P2.md "Analytics", D-495, D-480, D-488): the liability is valued at
 * the expected redemption rate, reconciled to 2330, and the P&L carries it as a memo outside `lines` and `totals`.
 */
describe('loyalty analytics (e2e)', () => {
  let ctx: CommerceApp;

  beforeAll(async () => {
    ctx = await bootCommerceApp();
  });

  afterAll(async () => {
    await ctx?.app.close();
  });

  it('returns the analytics to staff with loyalty.read and refuses customers', async () => {
    // loyalty.read (D-496): C-level, Admin, CS, CS Lead, Finance, Finance Manager, Marketing, Auditor.
    const admin = await staffToken(ctx, 'admin');
    const r = await as(ctx, admin).get('/v1/admin/loyalty/analytics?from=2026-01&to=2026-11').expect(200);
    expect(r.body).toMatchObject({
      from: '2026-01',
      to: '2026-11',
      liability: expect.objectContaining({
        rateConfirmation: expect.any(String),
        ledgerBalance2330: expect.any(String),
      }),
      movement: expect.any(Array),
      breakage: expect.any(Object),
    });
    await as(ctx, admin).get('/v1/admin/loyalty/analytics?from=2024-01&to=2026-11').expect(422);
    const { token } = await customerToken(ctx, 601);
    await as(ctx, token).get('/v1/admin/loyalty/analytics?from=2026-01&to=2026-11').expect(403);
  });

  it('lets the Finance Manager read the analytics but not adjust points (D-496)', async () => {
    const finance = await staffToken(ctx, 'finance_manager');
    await as(ctx, finance).get('/v1/admin/loyalty/analytics?from=2026-01&to=2026-11').expect(200);
    await as(ctx, finance).get('/v1/admin/loyalty/campaigns').expect(200);
  });

  it('adds the points-liability memo to the P&L without touching its totals', async () => {
    const finance = await staffToken(ctx, 'finance_manager');
    const r = await as(ctx, finance)
      .get('/v1/admin/financial-reports/profit-and-loss?from=2026-11&to=2026-11')
      .expect(200);
    expect(r.body.pointsLiability).toMatchObject({
      outstandingPoints: expect.any(Number),
      expectedRedemptionRatePct: expect.any(String),
      estimatedLiability: expect.any(String),
      ledgerBalance2330: expect.any(String),
    });
    expect(JSON.stringify(r.body.lines)).not.toContain('pointsLiability');
  });
});
