/**
 * Promotion display copy (P1.5, PLAN §3.5.1, API-CHANGES-P15.md "Schema"), schema version 1:
 * `{ headline, subline, badge, terms: { th, en }, featured }` in `promotions.display`; the slug lives in its own column
 * (unique among promotions that are not hidden) and the hero image in `hero_image_file_id`. Pure.
 */

export const DISPLAY_SCHEMA_VERSION = 1;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Slugs a deal can never take: they are routes of `/v1/store/promotions/*` or of the web's `/deals/*`. */
export const RESERVED_SLUGS = new Set(['mine', 'actions', 'all', 'for-you', 'ending-soon', 'points']);

export interface LocalText {
  th: string;
  en: string | null;
}

export interface PromotionDisplay {
  headline: LocalText | null;
  subline: LocalText | null;
  badge: LocalText | null;
  terms: LocalText | null;
  featured: boolean;
}

export const EMPTY_DISPLAY: PromotionDisplay = {
  headline: null,
  subline: null,
  badge: null,
  terms: null,
  featured: false,
};

/** Length limits of each text (technical limits of the card and the deal page, not business values). */
export const DISPLAY_LIMITS = { headline: 80, subline: 120, badge: 24, terms: 2000 } as const;

function text(v: unknown): LocalText | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const th = typeof o['th'] === 'string' ? o['th'].trim() : '';
  const en = typeof o['en'] === 'string' && o['en'].trim() ? o['en'].trim() : null;
  return th ? { th, en } : null;
}

/** Reads a stored `display` (tolerant: unknown keys ignored, missing ones empty). */
export function readDisplay(raw: unknown): PromotionDisplay {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_DISPLAY };
  const o = raw as Record<string, unknown>;
  return {
    headline: text(o['headline']),
    subline: text(o['subline']),
    badge: text(o['badge']),
    terms: text(o['terms']),
    featured: o['featured'] === true,
  };
}

/** The text in the request language, Thai when there is no English (contract: fallback th). */
export function localised(t: LocalText | null, lang: 'th' | 'en'): string | null {
  if (!t) return null;
  return lang === 'en' && t.en ? t.en : t.th;
}

export interface DisplayFieldError {
  path: string;
  code: string;
  message: string;
}

/** Validates a `display` written by Marketing (shape and lengths); returns the errors, none when valid. */
export function displayErrors(raw: unknown): DisplayFieldError[] {
  const errors: DisplayFieldError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return [{ path: 'display', code: 'type', message: 'must be an object' }];
  const o = raw as Record<string, unknown>;
  const allowed = new Set(['headline', 'subline', 'badge', 'terms', 'featured', 'slug']);
  for (const key of Object.keys(o))
    if (!allowed.has(key)) errors.push({ path: `display.${key}`, code: 'unknown', message: 'unknown field' });
  for (const key of ['headline', 'subline', 'badge', 'terms'] as const) {
    const v = o[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'object' || Array.isArray(v)) {
      errors.push({ path: `display.${key}`, code: 'type', message: 'must be { th, en }' });
      continue;
    }
    for (const lang of ['th', 'en'] as const) {
      const s = (v as Record<string, unknown>)[lang];
      if (s === undefined || s === null) continue;
      if (typeof s !== 'string')
        errors.push({ path: `display.${key}.${lang}`, code: 'type', message: 'must be a string' });
      else if (s.length > DISPLAY_LIMITS[key])
        errors.push({
          path: `display.${key}.${lang}`,
          code: 'maxLength',
          message: `at most ${DISPLAY_LIMITS[key]} characters`,
        });
    }
  }
  if (o['featured'] !== undefined && typeof o['featured'] !== 'boolean')
    errors.push({ path: 'display.featured', code: 'type', message: 'must be a boolean' });
  const slug = o['slug'];
  if (slug !== undefined && slug !== null) {
    if (typeof slug !== 'string' || slug.length < 3 || slug.length > 80 || !SLUG_PATTERN.test(slug))
      errors.push({
        path: 'display.slug',
        code: 'pattern',
        message: '3–80 lower-case letters, digits and single dashes',
      });
    else if (RESERVED_SLUGS.has(slug))
      errors.push({ path: 'display.slug', code: 'reserved', message: 'this slug is reserved' });
  }
  return errors;
}

/** The stored form of a valid `display` input (the slug is stored in its column, not here). */
export function storedDisplay(raw: Record<string, unknown>): Record<string, unknown> {
  const d = readDisplay(raw);
  return {
    headline: d.headline,
    subline: d.subline,
    badge: d.badge,
    terms: d.terms,
    featured: d.featured,
  };
}

/**
 * Words a customer-visible promotion may not carry (D-481 / DEC-9, GLOBAL-RULES §1–2): anything about who produces
 * orders, internal margins, and countdown / flash-sale / spin-the-wheel mechanics. Matched case-insensitively in every
 * display text (th and en). A static "เหลือ n วัน" end label is the store's own, never Marketing copy.
 */
export const BLOCKED_WORDS: readonly string[] = [
  'โรงงาน',
  'factory',
  'factories',
  'partner',
  'พาร์ตเนอร์',
  'พาร์ทเนอร์',
  'กำไร',
  'margin',
  'มาร์จิ้น',
  'ทันที',
  'นับถอยหลัง',
  'countdown',
  'flash sale',
  'แฟลชเซล',
  'วงล้อ',
  'spin',
];

export interface PublishInput {
  visibility: 'public' | 'unlisted' | 'hidden';
  status: string;
  kind: string;
  systemKey: string | null;
  slug: string | null;
  display: PromotionDisplay;
}

/**
 * The publish guard (API-CHANGES-P15.md "Admin"): a promotion may be made `public` or `unlisted` only when it is an
 * active coupon or automatic promotion not owned by the system, has a slug, a Thai headline and Thai terms, and no
 * display text carries a blocked word. Returns every failed rule (empty = publishable). `hidden` always passes.
 */
export function publishErrors(p: PublishInput): DisplayFieldError[] {
  if (p.visibility === 'hidden') return [];
  const errors: DisplayFieldError[] = [];
  if (p.systemKey !== null || p.kind === 'referral')
    errors.push({ path: 'visibility', code: 'system_managed', message: 'system promotions stay hidden' });
  if (p.status !== 'active')
    errors.push({ path: 'status', code: 'not_active', message: 'activate it first' });
  if (!p.slug) errors.push({ path: 'display.slug', code: 'required', message: 'a deal page needs a slug' });
  if (!p.display.headline?.th)
    errors.push({ path: 'display.headline.th', code: 'required', message: 'a Thai headline is required' });
  if (!p.display.terms?.th)
    errors.push({ path: 'display.terms.th', code: 'required', message: 'Thai terms are required' });
  for (const key of ['headline', 'subline', 'badge', 'terms'] as const) {
    const t = p.display[key];
    for (const lang of ['th', 'en'] as const) {
      const value = t?.[lang];
      if (!value) continue;
      const lower = value.toLowerCase();
      const hit = BLOCKED_WORDS.find((w) => lower.includes(w.toLowerCase()));
      if (hit)
        errors.push({
          path: `display.${key}.${lang}`,
          code: 'blocked_word',
          message: `must not contain “${hit}”`,
        });
    }
  }
  return errors;
}
