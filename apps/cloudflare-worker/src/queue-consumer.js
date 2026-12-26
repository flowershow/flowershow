import { Buffer as NodeBuffer } from 'node:buffer';
import {
  derivedPrefix,
  extractDescription,
  extractInlineTags,
  frontmatterTags,
  isConvertiblePath,
  isDraft,
  isFilePagePath,
  mergePageTags,
  normalizeAuthors,
  pageSlugFromPath,
  tagIdentity,
  isNotFoundPageFile,
} from '@flowershow/core';
import matter from 'gray-matter';
import { imageSize, types as supportedImageTypes } from 'image-size';
import { claimAddress, humanisedTitle, processFilePage } from './file-page.js';
import { computeGitBlobSha, hashGitBlobStream } from './github.js';
import {
  deleteFile,
  deleteStoragePrefix,
  getPublishIdFromMetadata,
  MAX_BUFFERED_BYTES,
  openFileStream,
  readFileBytes,
} from './storage.js';
import { captureError, generateId } from './utils.js';

// Converted Markdown and extracted images (written by DocConversionWorkflow).
// They are not Blobs, so their own R2 events are ignored.
const DERIVED_KEY = /^[^/]+\/main\/derived\//;

export async function handleMessage({ msg, storage, sql, typesense, env }) {
  const rawKey = msg.body.object.key;
  if (DERIVED_KEY.test(rawKey)) return msg.ack();
  const { siteId, branch, path } = parseObjectKey(rawKey);

  // The app serves content only from `{siteId}/main/raw/`. Ignore other
  // prefixes (leftovers from syncs that wrote under the git branch): Blob rows
  // are keyed by (siteId, path), so deleting a leftover would drop the live
  // page's row.
  if (branch !== 'main') return msg.ack();

  if (msg.body.action === 'DeleteObject') {
    if (isConvertiblePath(path)) {
      // Also when no Blob row exists: a conversion may have written derived
      // objects before (or without) creating one.
      await deleteStoragePrefix(
        storage,
        `${siteId}/main/${derivedPrefix(path)}`,
      );
    }
    const deleted = await sql`
      DELETE FROM "Blob"
      WHERE site_id = ${siteId} AND path = ${path}
      RETURNING id
    `;
    if (deleted.length === 0) return;
    await removeFromTypesense({
      typesense,
      env,
      siteId,
      blobId: deleted[0].id,
      path,
    });
    return msg.ack();
  }

  try {
    const key = `${siteId}/${branch}/raw/${path}`;
    const publishId = await getPublishIdFromMetadata(storage, key);

    if (isConvertiblePath(path)) {
      // Converted in its own workflow (not in this shared batch isolate); the
      // workflow upserts the Blob, flips the PublishFile and revalidates.
      await startDocConversion({
        storage,
        sql,
        env,
        siteId,
        path,
        key,
        publishId,
      });
      return msg.ack();
    }

    if (isFilePagePath(path)) {
      try {
        await processFilePage({
          storage,
          sql,
          typesense,
          env,
          siteId,
          path,
          key,
          publishId,
        });
        await revalidateIfPublishDone({ sql, env, siteId, publishId });
      } catch (e) {
        console.error('Error processing file page:', {
          siteId,
          path,
          error: { message: e.message, stack: e.stack, name: e.name },
        });
        await updatePublishFile(sql, publishId, path, 'error', e.message);
        await revalidateIfPublishDone({ sql, env, siteId, publishId });
        await captureError(env, {
          siteId,
          path,
          error_message: e.message,
          error_name: e.name,
          source: 'worker_file_page',
        });
      }
      return msg.ack();
    }

    if (!isMarkdownPage(path)) {
      try {
        await processNonMarkdownFile({
          typesense,
          env,
          storage,
          sql,
          siteId,
          branch,
          path,
          publishId,
        });
        await revalidateIfPublishDone({ sql, env, siteId, publishId });
      } catch (e) {
        console.error('Error processing non-markdown file:', {
          siteId,
          path,
          error: { message: e.message, stack: e.stack, name: e.name },
        });
        await captureError(env, {
          siteId,
          path,
          error_message: e.message,
          error_name: e.name,
          source: 'worker_non_markdown',
        });
      }
      return msg.ack();
    }

    try {
      await processMarkdownFile({
        storage,
        sql,
        typesense,
        env,
        siteId,
        branch,
        path,
        publishId,
      });
    } finally {
      // Also purge when this file errored: its row is no longer 'uploading',
      // so it may have been the last one.
      await revalidateIfPublishDone({ sql, env, siteId, publishId });
    }
    msg.ack();
  } catch (err) {
    const rawKey = msg.body.object.key;
    let siteId, path;
    try {
      ({ siteId, path } = parseObjectKey(rawKey));
    } catch {
      // key parse failed; use raw key for logging
    }
    console.error(
      {
        key: rawKey,
        error: { message: err.message, stack: err.stack, name: err.name },
      },
      'Error processing message',
    );
    await captureError(env, {
      siteId,
      path,
      error_message: err.message,
      error_name: err.name,
      source: 'worker_process_file',
    });
  }
}

