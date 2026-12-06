// PDF text for search and the page description. Run by DocConversionWorkflow
// (kind 'pdf-text') after the PDF's page already exists, so a PDF with no
// extractable text (a scan) or one over the size cap simply keeps its page.

import { Buffer as NodeBuffer } from 'node:buffer';
import { extractText, getDocumentProxy, getMeta } from 'unpdf';
import { humanisedTitle } from './file-page.js';
import { computeGitBlobSha } from './github.js';
import { indexInTypesense, revalidateSite } from './queue-consumer.js';
import { readFileBytes } from './storage.js';
import { captureError } from './utils.js';

/** Largest PDF we extract text from. */
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_SEARCH_CHARS = 100_000;

/**
 * Text (whitespace collapsed) and the document's own title, if any, of a PDF.
 * A PDF with no text layer gives `text: ''`.
 */
export async function extractPdfText(bytes) {
  // unpdf and pdf.js use `globalThis.Buffer` when it is defined
  // (`Buffer.isBuffer`, `instanceof Buffer`), and the deployed bundle has a
  // `Buffer` global without `isBuffer`: put Node's Buffer there instead.
  if (typeof globalThis.Buffer?.isBuffer !== 'function') {
    globalThis.Buffer = NodeBuffer;
  }
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: true });
  let title = null;
  try {
    title = (await getMeta(pdf))?.info?.Title ?? null;
  } catch {
    // Metadata is optional.
  }
  return { text: text.replace(/\s+/g, ' ').trim(), title };
}

/**
 * A PDF's own title if it is usable: 3-200 characters, not a file name, not
 * "untitled", with a "Microsoft Word - " prefix removed. Otherwise null.
 */
export function sensibleTitle(title) {
  if (typeof title !== 'string') return null;
  const t = title.replace(/^Microsoft Word - /i, '').trim();
  if (t.length < 3 || t.length > 200) return null;
  if (/\.(pdf|docx?|indd)$/i.test(t)) return null;
  if (/^untitled$/i.test(t)) return null;
  return t;
}

/** The start of `text`, at most `max` characters, cut at a word boundary. */
function firstWords(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut).trim();
}

/**
 * Read the stored PDF and, if it is still version `sha` and still a page, add
 * its title and description to the Blob's metadata and upsert its search
 * document. Does nothing when the file is gone, replaced, too large, or no
 * longer holds its address (the conditional UPDATE then matches no row).
 */
export async function indexPdfText({
  storage,
  sql,
  typesense,
  env,
  siteId,
  path,
  sha,
}) {
  let bytes;
  try {
    bytes = await readFileBytes(storage, `${siteId}/main/raw/${path}`, {
      maxBytes: MAX_PDF_BYTES,
    });
  } catch (err) {
    if (err?.code === 'NOT_FOUND' || err?.code === 'TOO_LARGE') {
      console.warn('PDF text skipped:', { siteId, path, reason: err.code });
      return;
    }
    throw err;
  }
  if ((await computeGitBlobSha(bytes)) !== sha) {
    console.warn('PDF text skipped:', { siteId, path, reason: 'replaced' });
    return;
  }

  let extracted;
  try {
    extracted = await extractPdfText(bytes);
  } catch (err) {
    // A corrupt or encrypted PDF will fail the same way on every retry: keep
    // the page (and its title-only search entry) and report it.
    console.error('PDF text extraction failed:', {
      siteId,
      path,
      error: { message: err?.message, name: err?.name, stack: err?.stack },
    });
    await captureError(env, {
      siteId,
      path,
      error_message: err?.message,
      error_name: err?.name,
      source: 'worker_pdf_text',
    });
    return;
  }
  const { text, title: pdfTitle } = extracted;
  const title = sensibleTitle(pdfTitle) ?? humanisedTitle(path);
  const patch = { title };
  if (text) patch.description = firstWords(text, MAX_DESCRIPTION_CHARS);

  const rows = await sql`
    UPDATE "Blob"
    SET metadata = COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
    WHERE site_id = ${siteId} AND path = ${path} AND sha = ${sha}
      AND app_path IS NOT NULL
    RETURNING id
  `;
  if (rows.length === 0) {
    console.warn('PDF text skipped:', { siteId, path, reason: 'not a page' });
    return;
  }

  await indexInTypesense({
    typesense,
    env,
    siteId,
    blobId: rows[0].id,
    path,
    body: text.slice(0, MAX_SEARCH_CHARS),
    metadata: patch,
  });
  await revalidateSite({ env, siteId });
}
