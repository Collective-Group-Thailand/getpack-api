import { bangkokDate } from '@common/time/bangkok';

/**
 * In-app surveys (D-482, D-491), pure: template and answer validation, the quarter key, the opening rule and the
 * results aggregate. The service loads and writes; nothing here touches the database.
 */

export const SURVEY_TRIGGERS = ['post_delivery', 'quarterly'] as const;
export type SurveyTriggerCode = (typeof SURVEY_TRIGGERS)[number];
export const QUESTION_KINDS = ['rating', 'single', 'multi', 'text'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const TEMPLATE_ACTIONS = ['publish', 'retire', 'new-version'] as const;
export type TemplateAction = (typeof TEMPLATE_ACTIONS)[number];

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 5;
export const MAX_TEXT_LENGTH = 500;
/** Below this many responses the results show counts only (no averages, no free text). */
export const RESULTS_MIN_RESPONSES = 10;

export interface LocalLabel {
  th: string;
  en?: string | null;
}

export interface SurveyOption {
  key: string;
  label: LocalLabel;
}

export interface SurveyQuestion {
  key: string;
  kind: QuestionKind;
  label: LocalLabel;
  required: boolean;
  options?: SurveyOption[];
  min?: number;
  max?: number;
  maxLength?: number;
}

export interface FieldError {
  path: string;
  code: string;
  message: string;
}

const KEY = /^[a-z][a-z0-9_]{0,31}$/;

function labelErrors(label: unknown, path: string): FieldError[] {
  const l = label as LocalLabel | null;
  if (!l || typeof l !== 'object' || typeof l.th !== 'string' || l.th.trim() === '' || l.th.length > 200)
    return [{ path: `${path}.th`, code: 'required', message: 'a Thai label of at most 200 characters' }];
  if (l.en !== undefined && l.en !== null && (typeof l.en !== 'string' || l.en.length > 200))
    return [{ path: `${path}.en`, code: 'invalid', message: 'at most 200 characters' }];
  return [];
}

/** D-491: 3–5 questions; kinds rating | single | multi | text; unique keys; 2–6 options; text ≤ 500 characters. */
export function templateErrors(input: { title: unknown; questions: unknown }): FieldError[] {
  const errors: FieldError[] = [...labelErrors(input.title, 'title')];
  const questions = input.questions;
  if (!Array.isArray(questions) || questions.length < MIN_QUESTIONS || questions.length > MAX_QUESTIONS) {
    errors.push({ path: 'questions', code: 'size', message: `${MIN_QUESTIONS}–${MAX_QUESTIONS} questions` });
    return errors;
  }
  const keys = new Set<string>();
  questions.forEach((raw, i) => {
    const q = raw as Partial<SurveyQuestion>;
    const at = `questions[${i}]`;
    if (typeof q.key !== 'string' || !KEY.test(q.key))
      errors.push({ path: `${at}.key`, code: 'pattern', message: 'lower_snake_case key' });
    else if (keys.has(q.key)) errors.push({ path: `${at}.key`, code: 'unique', message: 'keys are unique' });
    else keys.add(q.key);
    if (!QUESTION_KINDS.includes(q.kind as QuestionKind))
      errors.push({ path: `${at}.kind`, code: 'enum', message: QUESTION_KINDS.join(' | ') });
    errors.push(...labelErrors(q.label, `${at}.label`));
    if (typeof q.required !== 'boolean')
      errors.push({ path: `${at}.required`, code: 'type', message: 'true or false' });
    if (q.kind === 'single' || q.kind === 'multi') {
      const options = q.options;
      if (!Array.isArray(options) || options.length < 2 || options.length > 6)
        errors.push({ path: `${at}.options`, code: 'size', message: '2–6 options' });
      else {
        const optionKeys = new Set<string>();
        options.forEach((o, j) => {
          if (typeof o?.key !== 'string' || !KEY.test(o.key) || optionKeys.has(o.key))
            errors.push({
              path: `${at}.options[${j}].key`,
              code: 'unique',
              message: 'unique lower_snake_case key',
            });
          else optionKeys.add(o.key);
          errors.push(...labelErrors(o?.label, `${at}.options[${j}].label`));
        });
      }
    } else if (q.options !== undefined)
      errors.push({
        path: `${at}.options`,
        code: 'forbidden',
        message: 'only single and multi have options',
      });
    if (q.kind === 'rating') {
      const min = q.min ?? 1;
      const max = q.max ?? 5;
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 10 || min >= max)
        errors.push({ path: `${at}.max`, code: 'range', message: 'integers 0 ≤ min < max ≤ 10' });
    }
    if (q.kind === 'text' && q.maxLength !== undefined) {
      if (!Number.isInteger(q.maxLength) || q.maxLength < 1 || q.maxLength > MAX_TEXT_LENGTH)
        errors.push({ path: `${at}.maxLength`, code: 'range', message: `1–${MAX_TEXT_LENGTH}` });
    }
  });
  return errors;
}

