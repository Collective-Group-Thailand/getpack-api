import { createHash } from 'node:crypto';

import { DomainException } from '../errors/domain.exception';

export type EtagSource = string | number | Date;

/**
 * Strong ETag for an aggregate version (contract §3 "Concurrency"). Pass what changes on every
 * update — typically `(publicId, version)` or `(publicId, updatedAt)`.
 */
export function etagOf(...parts: EtagSource[]): string {
  const raw = parts.map((part) => (part instanceof Date ? part.toISOString() : String(part))).join('|');
  return `"${createHash('sha256').update(raw).digest('base64url').slice(0, 27)}"`;
}

/**
 * The suffix a compressing reverse proxy appends inside the quotes of an ETag it re-encodes: Caddy's
 * `encode zstd gzip` on the hosted stacks turns `"abc"` into `"abc-zstd"` / `"abc-gzip"` (`-br` for Brotli).
 * A browser echoes that tag back as `If-Match`, so it is read as the tag without the suffix — the
 * representation changed, the resource version did not.
 */
const ENCODING_SUFFIX = /^"(.+)-(zstd|gzip|br)"$/;

/** The tag as the API issued it: strips a proxy's content-encoding suffix (`"abc-zstd"` → `"abc"`). */
export function withoutEncodingSuffix(tag: string): string {
  const match = ENCODING_SUFFIX.exec(tag);
  return match ? `"${match[1]}"` : tag;
}

/**
 * Checks an `If-Match` header against the current ETag:
 * missing → 428 `concurrency.precondition_required` (unless `required: false`);
 * no listed tag matches → 412 `concurrency.stale`. Weak tags (`W/`) never match (strong comparison). A tag carrying a
 * reverse proxy's content-encoding suffix matches the tag it was made from ({@link withoutEncodingSuffix}).
 */
export function assertIfMatch(
  ifMatch: string | string[] | undefined,
  currentEtag: string,
  options: { required?: boolean } = {},
): void {
  const header = Array.isArray(ifMatch) ? ifMatch.join(',') : ifMatch;
  if (header === undefined || header.trim() === '') {
    if (options.required ?? true) throw new DomainException('concurrency.precondition_required');
    return;
  }
  const tags = header.split(',').map((tag) => tag.trim());
  const matches = (tag: string) => tag === currentEtag || withoutEncodingSuffix(tag) === currentEtag;
  if (tags.includes('*') || tags.some(matches)) return;
  throw new DomainException('concurrency.stale');
}
