import { describe, expect, it } from 'vitest';
import {
  cappedCacheControl,
  isRestricted,
  VERDICT_TTL_MS,
  verdicts,
  parseObjectPath,
  responseHeaders,
  SANDBOX_CSP,
} from '../../src/gate.js';

describe('parseObjectPath', () => {
  it('splits a raw key', () =>
    expect(parseObjectPath('/site1/main/raw/a/b.md')).toEqual({
      key: 'site1/main/raw/a/b.md',
      siteId: 'site1',
      gated: true,
    }));
  it('everything but assets is gated, including old raw/ layouts', () =>
    expect(parseObjectPath('/site1/master/raw/x.md').gated).toBe(true));
  it('assets are not gated', () =>
    expect(parseObjectPath('/site1/assets/logo.png').gated).toBe(false));
  it('encoded id is decoded; double slash, dot segments and bad encoding are rejected', () => {
    expect(parseObjectPath('/%73ite1/main/raw/x.md')).toEqual({
      key: 'site1/main/raw/x.md',
      siteId: 'site1',
      gated: true,
    });
    expect(parseObjectPath('//site1/main/raw/x.md')).toBeNull();
    expect(parseObjectPath('/site1//main/raw/x.md')).toBeNull();
    expect(parseObjectPath('/site1/main/../x')).toBeNull();
    expect(parseObjectPath('/site1/main/%2e%2e/x')).toBeNull();
    expect(parseObjectPath('/site1/main/./x')).toBeNull();
    expect(parseObjectPath('/_restricted/site1')).toBeNull();
    expect(parseObjectPath('/%5Frestricted/site1')).toBeNull();
    expect(parseObjectPath('/%E0%A4%A')).toBeNull();
  });
  it('root and single segment are not keys', () => {
    expect(parseObjectPath('/')).toBeNull();
    expect(parseObjectPath('/site1')).toBeNull();
  });
});

const fake = (ct) => ({
  ct,
  httpEtag: '"abc"',
  size: 5,
  writeHttpMetadata(h) {
    if (this.ct) h.set('Content-Type', this.ct);
  },
});

describe('responseHeaders', () => {
  it('sandboxes everything but PDFs, uses a one-hour TTL and CORS', () => {
    const h = responseHeaders(fake('text/html'));
    expect(h.get('Content-Security-Policy')).toBe(SANDBOX_CSP);
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('ETag')).toBe('"abc"');
    expect(h.get('Accept-Ranges')).toBe('bytes');
    expect(h.get('Cache-Control')).toBe('public, max-age=3600');
    expect(h.get('Access-Control-Allow-Origin')).toBe('*');
    expect(h.get('Access-Control-Expose-Headers')).toBe('Content-Range, Content-Length, ETag, Accept-Ranges');
    const pdf = responseHeaders(fake('application/pdf'));
    expect(pdf.get('Content-Security-Policy')).toBeNull();
    expect(pdf.get('Cache-Control')).toBe('public, max-age=3600');
  });
  it('falls back to octet-stream', () =>
    expect(responseHeaders(fake('')).get('Content-Type')).toBe(
      'application/octet-stream',
    ));
});

describe('cappedCacheControl', () => {
  it('keeps an upload max-age of an hour or less', () => {
    expect(cappedCacheControl('max-age=0, must-revalidate')).toBe('max-age=0, must-revalidate');
    expect(cappedCacheControl('max-age=300, must-revalidate')).toBe('max-age=300, must-revalidate');
    expect(cappedCacheControl('max-age=3600, must-revalidate')).toBe('max-age=3600, must-revalidate');
  });
  it('caps longer, immutable or missing values at an hour', () => {
    expect(cappedCacheControl('max-age=31536000, immutable')).toBe('public, max-age=3600');
    expect(cappedCacheControl('max-age=3601')).toBe('public, max-age=3600');
    expect(cappedCacheControl('max-age=60, immutable')).toBe('public, max-age=3600');
    expect(cappedCacheControl('s-maxage=10')).toBe('public, max-age=3600');
    expect(cappedCacheControl(null)).toBe('public, max-age=3600');
  });
  it('rejects client-chosen extra directives', () => {
    expect(cappedCacheControl('max-age=300, s-maxage=99999')).toBe('public, max-age=3600');
    expect(cappedCacheControl('max-age=0, stale-while-revalidate=99999')).toBe('public, max-age=3600');
    expect(cappedCacheControl('max-age=0, max-age=99999')).toBe('public, max-age=3600');
    expect(cappedCacheControl('max-age=300, must-revalidate, s-maxage=9')).toBe('public, max-age=3600');
  });
});

describe('isRestricted verdict cache', () => {
  it('reuses a verdict within the TTL and re-checks after it', async () => {
    verdicts.clear();
    let marked = false;
    let heads = 0;
    const bucket = { head: async () => (heads++, marked ? {} : null) };
    expect(await isRestricted(bucket, 's', 1000)).toBe(false);
    marked = true;
    expect(await isRestricted(bucket, 's', 1000 + VERDICT_TTL_MS - 1)).toBe(false);
    expect(heads).toBe(1);
    expect(await isRestricted(bucket, 's', 1000 + VERDICT_TTL_MS)).toBe(true);
    expect(heads).toBe(2);
  });
});
