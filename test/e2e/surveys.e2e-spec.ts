import { SurveysService } from '@modules/surveys/surveys.service';

import { type DevFolding } from '../../prisma/seed/dev-folding';
import {
  as,
  bootCommerceApp,
  type CommerceApp,
  customerToken,
  foldingBackToRfq,
  foldingReady,
  postcodes,
  seedShipping,
  staffToken,
} from '../support/commerce-e2e';
import { cartWith, checkout, complete, DAY, payAll, userOf } from '../support/loyalty-e2e';

/**
 * Surveys (API-CHANGES-P2.md "Surveys", D-490): a template is immutable once published, the post-delivery survey opens
 * after the delay, one reward per instance (THB 20), at most one survey per 30 days, results keep raw answers to staff.
 */
describe('surveys (e2e)', () => {
  let ctx: CommerceApp;
  let fixture: DevFolding;
  let postcode: string;
  let marketing: string;
  let surveys: SurveysService;

  beforeAll(async () => {
    ctx = await bootCommerceApp();
    fixture = await foldingReady(ctx);
    postcode = postcodes(ctx, 1)[0]!;
    await seedShipping(ctx, fixture.factoryPublicId, [postcode]);
    marketing = await staffToken(ctx, 'marketing');
    surveys = ctx.app.get(SurveysService);
  });

  afterAll(async () => {
    await foldingBackToRfq(ctx);
    await ctx?.app.close();
  });

  const template = (code: string) => ({
    code,
    trigger: 'post_delivery',
    rewardEnabled: true,
    title: { th: 'ความพึงพอใจ', en: 'Satisfaction' },
    questions: [
      {
        key: 'overall',
        kind: 'rating',
        label: { th: 'โดยรวม', en: 'Overall' },
        required: true,
        min: 1,
        max: 5,
      },
      {
        key: 'channel',
        kind: 'single',
        label: { th: 'รู้จักเราจากที่ไหน', en: 'How did you find us' },
        required: false,
        options: [
          { key: 'search', label: { th: 'ค้นหา', en: 'Search' } },
          { key: 'friend', label: { th: 'เพื่อนแนะนำ', en: 'A friend' } },
        ],
      },
      { key: 'comment', kind: 'text', label: { th: 'ความเห็น', en: 'Comment' }, required: false },
    ],
  });

  it('publishes a template that cannot change afterwards; new-version makes a draft', async () => {
    const created = await as(ctx, marketing)
      .post('/v1/admin/surveys/templates', template('csat_e2e'))
      .expect(201);
    expect(created.body).toMatchObject({ status: 'draft', version: 1 });
    await as(ctx, marketing)
      .post('/v1/admin/surveys/templates', { ...template('bad_e2e'), questions: [{ key: 'x', kind: 'nps' }] })
      .expect(422);
    await as(ctx, marketing)
      .post(`/v1/admin/surveys/templates/${created.body.id}/actions/publish`)
      .expect(200);
    const published = await as(ctx, marketing)
      .get(`/v1/admin/surveys/templates/${created.body.id}`)
      .expect(200);
    await as(ctx, marketing)
      .patch(`/v1/admin/surveys/templates/${created.body.id}`, { title: { th: 'ใหม่', en: 'New' } })
      .set('If-Match', published.headers['etag'] as string)
      .expect(409);
    const next = await as(ctx, marketing)
      .post(`/v1/admin/surveys/templates/${created.body.id}/actions/new-version`)
      .expect(200);
    expect(next.body).toMatchObject({ status: 'draft', version: 2 });
  });

  it('opens the post-delivery survey, rewards one submission and spaces surveys 30 days apart', async () => {
    const { token, phone } = await customerToken(ctx, 301);
    const user = await userOf(ctx, phone);
    await cartWith(ctx, fixture, token, postcode);
    const { groupId, orderId } = await checkout(ctx, token);
    await payAll(ctx, groupId);
    await complete(ctx, orderId);
    await ctx.prisma.order.update({
      where: { publicId: orderId },
      data: { deliveredAt: new Date(Date.now() - 4 * DAY) },
    });
    expect(await surveys.openDue()).toBeGreaterThanOrEqual(1);
    const next = await as(ctx, token).get('/v1/store/surveys/next').expect(200);
    expect(next.body.survey).toMatchObject({ rewardPoints: 8, status: 'open', trigger: 'post_delivery' });
    const id = next.body.survey.id as string;
    await as(ctx, token).post(`/v1/store/surveys/${id}/actions/seen`).expect(200);
    await as(ctx, token)
      .post(`/v1/store/surveys/${id}/responses`, { answers: { overall: 9 } })
      .expect(422);
    const submitted = await as(ctx, token)
      .post(`/v1/store/surveys/${id}/responses`, { answers: { overall: 5, comment: 'ดี' } })
      .expect(201);
    expect(submitted.body).toMatchObject({ status: 'completed', rewardPoints: 8 });
    await as(ctx, token)
      .post(`/v1/store/surveys/${id}/responses`, { answers: { overall: 4 } })
      .expect(409);
    expect(await ctx.prisma.pointsEntry.count({ where: { userId: user.id, entryType: 'earn_survey' } })).toBe(
      1,
    );
    // Spacing: a second delivered order inside 30 days opens nothing.
    await cartWith(ctx, fixture, token, postcode);
    const second = await checkout(ctx, token);
    await payAll(ctx, second.groupId);
    await complete(ctx, second.orderId);
    await ctx.prisma.order.update({
      where: { publicId: second.orderId },
      data: { deliveredAt: new Date(Date.now() - 4 * DAY) },
    });
    await surveys.openDue();
    expect((await as(ctx, token).get('/v1/store/surveys/next').expect(200)).body.survey).toBeNull();
  });

  it('dismissing earns nothing; results aggregate the answers for staff only', async () => {
    const t = await ctx.prisma.surveyTemplate.findFirstOrThrow({
      where: { code: 'csat_e2e', status: 'published' },
    });
    const results = await as(ctx, marketing)
      .get(`/v1/admin/surveys/templates/${t.publicId}/results`)
      .expect(200);
    expect(results.body.responses).toBeGreaterThanOrEqual(1);
    // Below 10 responses the results show counts only: no average, no free text (k-anonymity, D-491).
    expect(results.body.questions[0]).toMatchObject({ key: 'overall', average: null });
    // Dismissed surveys earn nothing.
    const { token: dismisser, phone } = await customerToken(ctx, 303);
    const user = await userOf(ctx, phone);
    const instance = await ctx.prisma.surveyInstance.create({
      data: {
        templateId: t.id,
        userId: user.id,
        triggerKey: 'e2e-dismiss',
        expiresAt: new Date(Date.now() + 14 * DAY),
      },
    });
    await as(ctx, dismisser).post(`/v1/store/surveys/${instance.publicId}/actions/dismiss`).expect(200);
    expect(await ctx.prisma.pointsEntry.count({ where: { userId: user.id, entryType: 'earn_survey' } })).toBe(
      0,
    );
    const { token } = await customerToken(ctx, 302);
    await as(ctx, token).get(`/v1/admin/surveys/templates/${t.publicId}/results`).expect(403);
  });
});
