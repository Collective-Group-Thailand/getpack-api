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
