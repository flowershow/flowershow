import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteProject } from './content-store';

describe('deleteProject', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A bucket that lists two keys per page and refuses to delete `locked`. */
  const fakeBucket = (keys: string[], locked: string[] = []) => {
    const objects = new Set(keys);
    vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (
      command: unknown,
    ) => {
      if (command instanceof ListObjectsV2Command) {
        const found = [...objects].filter((k) =>
          k.startsWith(command.input.Prefix ?? ''),
        );
        return {
          Contents: found.slice(0, 2).map((Key) => ({ Key })),
          IsTruncated: found.length > 2,
        };
      }
      if (command instanceof DeleteObjectsCommand) {
        const wanted = command.input.Delete?.Objects?.map((o) => o.Key!) ?? [];
        for (const key of wanted)
          if (!locked.includes(key)) objects.delete(key);
        return {
          Errors: wanted
            .filter((k) => locked.includes(k))
            .map((Key) => ({ Key, Code: 'InternalError' })),
        };
      }
      throw new Error('Unexpected command');
    }) as never);
    return objects;
  };

  it('deletes every page of a site and no other site', async () => {
    const objects = fakeBucket([
      's1/a',
      's1/b',
      's1/c',
      's1/d',
      's1/e',
      's10/a',
    ]);
    await deleteProject('s1');
    expect([...objects]).toEqual(['s10/a']);
  });

  it('throws when storage reports that some files were not deleted', async () => {
    fakeBucket(['s1/a', 's1/b'], ['s1/b']);
    await expect(deleteProject('s1')).rejects.toThrow(/InternalError/);
  });
});
