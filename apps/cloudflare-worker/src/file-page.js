// Files published as pages (PDF, CSV, TSV): the stored file is the Blob,
// and its page is available as soon as the Blob is written, with a title taken
// from the file name. One page per address: when several files share an
// address, the highest-priority one (lowest `pageRank`) keeps it and the rest
// are plain downloads.

import { pageRank } from '@flowershow/core';
import Papa from 'papaparse';
import { hashGitBlobStream } from './github.js';
import {
  computeAppPath,
  indexInTypesense,
  recheckSearchedPage,
  removeFromTypesense,
  sha1Hex,
  updatePublishFile,
  upsertBlob,
} from './queue-consumer.js';
import { openFileStream } from './storage.js';
import { captureError } from './utils.js';

/** File name without extension, with `_`/`-` runs as spaces: "Q3 report final". */
export function humanisedTitle(path) {
  const name = path.split('/').pop() ?? '';
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
}

const TABLE_HEAD_BYTES = 64 * 1024;
const MAX_DESCRIPTION_LENGTH = 200;

function isTablePath(path) {
  return /\.(csv|tsv)$/i.test(path);
}

/**
 * Page metadata for a file page: the title from the file name and, for a
 * CSV/TSV, a description listing the header row's columns. `head` is the
 * file's first bytes; a head cut mid-row is fine since only row 1 is read.
 * Unreadable content gives a title-only result.
 */
export function filePageMetadata(path, head) {
  const metadata = { title: humanisedTitle(path) };
  if (!isTablePath(path) || !head?.length) return metadata;
  let columns;
  try {
    // A NUL byte means binary content.
    let text = head.includes(0)
      ? null
      : new TextDecoder('utf-8', { fatal: false })
          // `stream` holds back a multi-byte character cut by the end of the head.
          .decode(head, { stream: true });
    // Not UTF-8 (e.g. a Latin-1 export from Excel): read it as Windows-1252.
    if (text?.includes('\uFFFD')) {
      text = new TextDecoder('windows-1252').decode(head);
    }
    if (text === null) {
      console.warn('Table file is not text; no description:', { path });
      return metadata;
    }
    text = text.replace(/^\uFEFF/, '');
    const delimiter = path.toLowerCase().endsWith('.tsv') ? '\t' : '';
    const { data } = Papa.parse(text, { preview: 1, delimiter });
    columns = (data?.[0] ?? [])
      .map((cell) => String(cell ?? '').trim())
      .filter(Boolean);
  } catch (err) {
    console.warn('Could not read table header:', { path, error: err?.message });
    return metadata;
  }
  const description = describeColumns(columns);
  return description ? { ...metadata, description } : metadata;
}

function describeColumns(columns) {
  if (columns.length === 0) return null;
  const prefix = 'Table with columns: ';
  let text = prefix + columns.join(', ');
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
  text = prefix;
  for (const [i, column] of columns.entries()) {
    const next = i === 0 ? text + column : `${text}, ${column}`;
    if (next.length > MAX_DESCRIPTION_LENGTH) break;
    text = next;
  }
  return `${text}…`;
}

/**
 * Store a file page's Blob (page metadata from the file name) and settle its
 * PublishFile. A page with a higher-priority page at the same address is stored
 * as a plain download instead. For a PDF, starts the workflow that extracts its
 * text (the page already exists by then, so a failure there is not a publish
 * error).
 */
