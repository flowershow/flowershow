const MAX_LENGTH = 254; // RFC 5321

// Some invisible characters count as letters or marks, so check them apart.
const INVISIBLE = /[\p{C}\p{Default_Ignorable_Code_Point}]/u;
const LOCAL_PART = /^[^\s<>()[\]\\,;:"]{1,64}$/u;
// `·`: Catalan domains such as col·legi.cat
const LABEL = /^(?!-)[\p{L}\p{M}\p{N}·-]{1,63}(?<!-)$/u;
const LAST_LABEL = /^(?!\d+$).{2,}$/u;

function isPossibleAddress(email: string): boolean {
  const [local = '', domain = '', ...rest] = email.split('@');
  const labels = domain.split('.');
  return (
    rest.length === 0 &&
    !INVISIBLE.test(email) &&
    LOCAL_PART.test(local) &&
    labels.length > 1 &&
    labels.every((label) => LABEL.test(label)) &&
    LAST_LABEL.test(labels.at(-1) ?? '')
  );
}

/**
 * The bare address in lower case; throws on anything else.
 *
 * NextAuth's default accepts `Name<a@b.com>`, which mail APIs deliver to
 * a@b.com. One inbox could then pass as many addresses and get around checks on
 * the domain or on recent links.
 *
 * Refuses only what can never receive mail. Unusual addresses such as
 * `a..b@docomo.ne.jp` or `müller@web.de` pass: they may belong to an account,
 * and refusing them would lock its owner out.
 */
export function normalizeEmail(raw: string): string {
  const email = raw.normalize('NFKC').trim().toLowerCase();
  if (email.length > MAX_LENGTH || !isPossibleAddress(email)) {
    throw new Error('Invalid email address format.');
  }
  return email;
}
