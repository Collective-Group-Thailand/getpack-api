import { DomainException } from '../errors/domain.exception';
import { assertIfMatch, etagOf, withoutEncodingSuffix } from './etag';

describe('etag', () => {
  it('is stable and changes with the version', () => {
    expect(etagOf('id-1', 3)).toBe(etagOf('id-1', 3));
    expect(etagOf('id-1', 3)).not.toBe(etagOf('id-1', 4));
    expect(etagOf('id-1', new Date('2026-09-23T00:00:00Z'))).toMatch(/^"[\w-]{27}"$/);
  });

  const current = etagOf('id-1', 3);
  const codeOf = (fn: () => void): string | undefined => {
    try {
      fn();
      return undefined;
    } catch (error) {
      return (error as DomainException).code;
    }
  };

  it('accepts the current tag, a list containing it, or *', () => {
    expect(codeOf(() => assertIfMatch(current, current))).toBeUndefined();
    expect(codeOf(() => assertIfMatch(`"x", ${current}`, current))).toBeUndefined();
    expect(codeOf(() => assertIfMatch('*', current))).toBeUndefined();
  });

  it('rejects stale and weak tags with 412', () => {
    expect(codeOf(() => assertIfMatch(etagOf('id-1', 2), current))).toBe('concurrency.stale');
    expect(codeOf(() => assertIfMatch(`W/${current}`, current))).toBe('concurrency.stale');
  });

  it('accepts the tag a compressing proxy re-suffixed (Caddy `encode`: "-zstd", "-gzip", "-br")', () => {
    const bare = current.slice(1, -1);
    for (const suffix of ['zstd', 'gzip', 'br']) {
      expect(codeOf(() => assertIfMatch(`"${bare}-${suffix}"`, current))).toBeUndefined();
    }
    expect(withoutEncodingSuffix(`"${bare}-zstd"`)).toBe(current);
    expect(withoutEncodingSuffix(current)).toBe(current);
  });

  it('still rejects a stale tag behind the proxy suffix, and a weak one', () => {
    const stale = etagOf('id-1', 2).slice(1, -1);
    expect(codeOf(() => assertIfMatch(`"${stale}-zstd"`, current))).toBe('concurrency.stale');
    expect(codeOf(() => assertIfMatch(`W/"${current.slice(1, -1)}-gzip"`, current))).toBe(
      'concurrency.stale',
    );
  });

  it('requires the header unless told otherwise', () => {
    expect(codeOf(() => assertIfMatch(undefined, current))).toBe('concurrency.precondition_required');
    expect(codeOf(() => assertIfMatch(undefined, current, { required: false }))).toBeUndefined();
  });
});