/**
 * Start a DocConversionWorkflow for the stored file. The instance id is derived
 * from (siteId, path, sha, publishId), so a redelivered queue message for the
 * same upload finds the instance already there and is treated as done, while
 * publishing the same bytes again starts a new one that settles its own
 * PublishFile. When the workflow cannot be started, the PublishFile gets an
 * error (so it never stays `uploading`) and the message is retried.
 */
async function startDocConversion({
  storage,
  sql,
  env,
  siteId,
  path,
  key,
  publishId,
}) {
  let opened;
  try {
    opened = await openFileStream(storage, key);
  } catch (err) {
    // Deleted before we got to it: its DeleteObject event cleans up.
    if (err?.code === 'NOT_FOUND') return;
    throw err;
  }
  const { size, stream } = opened;
  const { sha } = await hashGitBlobStream(stream, size, 0);
  const id = await sha1Hex(`${siteId}:${path}:${sha}:${publishId ?? ''}`);
  try {
    await env.DOC_CONVERSION_WORKFLOW.create({
      id,
      params: { siteId, path, sha, size, publishId },
    });
  } catch (err) {
    if (/already[ _]exists|duplicate/i.test(String(err?.message))) return;
    await updatePublishFile(
      sql,
      publishId,
      path,
      'error',
      'Could not start converting this Word document.',
    );
    await revalidateIfPublishDone({ sql, env, siteId, publishId });
    throw err;
  }
}

