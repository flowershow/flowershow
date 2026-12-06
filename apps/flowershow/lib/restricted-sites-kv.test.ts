import { beforeEach, describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({
  env: {
    CLOUDFLARE_API_TOKEN: 'tok' as string | undefined,
    NEXT_PUBLIC_VERCEL_ENV: 'production' as string | undefined,
  },
}));
vi.mock('@/env.mjs', () => envMock);
vi.mock('@/lib/restricted-sites-kv-config', () => ({
  CLOUDFLARE_ACCOUNT_ID: 'acct',
  RESTRICTED_SITES_KV_NAMESPACE_ID: 'ns1',
}));

import {
  listRestrictedSiteIds,
  setSiteRestricted,
} from './restricted-sites-kv';

const res = (status: number, body: unknown = { success: true }) =>
  new Response(JSON.stringify(body), { status });
const BASE =
  'https://api.cloudflare.com/client/v4/accounts/acct/storage/kv/namespaces/ns1';

beforeEach(() => {
  envMock.env.CLOUDFLARE_API_TOKEN = 'tok';
  envMock.env.NEXT_PUBLIC_VERCEL_ENV = 'production';
});

describe('setSiteRestricted', () => {
  it('PUTs "1" for restricted and DELETEs for public', async () => {
    const f = vi.fn(async () => res(200));
    await setSiteRestricted('a/b', true, f as any);
    expect(f).toHaveBeenLastCalledWith(`${BASE}/values/a%2Fb`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'text/plain' },
      body: '1',
      signal: expect.any(AbortSignal),
    });
    await setSiteRestricted('s1', false, f as any);
    expect(f).toHaveBeenLastCalledWith(`${BASE}/values/s1`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer tok' },
      signal: expect.any(AbortSignal),
    });
  });

  it('treats a 404 on DELETE as success', async () => {
    const f = vi.fn(async () => res(404, { success: false }));
    await expect(
      setSiteRestricted('s1', false, f as any),
    ).resolves.toBeUndefined();
  });

  it('throws on a 500 with the Cloudflare message', async () => {
    const f = vi.fn(async () => res(500, { errors: [{ message: 'boom' }] }));
    await expect(setSiteRestricted('s1', true, f as any)).rejects.toThrow(
      /500.*boom/,
    );
    await expect(setSiteRestricted('s1', false, f as any)).rejects.toThrow(
      /500/,
    );
  });

  it('passes a timeout signal and throws when the fetch aborts', async () => {
    const f = vi.fn(async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    await expect(setSiteRestricted('s1', true, f as any)).rejects.toThrow(
      'timed out',
    );
    expect((f.mock.calls[0] as any)[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('throws in production when the token is missing, warns once elsewhere', async () => {
    const f = vi.fn();
    envMock.env.CLOUDFLARE_API_TOKEN = undefined;
    await expect(setSiteRestricted('s1', true, f as any)).rejects.toThrow(
      'Restricted-sites KV is not configured',
    );
    envMock.env.NEXT_PUBLIC_VERCEL_ENV = 'preview';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await setSiteRestricted('s1', true, f as any);
    await setSiteRestricted('s1', true, f as any);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(f).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('listRestrictedSiteIds', () => {
  it('pages through the cursor', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        res(200, { result: [{ name: 'a' }], result_info: { cursor: 'c1' } }),
      )
      .mockResolvedValueOnce(
        res(200, { result: [{ name: 'b' }], result_info: { cursor: '' } }),
      );
    await expect(listRestrictedSiteIds(f as any)).resolves.toEqual(['a', 'b']);
    expect(f.mock.calls[0]![0]).toBe(`${BASE}/keys`);
    expect(f.mock.calls[1]![0]).toBe(`${BASE}/keys?cursor=c1`);
  });
});
