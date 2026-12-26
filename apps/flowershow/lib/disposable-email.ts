/**
 * Throwaway email domains, refused when someone creates an account with an
 * email link (they are used to mass-publish SEO spam).
 *
 * The list is community-maintained and updated daily. Each instance downloads
 * it on first use and refreshes it every 12 hours; only the list is fetched, no
 * address leaves our servers. If the download fails we use the last copy, or
 * just BLOCKED_DOMAINS: an outage must not stop people from signing up.
 */

const LIST_URL =
  'https://cdn.jsdelivr.net/gh/disposable/disposable-email-domains@master/domains.txt';
const REFRESH_MS = 12 * 60 * 60 * 1000;

/** Domains used for spam on Flowershow that the public list misses. */
const BLOCKED_DOMAINS = new Set(['babiloo-project.org', 'gmali.top']);

/**
 * Never blocked, whatever the public list says: the largest mail providers and
 * the privacy-alias services real people use. Add false positives here.
 */
const ALLOWED_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  // Aliases: Apple Hide My Email, Firefox Relay, DuckDuckGo, SimpleLogin,
  // Proton Pass, addy.io
  'privaterelay.appleid.com',
  'mozmail.com',
  'duck.com',
  'simplelogin.com',
  'aleeas.com',
  'slmail.me',
  'passmail.net',
  'anonaddy.com',
  'anonaddy.me',
]);

export const DISPOSABLE_EMAIL_MESSAGE =
  'This looks like a temporary email address. Please use a permanent one, or sign in with Google or GitHub.';

// Newline-delimited (`\na.com\nb.com\n`) and searched as text: cheaper than
// building a Set of 110k strings on every cold start.
let list = '';
let fetchedAt = Number.NEGATIVE_INFINITY;

async function refreshList(now: number) {
  if (now - fetchedAt < REFRESH_MS) return;
  try {
    const res = await fetch(LIST_URL, {
      cache: 'no-store', // too big for the Next.js data cache
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = `\n${await res.text()}\n`;
    fetchedAt = now;
  } catch (err) {
    console.error('Disposable email list refresh failed:', err);
  }
}

/** Whether the email's domain, or a parent of it, is a throwaway one. */
export async function isDisposableEmail(
  email: string,
  now = Date.now(),
): Promise<boolean> {
  await refreshList(now);
  const labels = email
    .slice(email.lastIndexOf('@') + 1)
    .toLowerCase()
    .split('.');
  // mail.a.com, then a.com: spammers can add subdomains at no cost.
  for (let i = 0; i < labels.length - 1; i++) {
    const domain = labels.slice(i).join('.');
    if (ALLOWED_DOMAINS.has(domain)) return false;
    if (BLOCKED_DOMAINS.has(domain) || list.includes(`\n${domain}\n`)) {
      return true;
    }
  }
  return false;
}
