import { describe, expect, it } from 'vitest';
import { parseObjectPath, responseHeaders, SANDBOX_CSP } from '../../src/gate.js';

describe('parseObjectPath', () => {
  it('splits a raw key', () =>
    expect(parseObjectPath('/site1/main/raw/a/b.md')).toEqual({
      key: 'site1/main/raw/a/b.md',
      siteId: 'site1',
      gated: true,
    }));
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
  it('sandboxes everything but PDFs and marks versioned objects immutable', () => {
    const h = responseHeaders(fake('text/html'), { versioned: true });
    expect(h.get('Content-Security-Policy')).toBe(SANDBOX_CSP);
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('ETag')).toBe('"abc"');
    expect(h.get('Accept-Ranges')).toBe('bytes');
    expect(h.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    const pdf = responseHeaders(fake('application/pdf'), { versioned: false });
    expect(pdf.get('Content-Security-Policy')).toBeNull();
    expect(pdf.get('Cache-Control')).toBe('public, max-age=3600');
  });
  it('falls back to octet-stream', () =>
    expect(responseHeaders(fake(''), { versioned: false }).get('Content-Type')).toBe(
      'application/octet-stream',
    ));
});
