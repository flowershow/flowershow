import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '@/env.mjs';
import type { GitHubAPIRepoTree } from './github';

const {
  S3_ENDPOINT,
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
  S3_BUCKET_NAME,
  S3_REGION,
  S3_FORCE_PATH_STYLE,
} = env;

const s3Client = new S3Client({
  region: S3_REGION,
  endpoint: S3_ENDPOINT,
  credentials: {
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
  },
  forcePathStyle: S3_FORCE_PATH_STYLE,
});

import {
  type ContentType,
  derivedMarkdownKey,
  getContentType,
} from '@flowershow/core';

export type { ContentType };

const uploadS3Object = async ({
  key,
  file,
  contentType,
  metadata,
}: {
  key: string;
  file: Buffer;
  contentType: ContentType;
  metadata?: Record<string, string>;
}) => {
  const isMedia =
    contentType.startsWith('image/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('audio/');
  const maxAge = isMedia ? 300 : 0;
  return s3Client.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      Body: file,
      ContentType: contentType,
      CacheControl: `max-age=${maxAge}, must-revalidate`,
      ...(metadata && { Metadata: metadata }),
    }),
  );
};

const deleteS3Object = async (key: string) => {
  return s3Client.send(
    new DeleteObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
    }),
  );
};

const fetchS3Object = async (key: string) => {
  return await s3Client.send(
    new GetObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
    }),
  );
};

const emptyS3Directory = async (dir: string) => {
  const listedObjects = await s3Client.send(
    new ListObjectsV2Command({
      Bucket: S3_BUCKET_NAME,
      Prefix: dir,
    }),
  );

  // Return early if no contents or empty contents
  if (!listedObjects.Contents || listedObjects.Contents.length === 0) return;

  const objectsToDelete = listedObjects.Contents.map(({ Key }) => ({
    Key: Key || '', // Ensure Key is never undefined
  })).filter(({ Key }) => Key !== ''); // Filter out any empty keys

  // Only send delete command if we have objects to delete
  if (objectsToDelete.length > 0) {
    const { Errors } = await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: S3_BUCKET_NAME,
        Delete: {
          Objects: objectsToDelete,
          Quiet: false,
        },
      }),
    );
    // Per-key failures come back in a 200 response.
    if (Errors?.length) {
      throw new Error(
        `Failed to delete ${Errors.length} objects under ${dir}: ${Errors[0]?.Code}`,
      );
    }
  }

  if (listedObjects.IsTruncated) await emptyS3Directory(dir);
};

export { getContentType };

export const uploadFile = async ({
  projectId,
  path,
  content,
  extension,
  publishId,
}: {
  projectId: string;
  path: string;
  content: Buffer;
  extension: string;
  publishId?: string;
}) => {
  return uploadS3Object({
    key: `${projectId}/main/raw/${path}`,
    file: content,
    contentType: getContentType(extension),
    metadata: publishId ? { 'publish-id': publishId } : undefined,
  });
};

export const fetchFile = async ({
  projectId,
  path,
}: {
  projectId: string;
  path: string;
}) => {
  try {
    const response = await fetchS3Object(`${projectId}/main/raw/${path}`);
    return (await response.Body?.transformToString()) || null;
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    throw err;
  }
};

/** Restricted-site files up to this size stream through the app; larger ones redirect to a presigned URL. */
export const RAW_STREAM_MAX_BYTES = 20 * 1024 * 1024;

/** A file's body as a web stream plus its metadata, by full storage key; null when missing. */
export const fetchFileStream = async (
  key: string,
): Promise<{
  body: ReadableStream<Uint8Array>;
  contentType: string | null;
  contentLength: number | null;
  etag: string | null;
} | null> => {
  try {
    const response = await fetchS3Object(key);
    if (!response.Body) return null;
    return {
      body: response.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      contentType: response.ContentType ?? null,
      contentLength: response.ContentLength ?? null,
      etag: response.ETag ?? null,
    };
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    throw err;
  }
};

/** A site file's bytes (e.g. an image for a social card); null when missing or over `maxBytes`. */
export const fetchFileBytes = async ({
  projectId,
  path,
  maxBytes,
}: {
  projectId: string;
  path: string;
  maxBytes: number;
}): Promise<Buffer | null> => {
  try {
    const response = await fetchS3Object(`${projectId}/main/raw/${path}`);
    if ((response.ContentLength ?? 0) > maxBytes) return null;
    const bytes = await response.Body?.transformToByteArray();
    return bytes && bytes.byteLength <= maxBytes ? Buffer.from(bytes) : null;
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    throw err;
  }
};

/**
 * The Markdown converted from a Word document (`path` is the `.docx` path,
 * `sha` its Blob sha), or null if the conversion has not been stored.
 */
