/**
 * A safe same-site return path: starts with a single `/`, no scheme or host,
 * no backslashes or control characters (browsers treat `/\evil.com` as
 * `//evil.com`). Anything else becomes `/`. Never returns an absolute URL.
 */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw || raw.length > 2048) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return '/';
  try {
    const base = 'http://return.invalid';
    const url = new URL(raw, base);
    if (url.origin !== base) return '/';
    // Dot segments resolve after the checks above: `/.//evil.com`,
    // `/x/..//evil.com` and `/%2e%2e//evil.com` all become `//evil.com`,
    // which a browser reads as another host. Check the resolved path again.
    if (url.pathname.startsWith('//') || url.pathname.includes('\\'))
      return '/';
    // Never bounce back into the handshake itself, or into the sign-in page
    // (a reader sent to `/_login?returnTo=/_login` would loop).
    if (
      url.pathname.startsWith('/_flowershow/owner/') ||
      url.pathname.startsWith('/_flowershow/site/') ||
      url.pathname === '/_login' ||
      url.pathname.startsWith('/_login/')
    )
      return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}