export async function sha1Hex(text) {
  const digest = await crypto.subtle.digest(
    'SHA-1',
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const REVALIDATE_TIMEOUT_MS = 3000;

/**
 * Purge the app's cached site data as soon as the last file of a publish has
 * been processed, instead of waiting for the PublishFinalizerWorkflow's next
 * 10s poll. The app caches successful tRPC lookups (nav, wiki-links, index,
 * page blobs) for 60s under the site-id tag, so after an overwrite they can
 * stay stale for several seconds after `fl` reports success.
 *
 * Never throws (including on timeout), so a revalidate failure never causes a
 * queue retry: the finalizer revalidates again as a fallback.
 */
export async function revalidateIfPublishDone({ sql, env, siteId, publishId }) {
  if (!publishId || !env?.NEXTJS_APP_URL || !env?.INTERNAL_API_SECRET) return;
  try {
    const [{ count }] = await sql`
      SELECT COUNT(*) AS count FROM "PublishFile"
      WHERE publish_id = ${publishId} AND status = 'uploading'
    `;
    if (Number(count) !== 0) return;
  } catch (err) {
    console.error(`Revalidate error for site ${siteId}: ${err.message}`);
    return;
  }
  await revalidateSite({ env, siteId });
}

/**
 * Purge the app's cached data for a site (its site-id tag) now. Never throws,
 * including on timeout.
 */
export async function revalidateSite({ env, siteId }) {
  if (!env?.NEXTJS_APP_URL || !env?.INTERNAL_API_SECRET) return;
  try {
    const resp = await fetch(`${env.NEXTJS_APP_URL}/api/internal/revalidate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-secret': env.INTERNAL_API_SECRET,
      },
      body: JSON.stringify({ tags: [siteId] }),
      // Sits on the ack path: never let a slow app hold up (or retry) the batch.
      signal: AbortSignal.timeout(REVALIDATE_TIMEOUT_MS),
    });
    if (!resp.ok) {
      console.error(`Revalidate failed: ${resp.status} for site ${siteId}`);
    }
  } catch (err) {
    console.error(`Revalidate error for site ${siteId}: ${err.message}`);
  }
}

/**
 * Markdown files are parsed as pages (metadata, links, tags, search index).
 * Everything else, including `.html` files such as the reserved site-chrome
 * files `_footer.html` and `_navbar.html` (see `SITE_CHROME_FILES` in
 * `@flowershow/core`), is stored as a plain blob with no app path, metadata,
 * links, tags or search document. This is decided by extension alone, so a
 * new site-chrome file needs no worker change.
 */
export function isMarkdownPage(path) {
  return /\.(md|mdx)$/i.test(path);
}

/**
 * URL path for a blob, or null when the file is not a routable page. Word
 * documents (convertible files) get a page slug too.
 */
export function computeAppPath(path) {
  return pageSlugFromPath(path);
}

/**
 * Insert or update the Blob row for `path`. `appPath` defaults to
 * computeAppPath(path); pass null to store a page-like file as a plain asset
 * (e.g. a Word document that could not be converted).
 */
export async function upsertBlob(
  sql,
  siteId,
  path,
  { sha, size, metadata, permalink, width, height, appPath: appPathOverride },
) {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  const appPath =
    appPathOverride === undefined ? computeAppPath(path) : appPathOverride;
  const rows = await sql`
    INSERT INTO "Blob" (id, site_id, path, app_path, extension, sha, size, metadata, permalink, width, height, updated_at)
    VALUES (
      ${generateId()}, ${siteId}, ${path}, ${appPath}, ${extension},
      ${sha}, ${size}, ${metadata ?? null}, ${permalink ?? null},
      ${width ?? null}, ${height ?? null}, NOW()
    )
    ON CONFLICT (site_id, path) DO UPDATE SET
      app_path   = EXCLUDED.app_path,
      extension  = EXCLUDED.extension,
      sha        = EXCLUDED.sha,
      size       = EXCLUDED.size,
      metadata   = EXCLUDED.metadata,
      permalink  = EXCLUDED.permalink,
      width      = EXCLUDED.width,
      height     = EXCLUDED.height,
      updated_at = NOW()
    RETURNING id
  `;
  return rows[0].id;
}

export async function updatePublishFile(
  sql,
  publishId,
  path,
  status,
  errorMsg,
) {
  if (!publishId) return;
  if (status === 'error') {
    await sql`
      UPDATE "PublishFile"
      SET status = 'error', error = ${errorMsg ?? null}
      WHERE publish_id = ${publishId} AND path = ${path}
    `;
  } else {
    await sql`
      UPDATE "PublishFile"
      SET status = 'success'
      WHERE publish_id = ${publishId} AND path = ${path}
    `;
  }
}

async function processMarkdownFile({
  storage,
  sql,
  typesense,
  env,
  siteId,
  branch,
  path,
  publishId,
}) {
  const key = `${siteId}/${branch}/raw/${path}`;

  try {
    const contentBytes = await readFileBytes(storage, key);
    const markdown = new TextDecoder().decode(contentBytes);
    const sha = await computeGitBlobSha(contentBytes);
    const size = contentBytes.length;

    const { fileError } = await indexMarkdownPage({
      storage,
      sql,
      typesense,
      env,
      siteId,
      branch,
      path,
      markdown,
      sha,
      size,
      publishId,
    });
    if (fileError) {
      await updatePublishFile(sql, publishId, path, 'error', fileError);
    } else {
      await updatePublishFile(sql, publishId, path, 'success');
    }
  } catch (e) {
    console.error('Error in processMarkdownFile:', {
      error: { message: e.message, stack: e.stack, name: e.name },
    });
    await updatePublishFile(sql, publishId, path, 'error', e.message);
    throw e;
  }
}

/**
 * Index `markdown` as the page for `path`: parse frontmatter, upsert the Blob
 * (with the given sha/size, which for a converted Word file are the Word
 * file's), sync links and tags, and update search. `publish: false` deletes
 * the stored source file instead (its DeleteObject event cleans up the rest).
 *
 * The caller sets the PublishFile status: `fileError` is an author-facing
 * problem with a live page (bad frontmatter, a document search rejected);
 * `blobId` is null when the page was not published.
 *
 * @returns {Promise<{ blobId: string|null, fileError: string|null }>}
 */
export async function indexMarkdownPage({
  storage,
  sql,
  typesense,
  env,
  siteId,
  branch = 'main',
  path,
  markdown,
  sha,
  size,
  extraMetadata,
}) {
  const { metadata, body, permalink, shouldPublish, frontmatterError } =
    await parseMarkdown({
      markdown,
      path,
    });

  if (!shouldPublish) {
    // Delete from R2; the resulting DeleteObject event drives Blob/Typesense cleanup.
    try {
      await deleteFile(storage, siteId, branch, path);
    } catch (deleteError) {
      console.error('Error deleting from storage:', deleteError.message);
    }
    return { blobId: null, fileError: null };
  }

  const pageMetadata = extraMetadata
    ? { ...metadata, ...extraMetadata }
    : metadata;
  const blobId = await upsertBlob(sql, siteId, path, {
    sha,
    size,
    metadata: pageMetadata,
    permalink,
  });
  await claimAddress({
    sql,
    typesense,
    env,
    siteId,
    appPath: computeAppPath(path),
    path,
  });
  await syncLinks(sql, siteId, blobId, markdown);
  const tags = extractTags(body, metadata);
  await syncTags(sql, siteId, blobId, tags);
  let searchError = null;
  if (isDraft(metadata) || isNotFoundPageFile(path)) {
    // The custom 404 page is not a search result.
    // A draft is reachable by URL but never in search: drop any earlier
    // document.
    await removeFromTypesense({ typesense, env, siteId, blobId, path });
  } else {
    searchError = await indexInTypesense({
      typesense,
      env,
      siteId,
      blobId,
      path,
      body,
      metadata,
      tags,
    });
  }
  // The page is live, but bad frontmatter or a document search rejected is
  // still an error the author must see (fl output, dashboard publish history).
  return { blobId, fileError: frontmatterError ?? searchError };
}

async function processNonMarkdownFile({
  typesense,
  env,
  storage,
  sql,
  siteId,
  branch,
  path,
  publishId,
}) {
  const key = `${siteId}/${branch}/raw/${path}`;

  try {
    const { size, stream } = await openFileStream(storage, key);
    const isImage = isSupportedImagePath(path);
    // Images over MAX_BUFFERED_BYTES get dimensions from their start only.
    const { sha, head } = await hashGitBlobStream(
      stream,
      size,
      isImage ? MAX_BUFFERED_BYTES : 0,
    );

    let width = null;
    let height = null;
    if (isImage) {
      try {
        const dimensions = extractImageDimensions(path, head);
        width = dimensions.width;
        height = dimensions.height;
      } catch (dimError) {
        console.error('Could not extract dimensions:', dimError.message);
      }
    }

    await upsertBlob(sql, siteId, path, {
      sha,
      size,
      width,
      height,
    });
    // A canvas is a page: it outranks a PDF at the same address.
    await claimAddress({
      sql,
      typesense,
      env,
      siteId,
      appPath: computeAppPath(path),
      path,
    });
    await updatePublishFile(sql, publishId, path, 'success');
  } catch (e) {
    await updatePublishFile(sql, publishId, path, 'error', e.message);
    throw e;
  }
}

// Our compatibility date predates workerd's global Buffer, and gray-matter,
// unpdf and pdf.js expect one: use Node's (nodejs_compat), not a partial
// polyfill (unpdf calls Buffer.isBuffer, pdf.js uses instanceof Buffer).
globalThis.Buffer = globalThis.Buffer || NodeBuffer;

/**
 * Parse the R2/S3 object key into its components.
 * Expected format: {siteId}/{branch}/raw/{path}
 */
export function parseObjectKey(rawKey) {
  const m = rawKey.match(/^([^/]+)\/([^/]+)\/raw\/(.+)$/);
  if (!m) throw new Error(`Invalid key format: ${rawKey}`);
  const [, siteId, branch, path] = m;
  return { siteId, branch, path };
}

export function normalizePermalink(permalink) {
  if (typeof permalink !== 'string') {
    return null;
  }

  const trimmed = permalink.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed ? `/${trimmed}` : null;
}

function normalizeImageExtension(ext) {
  if (!ext) {
    return null;
  }

  if (ext === 'jpeg') {
    return 'jpg';
  }

  if (ext === 'tif') {
    return 'tiff';
  }

  return ext;
}

export function isSupportedImagePath(path) {
  const ext = path.split('.').pop()?.toLowerCase();
  const normalizedExt = normalizeImageExtension(ext);
  return normalizedExt ? supportedImageTypes.includes(normalizedExt) : false;
}

export function extractImageDimensions(path, content) {
  if (!isSupportedImagePath(path)) {
    return { width: null, height: null };
  }

  const dimensions = imageSize(content);

  if (!dimensions.width || !dimensions.height) {
    return { width: null, height: null };
  }

  return {
    width: dimensions.width,
    height: dimensions.height,
  };
}

export function safeExtractDescription(body, extract = extractDescription) {
  try {
    return extract(body);
  } catch (error) {
    console.warn(
      `[safeExtractDescription] Failed to extract description: ${error instanceof Error ? error.message : error}`,
    );
    return null;
  }
}

// A leading `---` ... `---` block, for stripping frontmatter gray-matter can't parse.
const FRONTMATTER_BLOCK =
  /^\uFEFF?---[^\n]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Split frontmatter from body. Invalid YAML must not drop the page
 * (flowershow-hi1): fall back to empty frontmatter and the body without the
 * block, and return the YAML error (first line, with its line:column) as
 * `frontmatterError` for the caller to report. `publish: false` and
 * `draft: true` lines are still honoured, so a broken block never makes a
 * hidden page public.
 */
export function splitFrontmatter(markdown) {
  try {
    const { data, content } = matter(markdown, {});
    return { frontmatter: data, body: content, frontmatterError: null };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0];
    const block = markdown.match(FRONTMATTER_BLOCK)?.[0] ?? '';
    const frontmatter = {};
    if (/^publish[ \t]*:[ \t]*false[ \t]*$/m.test(block)) {
      frontmatter.publish = false;
    }
    if (/^draft[ \t]*:[ \t]*true[ \t]*$/m.test(block)) {
      frontmatter.draft = true;
    }
    return {
      frontmatter,
      body: markdown.slice(block.length),
      frontmatterError: `Invalid YAML frontmatter, so the page was published without it: ${reason}`,
    };
  }
}

export async function parseMarkdown({ markdown, path }) {
  let parsed;
  const { frontmatter, body, frontmatterError } = splitFrontmatter(markdown);

  try {
    /** @type {Array<'title' | 'description'>} */
    const computed = [];

    let title = frontmatter.title;
    if (!title) {
      title = (await extractTitle(body)) || titleFromFileName(path);
      computed.push('title');
    }

    let description = frontmatter.description;
    const isDescriptionMissing =
      description == null ||
      (typeof description === 'string' && description.trim() === '');
    if (isDescriptionMissing) {
      const extracted = safeExtractDescription(body);
      description = extracted ?? undefined;
      if (extracted) computed.push('description');
    }

    // Remove ingestion-owned keys that might be in frontmatter
    const { computed: _, ...frontmatterWithoutComputed } = frontmatter;

    parsed = {
      metadata: {
        ...frontmatterWithoutComputed,
        title,
        ...(description !== undefined ? { description } : {}),
        ...(computed.length ? { computed } : {}),
      },
      body,
    };
  } catch (error) {
    throw new Error(`Error parsing markdown: ${error}`);
  }

  const metadata = /** @type {Record<string, unknown>} */ (
    parsed.metadata || {}
  );
  const publish = metadata.publish !== false;

  return {
    metadata: {
      ...metadata,
      publish,
    },
    body: parsed.body,
    permalink: normalizePermalink(metadata.permalink),
    shouldPublish: publish,
    frontmatterError,
  };
}

/**
 * Fallback page title. Markdown keeps its file name as is (`my-page`); a
 * converted Word file's name is humanised (`Q3_report-final` → "Q3 report final").
 */
function titleFromFileName(path) {
  if (isConvertiblePath(path)) return humanisedTitle(path);
  const name = path.split('/').pop() ?? '';
  return name.replace(/\.(mdx|md)$/, '');
}

export const extractTitle = async (source) => {
  const heading = source.trim().match(/^#{1}[ ]+(.*)/);
  if (heading?.[1]) {
    const title = heading[1]
      // replace wikilink with only text value
      .replace(/\[\[([\S\s]*?)]]/, '$1')
      // remove markdown formatting
      .replace(/[_*~`>]/g, '') // remove markdown characters
      .replace(/\[(.*?)\]\(.*?\)/g, '$1'); // remove links but keep the text
    return title.trim();
  }
  return null;
};

export function extractLinks(markdown) {
  const links = [];
  // Converted Word documents' images live under /_derived/: never vault files.
  const push = (link) => {
    if (!link.targetPath.startsWith('/_derived/')) links.push(link);
  };

  // Strip fenced code blocks to avoid matching links inside them
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]*`/g, '');

  // Embeds: ![[target]] or ![[target|alias]] or ![[target#heading]]
  // Only note embeds are stored — skip media files (any extension other than .md)
  const embedRe = /!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  for (const m of stripped.matchAll(embedRe)) {
    const target = m[1].trim().replace(/\\$/, '');
    if (!target) continue;
    const dotIndex = target.lastIndexOf('.');
    const ext =
      dotIndex !== -1 ? target.slice(dotIndex + 1).toLowerCase() : null;
    if (ext && ext !== 'md') continue;
    push({ targetPath: target, linkType: 'embed' });
  }

  // Wiki links: [[target]] or [[target|alias]] or [[target#heading]]
  // Must not be preceded by ! (already captured as embeds above)
  const wikilinkRe = /(?<!!)(?<!\[)\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  for (const m of stripped.matchAll(wikilinkRe)) {
    const target = m[1].trim().replace(/\\$/, '');
    if (target) push({ targetPath: target, linkType: 'wikilink' });
  }

  // CommonMark links: [text](href) — internal only; negative lookbehind excludes image embeds ![alt](src)
  const commonmarkRe = /(?<!!)\[(?:[^\]]*)\]\(([^)]+)\)/g;
  for (const m of stripped.matchAll(commonmarkRe)) {
    const href = m[1].trim().split(' ')[0]; // strip title
    if (
      !href.startsWith('http://') &&
      !href.startsWith('https://') &&
      !href.startsWith('mailto:') &&
      !href.startsWith('data:') &&
      !href.startsWith('#') &&
      href.length > 0 &&
      href.length <= 2000
    ) {
      // Strip fragment
      const target = href.split('#')[0];
      if (target) push({ targetPath: target, linkType: 'commonmark' });
    }
  }

  // Deduplicate by targetPath (keep first occurrence)
  const seen = new Set();
  return links.filter(({ targetPath }) => {
    if (seen.has(targetPath)) return false;
    seen.add(targetPath);
    return true;
  });
}

async function syncLinks(sql, siteId, blobId, markdown) {
  const extracted = extractLinks(markdown);
  const newTargetPaths = extracted.map((l) => l.targetPath);

  // fetch_types:false (required in this worker) breaks sql.array() — the
  // OID type map is unavailable so postgres.js can't serialize array params.
  // Diff in JS instead: fetch existing rows, delete stale ones by scalar ID.
  const existing = await sql`
    SELECT id, target_path FROM "Link"
    WHERE source_blob_id = ${blobId}
  `;
  const newPathSet = new Set(newTargetPaths);
  for (const row of existing) {
    if (!newPathSet.has(row.target_path)) {
      await sql`DELETE FROM "Link" WHERE id = ${row.id}`;
    }
  }

  // Insert new links; on conflict update only link_type (preserving target_blob_id)
  for (const { targetPath, linkType } of extracted) {
    await sql`
      INSERT INTO "Link" (id, site_id, source_blob_id, target_path, link_type)
      VALUES (${generateId()}, ${siteId}, ${blobId}, ${targetPath}, ${linkType})
      ON CONFLICT (source_blob_id, target_path)
      DO UPDATE SET link_type = EXCLUDED.link_type
    `;
  }
}

/**
 * Computes a page's canonical tag set (frontmatter + inline body `#tags`), as a
 * de-duplicated list of `{ tag, source }`. `body` is the frontmatter-stripped
 * markdown; `metadata` carries the parsed frontmatter. All tag semantics live in
 * the shared @flowershow/core module so extraction, rendering, Bases, and
 * navigation can't drift.
 */
export function extractTags(body, metadata) {
  return mergePageTags(frontmatterTags(metadata), extractInlineTags(body));
}

export async function syncTags(sql, siteId, blobId, tags) {
  // Fold each tag to its case-insensitive identity: the DB's (blob_id, identity)
  // unique key enforces that `#Book`/`#book` are one row per blob. `tags` is
  // already deduped by identity upstream (mergePageTags), so identities here are
  // distinct — `tag` carries the display casing.
  const rows = tags.map((t) => ({
    tag: t.tag,
    source: t.source,
    identity: tagIdentity(t.tag),
  }));
  const newIdentitySet = new Set(rows.map((r) => r.identity));

  // Wrap the read-diff-write in a transaction so concurrent publishes of the
  // same blob can't interleave and leave stale or duplicate rows. Same
  // constraint as syncLinks: fetch_types:false breaks sql.array(), so diff in
  // JS — fetch existing rows, delete stale ones by scalar ID.
  await sql.begin(async (sql) => {
    const existing = await sql`
      SELECT id, identity FROM "Tag"
      WHERE blob_id = ${blobId}
    `;
    for (const row of existing) {
      if (!newIdentitySet.has(row.identity)) {
        await sql`DELETE FROM "Tag" WHERE id = ${row.id}`;
      }
    }

    for (const { tag, source, identity } of rows) {
      await sql`
        INSERT INTO "Tag" (id, site_id, blob_id, tag, identity, source)
        VALUES (${generateId()}, ${siteId}, ${blobId}, ${tag}, ${identity}, ${source})
        ON CONFLICT (blob_id, identity)
        DO UPDATE SET tag = EXCLUDED.tag, source = EXCLUDED.source
      `;
    }
  });
}

/**
 * Convert a user-controlled frontmatter `date` into a Unix timestamp (whole
 * seconds), or null when it isn't a parseable date. Frontmatter dates are often
 * ranges ("1964-1982") or free text, which would otherwise index as NaN. The
 * search `date` field is int64, so a date with milliseconds
 * (`2026-07-17T06:13:44.205Z`) must not become a fraction.
 */
function getUnixTimestamp(value) {
  if (value == null || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : Math.floor(date.getTime() / 1000);
}

/**
 * Search failures never fail the publish (the page is live without them), so
 * they must reach PostHog: in Oct 2026 every upsert failed silently for a week.
 */
async function reportSearchError(env, source, { siteId, path, error }) {
  console.error(`${source} failed: ${siteId} - ${path}: ${error?.message}`);
  await captureError(env, {
    siteId,
    path,
    error_message: error?.message,
    error_name: error?.name,
    http_status: error?.httpStatus ?? null,
    source,
  });
}

/**
 * Drop a file's page data (links, tags and search document), for a Word file
 * kept as a plain download.
 */
export async function clearPageData({
  sql,
  typesense,
  env,
  siteId,
  blobId,
  path,
}) {
  await syncLinks(sql, siteId, blobId, '');
  await syncTags(sql, siteId, blobId, []);
  await removeFromTypesense({ typesense, env, siteId, blobId, path });
}

/**
 * Remove a page's search document. 404 means it was never indexed (e.g. a draft
 * from the start); any other failure leaves a deleted or draft page findable.
 */
export async function removeFromTypesense({
  typesense,
  env,
  siteId,
  blobId,
  path,
}) {
  if (!typesense) return;
  try {
    await typesense.deleteDocument(siteId, `${blobId}`);
  } catch (error) {
    if (error?.httpStatus === 404) return;
    await reportSearchError(env, 'worker_typesense_delete', {
      siteId,
      path,
      error,
    });
  }
}

/**
 * Upsert a page's search document. Returns an author-facing error when
 * Typesense rejects the document itself (400, e.g. a frontmatter field of the
 * wrong type), which only the author can fix; null otherwise.
 */
export async function indexInTypesense({
  typesense,
  env,
  siteId,
  blobId,
  path,
  body,
  metadata,
  tags = [],
}) {
  if (!typesense) return null;
  try {
    const document = {
      title: metadata.title,
      content: body,
      path,
      description: metadata.description,
      // `authors: Ada` is valid frontmatter (the app renders it), but the
      // index field is string[]
      authors: normalizeAuthors(metadata.authors),
      date: getUnixTimestamp(metadata.date),
      tags: tags.map((t) => t.tag),
      id: `${blobId}`,
    };
    await typesense.upsertDocument(siteId, document);
    return null;
  } catch (error) {
    await reportSearchError(env, 'worker_typesense_index', {
      siteId,
      path,
      error,
    });
    return error?.httpStatus === 400
      ? `Not added to search: ${error.reason}`
      : null;
  }
}
