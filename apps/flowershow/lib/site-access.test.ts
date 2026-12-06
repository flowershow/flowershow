import { describe, expect, it, vi } from 'vitest';

vi.mock('jose', () => ({ jwtVerify: vi.fn() }));
vi.mock('@/lib/site-hmac-key', () => ({ siteKeyBytes: vi.fn() }));

import { hasSiteAccess } from './site-access';

const ctx = { session: null, headers: new Headers() };
const site = (privacyMode: string) => ({
  privacyMode,
  tokenVersion: 1,
  userId: 'owner',
});

describe('hasSiteAccess', () => {
  it('allows PUBLIC and a missing site', async () => {
    expect(await hasSiteAccess(site('PUBLIC'), 's', ctx)).toBe(true);
    expect(await hasSiteAccess(null, 's', ctx)).toBe(true);
  });
  it('fails closed for an unknown mode with no cookie', async () => {
    expect(await hasSiteAccess(site('MEMBERS'), 's', ctx)).toBe(false);
  });
});
