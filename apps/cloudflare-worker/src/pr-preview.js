import { NonRetryableError } from 'cloudflare:workflows';
import { hashGitBlobStream } from './github.js';
import { reportToApp } from './report-to-app.js';
import { openFileStream } from './storage.js';

/**
 * Pull request previews (docs/plans/2026-12-26-branch-previews.md). A preview is
 * a temporary Site row with `preview_pr_number` set; its builds are ordinary
 * GitHub syncs of its own site id, with `previewPublishId` in the payload.
 */

const MAX_PREVIEW_FILES = 5000;
const MAX_PREVIEW_BYTES = 1024 * 1024 * 1024;

// Matched by message: an error's class and name can be lost between a workflow
// step and the code around it.
/** This build should not go on: the preview ended, or a newer build took over. */
const SUPERSEDED = 'This preview build is no longer the current one.';
const TOO_LARGE = 'The site is too large to preview.';

export const isSupersededPreview = (err) =>
  Boolean(err?.message?.includes(SUPERSEDED));

/**
 * The site's row as the guards below need it, or undefined. Merging to main
 * deploys this worker and the app separately, so the preview columns may not
 * exist yet: every site is a live one then, and live syncs must carry on.
 */
export async function getSyncSite(sql, siteId) {
  try {
    const [site] = await sql`
      SELECT id, preview_pr_number, preview_of_id, preview_publish_id
      FROM "Site" WHERE id = ${siteId}
    `;
    return site;
  } catch (err) {
    if (err?.code !== '42703') throw err; // Postgres: undefined column
    const [site] = await sql`SELECT id FROM "Site" WHERE id = ${siteId}`;
    return site;
  }
}

/**
 * Refuse a sync whose kind does not match its site, so a mistake in the caller
 * can never put a pull request on a live site. `site` has `preview_pr_number`.
 */
export function assertSyncMatchesSite(site, previewPublishId) {
  const isPreview = site.preview_pr_number != null;
  if (isPreview !== Boolean(previewPublishId)) {
    throw new NonRetryableError(
      isPreview
        ? 'A preview can only be built from its pull request.'
        : 'A pull request preview cannot be built on a live site.',
    );
  }
}

/** Throws unless `publishId` is still the current build of a live preview. */
export async function assertCurrentPreview(sql, siteId, publishId) {
  const rows = await sql`
    SELECT id FROM "Site"
    WHERE id = ${siteId} AND preview_publish_id = ${publishId} AND expires_at > NOW()
  `;
  if (rows.length === 0) throw new NonRetryableError(SUPERSEDED);
}

/** `files` are all the files the preview would hold, with their sizes. */
export function assertPreviewSize(files) {
  const bytes = files.reduce((sum, { size }) => sum + (size ?? 0), 0);
  if (files.length > MAX_PREVIEW_FILES || bytes > MAX_PREVIEW_BYTES) {
    throw new NonRetryableError(TOO_LARGE);
  }
}

/**
 * The live site's copy of a file as a stream, or null when it is missing or is
 * not exactly the version asked for (a publish may have just replaced it).
 * Saves a GitHub request per unchanged file: the hourly limit is shared with
 * live syncs. Only ever reads the live site's files.
 */
export async function openLiveCopy(
  storage,
  liveSiteId,
  { filePath, ghSha, size },
) {
  const key = `${liveSiteId}/main/raw/${filePath}`;
  try {
    const check = await openFileStream(storage, key);
    if (check.size !== size) {
      await check.stream.cancel();
      return null;
    }
    const { sha } = await hashGitBlobStream(check.stream, size);
    if (sha !== ghSha) return null;
    const copy = await openFileStream(storage, key);
    if (copy.size !== size) {
      await copy.stream.cancel();
      return null;
    }
    return copy.stream;
  } catch {
    return null;
  }
}

/** A preview build stopped before its finalizer could report it. Never throws. */
export async function settleFailedPreview({
  sql,
  env,
  siteId,
  publishId,
  error,
}) {
  // The runtime restarted this workflow (e.g. a deploy): it runs again.
  if (error?.message?.startsWith('Durable Object reset')) return;
  const superseded = isSupersededPreview(error);
  const message = error?.message ?? '';
  try {
    // First, while this is still the current build.
    if (!superseded) {
      await reportToApp(env, {
        siteId,
        publishId,
        failure: message.includes(TOO_LARGE)
          ? 'too_large'
          : message.includes('config.json')
            ? 'bad_config'
            : 'failed',
      });
    }
  } catch (err) {
    console.error(
      `Preview ${siteId}: could not report a failure: ${err.message}`,
    );
  }
  try {
    // Otherwise the finalizer would wait an hour for files that never come.
    await sql`
      UPDATE "PublishFile" SET status = ${superseded ? 'canceled' : 'error'}
      WHERE publish_id = ${publishId} AND status = 'uploading'
    `;
  } catch (err) {
    console.error(`Preview ${siteId}: could not settle files: ${err.message}`);
  }
}
