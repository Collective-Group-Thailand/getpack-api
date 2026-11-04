import { UAT_DEALS } from '../../../prisma/seed/uat/uat-deals';
import {
  BLOCKED_WORDS,
  displayErrors,
  localised,
  publishErrors,
  type PublishInput,
  readDisplay,
  storedDisplay,
} from './promotion-display';
import { assertPromotionShape } from './promotion-schemas';

const ready: PublishInput = {
  visibility: 'public',
  status: 'active',
  kind: 'coupon',
  systemKey: null,
  slug: 'box10-corrugated',
  display: readDisplay({
    headline: { th: 'กล่องลูกฟูก 1,000 ใบขึ้นไป ลด 10%', en: '10% off 1,000+ corrugated boxes' },
    terms: { th: 'ใช้ได้ 1 ครั้งต่อบัญชี', en: 'Once per account' },
    featured: true,
  }),
};
const codes = (p: PublishInput) => publishErrors(p).map((e) => `${e.path}:${e.code}`);

/** P1.5 publish guard (API-CHANGES-P15.md "Admin", D-481). */
describe('publish guard', () => {
  it('lets a complete, active deal go public or unlisted', () => {
    expect(publishErrors(ready)).toEqual([]);
    expect(publishErrors({ ...ready, visibility: 'unlisted' })).toEqual([]);
  });

  it('never blocks hiding', () => {
    expect(publishErrors({ ...ready, visibility: 'hidden', status: 'draft', slug: null })).toEqual([]);
  });

  it('needs an active promotion, a slug, a Thai headline and Thai terms', () => {
    expect(codes({ ...ready, status: 'draft' })).toEqual(['status:not_active']);
    expect(codes({ ...ready, slug: null })).toEqual(['display.slug:required']);
    expect(codes({ ...ready, display: readDisplay({ terms: { th: 'x' } }) })).toEqual([
      'display.headline.th:required',
    ]);
    expect(
      codes({ ...ready, display: readDisplay({ headline: { th: 'x' }, terms: { en: 'only English' } }) }),
    ).toEqual(['display.terms.th:required']);
  });

  it('keeps system promotions (referral, D-484 recovery) hidden', () => {
    expect(codes({ ...ready, systemKey: 'quote_recovery.free_shipping' })).toContain(
      'visibility:system_managed',
    );
    expect(codes({ ...ready, kind: 'referral' })).toContain('visibility:system_managed');
  });

  it.each([
    ['headline', 'th', 'ผลิตจากโรงงานชั้นนำ ลด 10%'],
    ['subline', 'en', 'Straight from the factory'],
    ['badge', 'th', 'ลดทันที'],
    ['terms', 'en', 'Our margin is thin'],
    ['terms', 'th', 'กำไรน้อยแต่ขายเยอะ'],
    ['headline', 'en', 'Flash sale today'],
    ['subline', 'th', 'นับถอยหลัง 3 ชั่วโมง'],
  ])('refuses the blocked word in display.%s.%s: %s', (key, lang, text) => {
    const raw = {
      headline: { th: 'ดีล', en: 'Deal' },
      terms: { th: 'เงื่อนไข', en: 'Terms' },
      [key]: { th: 'ดีล', en: 'Deal', [lang]: text },
    };
    expect(codes({ ...ready, display: readDisplay(raw) })).toEqual([`display.${key}.${lang}:blocked_word`]);
  });

  it('lists every failed rule at once', () => {
    expect(codes({ ...ready, status: 'paused', slug: null, display: readDisplay({}) })).toEqual([
      'status:not_active',
      'display.slug:required',
      'display.headline.th:required',
      'display.terms.th:required',
    ]);
  });
});

describe('display copy', () => {
  it('validates shape, lengths and slug', () => {
    expect(displayErrors({ headline: { th: 'ok' }, slug: 'box10-corrugated', featured: true })).toEqual([]);
    expect(displayErrors([])).toHaveLength(1);
    expect(displayErrors({ colour: 'red' }).map((e) => e.code)).toEqual(['unknown']);
    expect(displayErrors({ badge: { th: 'x'.repeat(25) } }).map((e) => e.path)).toEqual(['display.badge.th']);
    expect(displayErrors({ slug: 'Box 10' }).map((e) => e.code)).toEqual(['pattern']);
    expect(displayErrors({ slug: 'mine' }).map((e) => e.code)).toEqual(['reserved']);
    expect(displayErrors({ featured: 'yes' }).map((e) => e.code)).toEqual(['type']);
  });

  it('stores the copy without the slug and falls back to Thai', () => {
    const stored = storedDisplay({ headline: { th: ' หัวข้อ ', en: '' }, slug: 'x-y', featured: true });
    expect(stored).toEqual({
      headline: { th: 'หัวข้อ', en: null },
      subline: null,
      badge: null,
      terms: null,
      featured: true,
      // Display v2 (D-494).
      listing: 'everyone',
      bundle: null,
    });
    expect(localised(readDisplay(stored).headline, 'en')).toBe('หัวข้อ');
  });
});

describe('UAT rehearsal deals (seed)', () => {
  it('are 6–8 valid promotions that would pass the publish guard once made public', () => {
    expect(UAT_DEALS.length).toBeGreaterThanOrEqual(6);
    expect(UAT_DEALS.length).toBeLessThanOrEqual(8);
    expect(new Set(UAT_DEALS.map((d) => d.slug)).size).toBe(UAT_DEALS.length);
    for (const deal of UAT_DEALS) {
      expect(() => assertPromotionShape(deal.conditions, deal.benefit)).not.toThrow();
      expect(deal.name.startsWith('UAT · ')).toBe(true);
      expect(displayErrors({ ...deal.display, slug: deal.slug })).toEqual([]);
      expect(
        publishErrors({
          visibility: 'public',
          status: 'active',
          kind: deal.kind,
          systemKey: null,
          slug: deal.slug,
          display: readDisplay(deal.display),
        }),
      ).toEqual([]);
      expect(deal.kind === 'coupon').toBe(deal.code !== undefined);
    }
  });

  it('carry no blocked word anywhere in their copy', () => {
    const text = JSON.stringify(UAT_DEALS.map((d) => d.display)).toLowerCase();
    expect(BLOCKED_WORDS.filter((w) => text.includes(w.toLowerCase()))).toEqual([]);
  });
});