export const fetchDerivedMarkdown = async ({
  projectId,
  path,
  sha,
}: {
  projectId: string;
  path: string;
  sha: string;
}) => {
  try {
    const response = await fetchS3Object(
      derivedMarkdownKey(projectId, path, sha),
    );
    return (await response.Body?.transformToString()) || null;
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    throw err;
  }
};

export const deleteFile = async ({
  projectId,
  path,
}: {
  projectId: string;
  path: string;
}) => {
  return deleteS3Object(`${projectId}/main/raw/${path}`);
};

export const deleteProject = async (projectId: string) => {
  await emptyS3Directory(`${projectId}/`);
};

export const uploadTree = async ({
  projectId,
  tree,
}: {
  projectId: string;
  tree: GitHubAPIRepoTree;
}) => {
  return uploadS3Object({
    key: `${projectId}/main/_tree`,
    file: Buffer.from(JSON.stringify(tree)),
    contentType: 'application/json',
  });
};

export const fetchTree = async (projectId: string) => {
  const response = await fetchS3Object(`${projectId}/main/_tree`);
  const tree = await response.Body?.transformToString();
  return tree ? (JSON.parse(tree) as GitHubAPIRepoTree) : null;
};

/**
 * Generate a presigned URL for uploading a file directly to R2
 * @param key - The S3 key for the file
 * @param expiresIn - Expiration time in seconds (default: 3600 = 1 hour)
 * @param contentType - Optional content type for the file
 * @returns Presigned URL for PUT request
 */
export const generatePresignedUploadUrl = async (
  key: string,
  expiresIn: number = 3600,
  contentType?: ContentType,
  metadata?: Record<string, string>,
  unhoistableHeaders?: Set<string>,
): Promise<string> => {
  const isMedia =
    contentType?.startsWith('image/') ||
    contentType?.startsWith('video/') ||
    contentType?.startsWith('audio/');
  const maxAge = isMedia ? 300 : 0;

  // NOTE: the presigner only signs `host` and hoisted/unhoistable x-amz-*
  // headers. ContentType and CacheControl below are NOT signed or put in the
  // URL, so they have no effect: the stored object gets whatever headers the
  // client sends (the CLI sends only Content-Type). Stale CDN copies are
  // avoided by the content-versioned redirect in /api/raw (flowershow-2c6).
  const command = new PutObjectCommand({
    Bucket: S3_BUCKET_NAME,
    Key: key,
    ...(contentType && {
      ContentType: contentType,
      CacheControl: `max-age=${maxAge}, must-revalidate`,
    }),
    ...(metadata && { Metadata: metadata }),
  });

  return getSignedUrl(s3Client, command, { expiresIn, unhoistableHeaders });
};

/**
 * Generate a presigned URL for reading (GET) a file from R2.
 * Used for password-protected sites so we can redirect to a
 * time-limited URL without proxying the body.
 *
 * @param key - The S3 key for the file
 * @param expiresIn - Expiration time in seconds (default: 300 = 5 minutes)
 * @returns Presigned URL for GET request
 */
export const generatePresignedGetUrl = async (
  key: string,
  expiresIn: number = 300,
): Promise<string> => {
  const command = new GetObjectCommand({
    Bucket: S3_BUCKET_NAME,
    Key: key,
  });

  return getSignedUrl(s3Client, command, { expiresIn });
};

/**
 * Get the S3 client instance (for advanced usage)
 */
export const getS3Client = () => s3Client;

/**
 * Get the bucket name
 */
export const getBucketName = () => S3_BUCKET_NAME;

/**
 * Copy an S3 object to a new key (server-side copy, no bandwidth used)
 */
export const copyS3Object = async (sourceKey: string, destKey: string) => {
  return s3Client.send(
    new CopyObjectCommand({
      Bucket: S3_BUCKET_NAME,
      CopySource: encodeURIComponent(`${S3_BUCKET_NAME}/${sourceKey}`),
      Key: destKey,
    }),
  );
};

/**
 * List all objects with a given prefix (handles pagination)
 */
export const listAllObjects = async (prefix: string) => {
  const objects: { Key: string }[] = [];
  let continuationToken: string | undefined;

  do {
    const response = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: S3_BUCKET_NAME,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    if (response.Contents) {
      objects.push(
        ...response.Contents.filter((o) => o.Key).map((o) => ({ Key: o.Key! })),
      );
    }
    continuationToken = response.NextContinuationToken;
  } while (continuationToken);

  return objects;
};

/**
 * Migrate all content from a branch path to /main/ path
 * Used for migrating sites that were using non-main branches
 */
export const migrateBranchToMain = async (
  siteId: string,
  fromBranch: string,
) => {
  const oldPrefix = `${siteId}/${fromBranch}/`;
  const objects = await listAllObjects(oldPrefix);

  for (const obj of objects) {
    const newKey = obj.Key.replace(
      `${siteId}/${fromBranch}/`,
      `${siteId}/main/`,
    );
    await copyS3Object(obj.Key, newKey);
    await deleteS3Object(obj.Key);
  }

  return objects.length;
};
