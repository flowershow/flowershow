const MAX_LENGTH = 254; // RFC 5321

/**
 * The bare address in lower case; throws on anything else.
 *
 * NextAuth's default accepts `Name<a@b.com>`, which mail APIs deliver to
 * a@b.com. One inbox could then pass as many addresses and get around checks on
 * the domain or on recent links.
 */
export function normalizeEmail(raw: string): string {
  const email = raw.normalize('NFKC').trim().toLowerCase();
  const [local, domain, ...rest] = email.split('@');
  if (
    email.length > MAX_LENGTH ||
    /[\s<>()[\]\\,;:"]/.test(email) ||
    !local ||
    !domain?.includes('.') ||
    domain.endsWith('.') ||
    rest.length > 0
  ) {
    throw new Error('Invalid email address format.');
  }
  return email;
}