/** The template's questions with defaults filled (rating 1–5, text 500). */
export function normaliseQuestions(questions: SurveyQuestion[]): SurveyQuestion[] {
  return questions.map((q) => ({
    key: q.key,
    kind: q.kind,
    label: { th: q.label.th.trim(), ...(q.label.en ? { en: q.label.en.trim() } : {}) },
    required: q.required,
    ...(q.kind === 'single' || q.kind === 'multi'
      ? {
          options: (q.options ?? []).map((o) => ({
            key: o.key,
            label: { th: o.label.th.trim(), ...(o.label.en ? { en: o.label.en.trim() } : {}) },
          })),
        }
      : {}),
    ...(q.kind === 'rating' ? { min: q.min ?? 1, max: q.max ?? 5 } : {}),
    ...(q.kind === 'text' ? { maxLength: q.maxLength ?? MAX_TEXT_LENGTH } : {}),
  }));
}

export type Answers = Record<string, number | string | string[] | null>;

/** Validates submitted answers against the questions: unknown keys, missing required ones, ranges, options. */
export function answerErrors(questions: readonly SurveyQuestion[], answers: unknown): FieldError[] {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers))
    return [{ path: 'answers', code: 'type', message: 'an object of answers by question key' }];
  const a = answers as Record<string, unknown>;
  const errors: FieldError[] = [];
  const byKey = new Map(questions.map((q) => [q.key, q]));
  for (const key of Object.keys(a))
    if (!byKey.has(key)) errors.push({ path: `answers.${key}`, code: 'unknown', message: 'not a question' });
  for (const q of questions) {
    const v = a[q.key];
    const path = `answers.${q.key}`;
    const empty =
      v === undefined ||
      v === null ||
      (typeof v === 'string' && v.trim() === '') ||
      (Array.isArray(v) && !v.length);
    if (empty) {
      if (q.required) errors.push({ path, code: 'required', message: 'answer this question' });
      continue;
    }
    const keys = new Set((q.options ?? []).map((o) => o.key));
    switch (q.kind) {
      case 'rating':
        if (!Number.isInteger(v) || (v as number) < (q.min ?? 1) || (v as number) > (q.max ?? 5))
          errors.push({ path, code: 'range', message: `${q.min ?? 1}–${q.max ?? 5}` });
        break;
      case 'single':
        if (typeof v !== 'string' || !keys.has(v))
          errors.push({ path, code: 'enum', message: 'one of the options' });
        break;
      case 'multi':
        if (
          !Array.isArray(v) ||
          v.some((x) => typeof x !== 'string' || !keys.has(x)) ||
          new Set(v).size !== v.length
        )
          errors.push({ path, code: 'enum', message: 'distinct options of the question' });
        break;
      case 'text':
        if (typeof v !== 'string' || v.length > (q.maxLength ?? MAX_TEXT_LENGTH))
          errors.push({
            path,
            code: 'max_length',
            message: `at most ${q.maxLength ?? MAX_TEXT_LENGTH} characters`,
          });
        break;
    }
  }
  return errors;
}

