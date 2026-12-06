import {
  DeleteObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  getBucketName,
  getS3Client,
  listAllObjects,
} from '@/lib/content-store';

/**
 * The r2.flowershow.app gate Worker (apps/r2-gate-worker) 404s a restricted
 * site's files when the object `_restricted/<siteId>` exists in the bucket.
 * The marker lives outside `<siteId>/` so emptying a site's directory (e.g. on
 * a rootDir change) cannot drop it.
 */
export const MARKER_PREFIX = '_restricted/';

const markerKey = (siteId: string) => `${MARKER_PREFIX}${siteId}`;

/**
 * Marks `siteId` restricted (puts an empty marker object) or public (deletes
 * it; deleting a missing key is fine). Throws on a storage error.
 */
export async function setSiteRestricted(
  siteId: string,
  restricted: boolean,
  client: Pick<S3Client, 'send'> = getS3Client(),
): Promise<void> {
  const params = { Bucket: getBucketName(), Key: markerKey(siteId) };
  if (restricted) {
    await client.send(new PutObjectCommand({ ...params, Body: '' }));
  } else {
    await client.send(new DeleteObjectCommand(params));
  }
}

/** Lists the site id of every marker object. */
export async function listRestrictedSiteIds(): Promise<string[]> {
  const objects = await listAllObjects(MARKER_PREFIX);
  return objects
    .map((o) => o.Key.slice(MARKER_PREFIX.length))
    .filter((id) => id !== '');
}