export async function processFilePage({
  storage,
  sql,
  typesense,
  env,
  siteId,
  path,
  key,
  publishId,
  attempt = 1,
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
  const { sha, head } = await hashGitBlobStream(
    stream,
    size,
    isTablePath(path) ? TABLE_HEAD_BYTES : 0,
  );
  const metadata = filePageMetadata(path, head);

  const [existing] = await sql`
    SELECT id, sha, metadata FROM "Blob"
    WHERE site_id = ${siteId} AND path = ${path}
  `;
  const slug = computeAppPath(path);

  if (await hasOutrankingHolder({ sql, siteId, slug, path })) {
    const blobId = await upsertBlob(sql, siteId, path, {
      sha,
      size,
      appPath: null,
    });
    if (existing) {
      await removeFromTypesense({ typesense, env, siteId, blobId, path });
    }
    await updatePublishFile(sql, publishId, path, 'success');
    return;
  }

  const unchanged = existing?.sha === sha && existing.metadata;
  const blobId = await upsertBlob(sql, siteId, path, {
    sha,
    size,
    appPath: slug,
    metadata: unchanged ? existing.metadata : metadata,
  });
  if (existing && existing.sha !== sha) {
    await removeFromTypesense({ typesense, env, siteId, blobId, path });
  }
  // Write, then read: a higher-priority page processed in parallel may have
  // read the address before our row held it. Whichever side reads last sees
  // the other's row, so the two cannot both keep the address.
  if (await hasOutrankingHolder({ sql, siteId, slug, path })) {
    await sql`
      UPDATE "Blob" SET app_path = NULL, metadata = NULL WHERE id = ${blobId}
    `;
    await removeFromTypesense({ typesense, env, siteId, blobId, path });
    await updatePublishFile(sql, publishId, path, 'success');
    return;
  }
  await claimAddress({ sql, typesense, env, siteId, appPath: slug, path });
  // Findable by title right away, so a PDF whose text is never extracted
  // (over the size cap, a scan, a failure) is still in search. A re-publish of
  // the same bytes keeps its existing document, text included. The old
  // document is deleted above only to be replaced here; the explicit delete
  // keeps it from lingering if this upsert fails.
  // A retry may follow a try that stored the row but stopped before this.
  if (!existing || existing.sha !== sha || attempt > 1) {
    await indexInTypesense({
      typesense,
      env,
      siteId,
      blobId,
      path,
      body: '',
      metadata,
    });
    const replacedBy = await recheckSearchedPage({
      sql,
      typesense,
      env,
      siteId,
      blobId,
      path,
      sha,
    });
    if (replacedBy) {
      await updatePublishFile(sql, publishId, path, 'success');
      // As a retry, so that the stored version is indexed again, PDF text
      // included, although its Blob is already there.
      return processFilePage({
        storage,
        sql,
        typesense,
        env,
        siteId,
        path,
        key,
        publishId,
        attempt: attempt + 1,
      });
    }
  }
  await updatePublishFile(sql, publishId, path, 'success');

  if (path.toLowerCase().endsWith('.pdf')) {
    await startPdfText({ env, siteId, path, sha, size, publishId, attempt });
  }
}

/** Whether another Blob at `slug` is a page with a higher priority than `path`. */
async function hasOutrankingHolder({ sql, siteId, slug, path }) {
  if (!slug) return false;
  const rank = pageRank(path);
  const holders = await sql`
    SELECT path FROM "Blob"
    WHERE site_id = ${siteId} AND app_path = ${slug} AND path <> ${path}
  `;
  return holders.some((row) => pageRank(row.path) < rank);
}

/**
 * `path` now holds `appPath`: turn every other page at that address with a
 * lower priority (higher `pageRank`) into a plain download, and drop its
 * search document. Same-rank pages (index.md and README.md in one folder) are
 * left alone.
 */
export async function claimAddress({
  sql,
  typesense,
  env,
  siteId,
  appPath,
  path,
}) {
  if (!appPath) return;
  const rank = pageRank(path);
  const rows = await sql`
    SELECT id, path FROM "Blob"
    WHERE site_id = ${siteId} AND app_path = ${appPath} AND path <> ${path}
  `;
  for (const row of rows) {
    if (!(pageRank(row.path) > rank)) continue;
    await sql`
      UPDATE "Blob" SET app_path = NULL, metadata = NULL
      WHERE id = ${row.id}
    `;
    await removeFromTypesense({
      typesense,
      env,
      siteId,
      blobId: row.id,
      path: row.path,
    });
  }
}

/**
 * Start the workflow that extracts a PDF's text. The instance id is derived
 * from (siteId, path, sha, publishId), so the same start twice finds the
 * instance already there. A retry gets its own: it has just replaced the search
 * document with one without text. Failures are reported, not raised: the page
 * exists.
 */
export async function startPdfText({
  env,
  siteId,
  path,
  sha,
  size,
  publishId,
  attempt = 1,
}) {
  try {
    const retry = attempt > 1 ? `:${attempt}` : '';
    const id = await sha1Hex(
      `${siteId}:${path}:${sha}:${publishId ?? ''}${retry}`,
    );
    await env.DOC_CONVERSION_WORKFLOW.create({
      id,
      params: { siteId, path, sha, size, publishId, kind: 'pdf-text' },
    });
  } catch (err) {
    if (/already[ _]exists|duplicate/i.test(String(err?.message))) return;
    console.error('Could not start PDF text extraction:', {
      siteId,
      path,
      error: err?.message,
    });
    await captureError(env, {
      siteId,
      path,
      size,
      error_message: err?.message,
      error_name: err?.name,
      source: 'worker_pdf_text',
    });
  }
}
