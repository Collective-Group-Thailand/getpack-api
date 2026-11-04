import { DomainException } from '@common/errors/domain.exception';

import {
  aggregateResults,
  answerErrors,
  cleanAnswers,
  mayOpen,
  normaliseQuestions,
  quarterKey,
  RESULTS_MIN_RESPONSES,
  type SurveyQuestion,
  templateErrors,
} from './surveys';
import { SurveysService } from './surveys.service';

const L = (th: string) => ({ th, en: th });
const QUESTIONS: SurveyQuestion[] = [
  { key: 'overall', kind: 'rating', label: L('ความพึงพอใจโดยรวม'), required: true },
  {
    key: 'quality',
    kind: 'single',
    label: L('คุณภาพ'),
    required: true,
    options: [
      { key: 'better', label: L('ดีกว่า') },
      { key: 'as_expected', label: L('ตรง') },
    ],
  },
  {
    key: 'improve',
    kind: 'multi',
    label: L('ปรับปรุง'),
    required: false,
    options: [
      { key: 'price', label: L('ราคา') },
      { key: 'lead_time', label: L('เวลา') },
    ],
  },
  { key: 'comment', kind: 'text', label: L('เพิ่มเติม'), required: false },
];

describe('survey templates (D-491)', () => {
  it('accepts 3–5 valid questions and refuses 2 or 6', () => {
    expect(templateErrors({ title: L('t'), questions: QUESTIONS })).toEqual([]);
    expect(templateErrors({ title: L('t'), questions: QUESTIONS.slice(0, 2) })).toEqual([
      expect.objectContaining({ path: 'questions', code: 'size' }),
    ]);
    const six = [...QUESTIONS, { ...QUESTIONS[0]!, key: 'a' }, { ...QUESTIONS[0]!, key: 'b' }];
    expect(templateErrors({ title: L('t'), questions: six })[0]).toMatchObject({ code: 'size' });
  });

  it('refuses duplicate keys, unknown kinds, 1 or 7 options, options on a rating and a text over 500', () => {
    const bad = [
      { ...QUESTIONS[0]!, key: 'same' },
      { ...QUESTIONS[0]!, key: 'same' },
      { key: 'x', kind: 'slider', label: L('x'), required: true },
      { ...QUESTIONS[1]!, key: 'one', options: [QUESTIONS[1]!.options![0]] },
      { ...QUESTIONS[3]!, key: 'long', maxLength: 501 },
    ];
    const codes = templateErrors({ title: L('t'), questions: bad }).map((e) => `${e.path}:${e.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'questions[1].key:unique',
        'questions[2].kind:enum',
        'questions[3].options:size',
        'questions[4].maxLength:range',
      ]),
    );
    const sevenOptions = Array.from({ length: 7 }, (_, i) => ({ key: `o${i}`, label: L('o') }));
    expect(
      templateErrors({
        title: L('t'),
        questions: [...QUESTIONS.slice(0, 2), { ...QUESTIONS[1]!, key: 'many', options: sevenOptions }],
      }).some((e) => e.code === 'size'),
    ).toBe(true);
    expect(
      templateErrors({ title: { th: '' }, questions: QUESTIONS }).some((e) => e.path === 'title.th'),
    ).toBe(true);
  });

  it('fills rating 1–5 and text 500 by default', () => {
    const q = normaliseQuestions(QUESTIONS);
    expect(q[0]).toMatchObject({ min: 1, max: 5 });
    expect(q[3]).toMatchObject({ maxLength: 500 });
    expect(q[1]!.min).toBeUndefined();
  });
});

describe('survey answers', () => {
  it('accepts valid answers and an empty optional text', () => {
    expect(
      answerErrors(QUESTIONS, { overall: 5, quality: 'as_expected', improve: ['price'], comment: '' }),
    ).toEqual([]);
    expect(cleanAnswers(QUESTIONS, { overall: 5, quality: 'better', comment: '  ' })).toEqual({
      overall: 5,
      quality: 'better',
    });
  });

  it('refuses unknown keys, missing required answers, ranges and options not in the list', () => {
    const errors = answerErrors(QUESTIONS, { overall: 9, improve: ['price', 'price'], extra: 1 });
    expect(errors.map((e) => `${e.path}:${e.code}`)).toEqual(
      expect.arrayContaining([
        'answers.extra:unknown',
        'answers.overall:range',
        'answers.quality:required',
        'answers.improve:enum',
      ]),
    );
    expect(answerErrors(QUESTIONS, null)).toEqual([expect.objectContaining({ code: 'type' })]);
    expect(answerErrors(QUESTIONS, { overall: 4, quality: 'nope' })[0]).toMatchObject({ code: 'enum' });
  });
});

describe('opening rules (once per trigger key, one at a time, 30-day spacing)', () => {
  const now = new Date('2026-11-04T01:00:00Z');
  it('opens only without an open survey and 30 days after the last one', () => {
    expect(mayOpen({ openNow: 0, lastOpenedAt: null, minDaysBetween: 30, now })).toBe(true);
    expect(mayOpen({ openNow: 1, lastOpenedAt: null, minDaysBetween: 30, now })).toBe(false);
    expect(
      mayOpen({ openNow: 0, lastOpenedAt: new Date('2026-10-10T01:00:00Z'), minDaysBetween: 30, now }),
    ).toBe(false);
    expect(
      mayOpen({ openNow: 0, lastOpenedAt: new Date('2026-10-05T01:00:00Z'), minDaysBetween: 30, now }),
    ).toBe(true);
  });

  it('keys a quarterly survey by the Bangkok quarter', () => {
    expect(quarterKey(new Date('2026-11-04T01:00:00Z'))).toBe('2026-Q4');
    // 31 Mar 18:00 UTC is 1 Apr in Bangkok.
    expect(quarterKey(new Date('2026-03-31T18:00:00Z'))).toBe('2026-Q2');
    expect(quarterKey(new Date('2026-01-01T00:00:00Z'))).toBe('2026-Q1');
  });
});

describe('results (counts only below 10 responses, customers masked)', () => {
  const row = (overall: number, comment?: string) => ({
    answers: { overall, quality: 'better', ...(comment ? { comment } : {}) },
    orderCode: 'OR-1',
    customerName: 'สมชาย ทดสอบ',
  });
  const mask = (n: string) => `คุณ${[...n][0]}•••`;

  it('gives counts but no average or text below the threshold', () => {
    const r = aggregateResults(QUESTIONS, [row(5, 'ดี'), row(4)], 'th', mask);
    expect(r.countsOnly).toBe(true);
    expect(r.questions[0]).toMatchObject({ answered: 2, average: null });
    expect(r.questions[0]!.counts.find((c) => c.key === '5')!.count).toBe(1);
    expect(r.questions[3]!.texts).toEqual([]);
  });

  it('gives the average and masked texts from 10 responses', () => {
    const rows = Array.from({ length: RESULTS_MIN_RESPONSES }, (_, i) => row(i % 2 ? 5 : 4, i === 0 ? 'ดีมาก' : undefined));
    const r = aggregateResults(QUESTIONS, rows, 'th', mask);
    expect(r.countsOnly).toBe(false);
    expect(r.questions[0]!.average).toBe('4.50');
    expect(r.questions[1]!.counts).toEqual([
      { key: 'better', label: 'ดีกว่า', count: 10 },
      { key: 'as_expected', label: 'ตรง', count: 0 },
    ]);
    expect(r.questions[3]!.texts).toEqual([{ text: 'ดีมาก', customer: 'คุณส•••', orderCode: 'OR-1' }]);
  });
});

describe('SurveysService.templateAction (one published per trigger)', () => {
  function harness(published: unknown) {
    const draft = {
      id: 1n,
      publicId: 't-1',
      code: 'post_delivery_v1',
      version: 1,
      trigger: 'post_delivery',
      status: 'draft',
      rowVersion: 1,
    };
    const tx = {
      surveyTemplate: {
        findUnique: jest.fn().mockResolvedValue(draft),
        findFirst: jest.fn().mockResolvedValue(published),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...draft, ...data })),
        create: jest.fn(),
      },
      surveyInstance: { groupBy: jest.fn().mockResolvedValue([]) },
    };
    const prisma = { withTx: (fn: (t: unknown) => unknown) => fn(tx) };
    const events = { record: jest.fn().mockResolvedValue({ id: 'e' }) };
    const activity = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new SurveysService(
      prisma as never,
      {} as never,
      events as never,
      activity as never,
      {} as never,
      {} as never,
    );
    return { service, tx };
  }
  const actor = { type: 'user', userId: 9n, publicId: 'staff-9', audience: 'staff', scopes: [] } as const;

  it('publishes a draft when no template of its trigger is published', async () => {
    const h = harness(null);
    const v = await h.service.templateAction(actor as never, 't-1', 'publish');
    expect(v.row.status).toBe('published');
  });

  it('refuses a second published template of the trigger', async () => {
    const h = harness({ code: 'post_delivery_v0', version: 3 });
    await expect(h.service.templateAction(actor as never, 't-1', 'publish')).rejects.toThrow(DomainException);
    await expect(h.service.templateAction(actor as never, 't-1', 'publish')).rejects.toMatchObject({
      code: 'surveys.trigger_taken',
    });
  });
});
