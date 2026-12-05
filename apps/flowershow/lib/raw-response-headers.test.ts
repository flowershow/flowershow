import { describe, expect, it } from 'vitest';
import { restrictedFileHeaders } from './raw-response-headers';

describe('restrictedFileHeaders', () => {
  it('private, nosniff and sandboxed for non-PDF', () => {
    expect(restrictedFileHeaders('image/svg+xml')).toEqual({
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'",
    });
  });

  it('no sandbox CSP for PDFs', () => {
    expect(restrictedFileHeaders('application/pdf')).not.toHaveProperty(
      'Content-Security-Policy',
    );
  });

  it('sandboxes when the content type is unknown', () => {
    expect(restrictedFileHeaders(null)).toHaveProperty(
      'Content-Security-Policy',
    );
  });
});
