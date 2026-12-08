import { describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
  },
}));

import { GET } from './route';

async function page(setupAction?: string, error?: string) {
  const url = new URL(
    'https://cloud.flowershow.app/api/github-app/callback-success',
  );
  if (setupAction) url.searchParams.set('setup_action', setupAction);
  if (error) url.searchParams.set('error', error);
  const res = await GET(new Request(url));
  return res.text();
}

describe('GET /api/github-app/callback-success', () => {
  it('tells a non-owner their request went to an org owner, and does not claim success', async () => {
    const html = await page('request');
    expect(html).toContain('Request sent');
    expect(html).toMatch(/organi[sz]ation owner/i);
    expect(html).not.toContain('GitHub Connected!');
    // The dashboard listeners refresh on this message type; a request must not trigger it.
    expect(html).not.toContain('github-app-installed');
  });

  it('shows success and notifies the opener for an install', async () => {
    const html = await page('install');
    expect(html).toContain('GitHub Connected!');
    expect(html).toContain('github-app-installed');
  });

  it('explains an unverified installation and does not claim success', async () => {
    const html = await page(undefined, 'unverified_installation');
    expect(html).toContain('Could not connect');
    expect(html).toMatch(/organi[sz]ation owner/i);
    expect(html).not.toContain('GitHub Connected!');
    expect(html).not.toContain('github-app-installed');
  });

  it('asks the user to sign in again on a session mismatch', async () => {
    const html = await page('install', 'session_mismatch');
    expect(html).toContain('Could not connect');
    expect(html).toMatch(/sign(ed)? in/i);
    expect(html).not.toContain('github-app-installed');
  });

  it('ignores an unknown error value rather than reflecting it', async () => {
    const html = await page('install', '<script>x</script>');
    expect(html).not.toContain('<script>x</script>');
  });
});
