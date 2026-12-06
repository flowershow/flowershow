import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  listAllObjects: vi.fn(),
}));
vi.mock('@/lib/content-store', () => ({
  getBucketName: () => 'bucket',
  getS3Client: () => ({ send: vi.fn() }),
  listAllObjects: store.listAllObjects,
}));

import {
  listRestrictedSiteIds,
  setSiteRestricted,
} from './restricted-site-markers';

beforeEach(() => {
  store.listAllObjects.mockReset();
});

describe('setSiteRestricted', () => {
  it('puts an empty _restricted/<siteId> object for restricted', async () => {
    const send = vi.fn(async () => ({}));
    await setSiteRestricted('s1', true, { send } as any);
    const cmd = (send.mock.calls[0] as any)[0];
    expect(cmd.constructor.name).toBe('PutObjectCommand');
    expect(cmd.input).toEqual({
      Bucket: 'bucket',
      Key: '_restricted/s1',
      Body: '',
    });
  });

  it('deletes the marker for public', async () => {
    const send = vi.fn(async () => ({}));
    await setSiteRestricted('s1', false, { send } as any);
    const cmd = (send.mock.calls[0] as any)[0];
    expect(cmd.constructor.name).toBe('DeleteObjectCommand');
    expect(cmd.input).toEqual({ Bucket: 'bucket', Key: '_restricted/s1' });
  });

  it('throws when storage fails', async () => {
    const send = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(
      setSiteRestricted('s1', true, { send } as any),
    ).rejects.toThrow('boom');
    await expect(
      setSiteRestricted('s1', false, { send } as any),
    ).rejects.toThrow('boom');
  });
});

describe('listRestrictedSiteIds', () => {
  it('returns site ids from the marker keys', async () => {
    store.listAllObjects.mockResolvedValue([
      { Key: '_restricted/a' },
      { Key: '_restricted/b' },
      { Key: '_restricted/' },
    ]);
    await expect(listRestrictedSiteIds()).resolves.toEqual(['a', 'b']);
    expect(store.listAllObjects).toHaveBeenCalledWith('_restricted/');
  });
});
