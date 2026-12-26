/**
 * Where NextAuth may send the user after sign-in. Only our own first-party
 * hosts are allowed, not every *.flowershow.app subdomain: some of those
 * (e.g. r2.flowershow.app) serve user-uploaded content.
 */
export function resolveAuthRedirect({
  url,
  baseUrl,
  allowedHosts,
}: {
  url: string;
  baseUrl: string;
  allowedHosts: string[];
}): string {
  try {
    const redirectUrl = new URL(url, baseUrl);
    if (!['https:', 'http:'].includes(redirectUrl.protocol)) return baseUrl;
    if (redirectUrl.origin === new URL(baseUrl).origin) {
      return redirectUrl.href;
    }
    if (allowedHosts.includes(redirectUrl.host)) {
      return redirectUrl.href;
    }
    return baseUrl;
  } catch {
    return baseUrl;
  }
}

/** NextAuth's error code for an email link that was already used or expired. */
const LINK_ERROR = 'Verification';

/**
 * NextAuth sends a used or expired email link to its error page and drops the
 * address the person was signing in to. The link itself still carries it, as
 * `callbackUrl`: returns the login page URL with the error and that address,
 * or null when `location` is not that error or the address is not ours.
 */
export function failedEmailLinkLogin({
  requestUrl,
  location,
  baseUrl,
  allowedHosts,
}: {
  requestUrl: string;
  location: string;
  baseUrl: string;
  allowedHosts: string[];
}): string | null {
  const request = new URL(requestUrl);
  if (request.pathname !== '/api/auth/callback/email') return null;
  const error = new URL(location, baseUrl).searchParams.get('error');
  if (error !== LINK_ERROR) return null;

  const wanted = request.searchParams.get('callbackUrl');
  if (!wanted) return null;
  const callbackUrl = resolveAuthRedirect({
    url: wanted,
    baseUrl,
    allowedHosts,
  });
  // The fallback for an address we refuse: nothing worth carrying.
  if (callbackUrl === baseUrl) return null;

  const login = new URL('/login', baseUrl);
  login.searchParams.set('error', LINK_ERROR);
  login.searchParams.set('callbackUrl', callbackUrl);
  return login.href;
}

/**
 * Where the login page sends someone who is already signed in: home, or for a
 * used or expired email link the address it was for. Only for that error: the
 * pages that send people to /login never set it, so a page that does not
 * accept the session cannot bounce them back here forever.
 */
export function signedInLoginTarget({
  params,
  baseUrl,
  allowedHosts,
}: {
  params: URLSearchParams;
  baseUrl: string;
  allowedHosts: string[];
}): string {
  const callbackUrl = params.get('callbackUrl');
  const home = new URL('/', baseUrl).href;
  if (params.get('error') !== LINK_ERROR || !callbackUrl) return home;
  return resolveAuthRedirect({ url: callbackUrl, baseUrl: home, allowedHosts });
}