/** Only the answered questions, texts trimmed. */
export function cleanAnswers(
  questions: readonly SurveyQuestion[],
  answers: Record<string, unknown>,
): Answers {
  const out: Answers = {};
  for (const q of questions) {
    const v = answers[q.key];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      if (v.trim() !== '') out[q.key] = v.trim();
    } else if (Array.isArray(v)) {
      if (v.length) out[q.key] = v as string[];
    } else out[q.key] = v as number;
  }
  return out;
}

/** The Bangkok quarter of an instant: `2026-Q4` (the trigger key of a quarterly survey). */
export function quarterKey(at: Date): string {
  const day = bangkokDate(at);
  const month = Number(day.slice(5, 7));
  return `${day.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/**
 * D-491: a survey may open for a customer when none is open now (open = not answered, dismissed or expired) and the
 * last one opened at least `minDaysBetween` days ago.
 */
export function mayOpen(input: {
  openNow: number;
  lastOpenedAt: Date | null;
  minDaysBetween: number;
  now: Date;
}): boolean {
  if (input.openNow > 0) return false;
  if (!input.lastOpenedAt) return true;
  return input.now.getTime() - input.lastOpenedAt.getTime() >= input.minDaysBetween * 86_400_000;
}

export interface ResponseRow {
  answers: Answers;
  orderCode: string | null;
  customerName: string;
}

export interface QuestionResult {
  key: string;
  kind: QuestionKind;
  label: string;
  answered: number;
  counts: { key: string; label: string; count: number }[];
  average: string | null;
  texts: { text: string; customer: string; orderCode: string | null }[];
}

const pick = (l: LocalLabel, lang: 'th' | 'en') => (lang === 'en' && l.en ? l.en : l.th);

/**
 * Results per question (D-491): counts per option (per score for ratings), the rating average and the free texts with
 * the customer masked; below `RESULTS_MIN_RESPONSES` responses counts only (no average, no text — k-anonymity).
 */
export function aggregateResults(
  questions: readonly SurveyQuestion[],
  responses: readonly ResponseRow[],
  lang: 'th' | 'en',
  maskName: (name: string) => string,
): { countsOnly: boolean; questions: QuestionResult[] } {
  const countsOnly = responses.length < RESULTS_MIN_RESPONSES;
  return {
    countsOnly,
    questions: questions.map((q) => {
      const values = responses.map((r) => r.answers[q.key]).filter((v) => v !== undefined && v !== null);
      const counts =
        q.kind === 'rating'
          ? Array.from({ length: (q.max ?? 5) - (q.min ?? 1) + 1 }, (_, i) => (q.min ?? 1) + i).map(
              (score) => ({
                key: String(score),
                label: String(score),
                count: values.filter((v) => v === score).length,
              }),
            )
          : (q.options ?? []).map((o) => ({
              key: o.key,
              label: pick(o.label, lang),
              count: values.filter((v) => (Array.isArray(v) ? v.includes(o.key) : v === o.key)).length,
            }));
      const scores = q.kind === 'rating' ? (values as number[]) : [];
      return {
        key: q.key,
        kind: q.kind,
        label: pick(q.label, lang),
        answered: values.length,
        counts,
        average:
          q.kind === 'rating' && !countsOnly && scores.length
            ? (scores.reduce((a, v) => a + v, 0) / scores.length).toFixed(2)
            : null,
        texts:
          q.kind === 'text' && !countsOnly
            ? responses
                .filter((r) => typeof r.answers[q.key] === 'string')
                .map((r) => ({
                  text: r.answers[q.key] as string,
                  customer: maskName(r.customerName),
                  orderCode: r.orderCode,
                }))
            : [],
      };
    }),
  };
}
