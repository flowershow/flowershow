import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteProject } from './content-store';

describe('deleteProject', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A bucket with S3's limit of 1,000 keys per call; `locked` can't be deleted. */
  const fakeBucket = (keys: string[], locked: string[] = []) => {
    const objects = new Set(keys);
    vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (
      command: unknown,
    ) => {
      if (command instanceof ListObjectsV2Command) {
        const { Prefix = '', ContinuationToken = '' } = command.input;
        const found = [...objects]
          .filter((k) => k.startsWith(Prefix) && k > ContinuationToken)
          .sort();
        const page = found.slice(0, 1000);
        return {
          Contents: page.map((Key) => ({ Key })),
          NextContinuationToken:
            found.length > 1000 ? page[page.length - 1] : undefined,
        };
      }
      if (command instanceof DeleteObjectsCommand) {
        const wanted = (command.input.Delete?.Objects ?? []).map(
          ({ Key = '' }) => Key,
        );
        if (wanted.length > 1000) throw new Error('MalformedXML');
        for (const key of wanted) {
          if (!locked.includes(key)) objects.delete(key);
        }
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
  const files = Array.from({ length: 2500 }, (_, i) => `s1/${i}`);

  it('deletes every page of a site and no other site', async () => {
    const objects = fakeBucket([...files, 's10/a']);
    await deleteProject('s1');
    expect([...objects]).toEqual(['s10/a']);
  });

  it('deletes the rest and then throws when storage refuses a file', async () => {
    const objects = fakeBucket(files, ['s1/0']);
    await expect(deleteProject('s1')).rejects.toThrow(
      /1 objects.*InternalError/,
    );
    expect([...objects]).toEqual(['s1/0']);
  });
});
