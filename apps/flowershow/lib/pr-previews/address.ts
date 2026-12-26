import { createHmac } from 'node:crypto';
import { env } from '@/env.mjs';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 characters

/**
 * A preview's subdomain: `{live subdomain}-pr-{number}-{8 characters}`, at most
 * 63 characters. The ending comes from a server secret, so it cannot be guessed,
 * and stays the same when a pull request is reopened after its preview is gone.
 */
export function previewSubdomain(
  site: { id: string; subdomain: string },
  prNumber: number,
): string {
  const digest = createHmac('sha256', env.SITE_ACCESS_JWT_SECRET)
    .update(`pr-preview:${site.id}:${prNumber}`)
    .digest();
  const code = [...digest.subarray(0, 8)].map((b) => ALPHABET[b % 32]).join('');
  const ending = `-pr-${prNumber}-${code}`;
  const base = site.subdomain.slice(0, 63 - ending.length).replace(/-+$/, '');
  return `${base}${ending}`;
}
