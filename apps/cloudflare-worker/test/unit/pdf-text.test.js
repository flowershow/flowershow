import { describe, expect, test, vi } from 'vitest';
import { computeGitBlobSha } from '../../src/github.js';
import {
  extractPdfText,
  indexPdfText,
  sensibleTitle,
} from '../../src/pdf-text.js';
import scannedB64 from '../fixtures/pdf/scanned.b64.js';
import textB64 from '../fixtures/pdf/text.b64.js';

vi.mock('../../src/utils.js', async (orig) => ({
  ...(await orig()),
  captureError: vi.fn(async () => {}),
}));
const { captureError } = await import('../../src/utils.js');

const SITE = 'site-1';
const PATH = 'docs/Q3_report-final.pdf';
const KEY = `${SITE}/main/raw/${PATH}`;

const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const TEXT_PDF = fromB64(textB64);
const SCANNED_PDF = fromB64(scannedB64);

function memoryR2(files) {
  return {
    type: 'r2',
    bucket: null,
    client: {
      get: async (key) => {
        const bytes = files[key];
        if (!bytes) return null;
        return {
          size: bytes.length,
          arrayBuffer: async () => bytes.slice().buffer,
        };
      },
    },
  };
}

function setup({
  bytes = TEXT_PDF,
  updateRows = [{ id: 'blob-1' }],
  pageSha = async () => computeGitBlobSha(bytes ?? TEXT_PDF),
} = {}) {
  const queries = [];
  const files = bytes ? { [KEY]: bytes } : {};
  const sql = async (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ text, values });
    if (text.startsWith('UPDATE "Blob"')) return updateRows;
    if (text.startsWith('SELECT sha FROM "Blob"')) {
      const sha = await pageSha();
      return sha ? [{ sha }] : [];
    }
    return [];
  };
  const typesense = {
    upsertDocument: vi.fn(async () => {}),
    deleteDocument: vi.fn(async () => {}),
  };
  const run = async (overrides = {}) =>
    indexPdfText({
      storage: memoryR2(files),
      sql,
      typesense,
      env: {},
      siteId: SITE,
      path: PATH,
      sha: await computeGitBlobSha(bytes ?? TEXT_PDF),
      ...overrides,
    });
  // postgres.js serialises a jsonb parameter itself (JSON.stringify), so the
  // patch must be passed as an object: a pre-stringified one is stored as a
  // JSON string and `metadata || '"…"'` turns metadata into an array.
  const patch = () => {
    const update = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
    if (!update) return undefined;
    expect(typeof update.values[0]).toBe('object');
    return update.values[0];
  };
  return { run, queries, typesense, patch, files };
}

describe('extractPdfText', () => {
  test('returns the text of a text PDF, whitespace collapsed', async () => {
    const { text } = await extractPdfText(TEXT_PDF.slice());
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/\s{2}|\n/);
  });

  test('a scanned PDF has no text and does not throw', async () => {
    const { text } = await extractPdfText(SCANNED_PDF.slice());
    expect(text).toBe('');
  });

  // In production there is no global Buffer (compatibility date) until
  // queue-consumer.js sets one; a partial polyfill there broke unpdf
  // (`Buffer.isBuffer`) and pdf.js (`instanceof Buffer`).
  test('works with the Buffer global queue-consumer sets when there is none', async () => {
    const original = globalThis.Buffer;
    delete globalThis.Buffer;
    try {
      vi.resetModules();
      await import('../../src/queue-consumer.js');
      expect(typeof globalThis.Buffer?.isBuffer).toBe('function');
      const { extractPdfText: extract } = await import('../../src/pdf-text.js');
      const { text } = await extract(TEXT_PDF.slice());
      expect(text.length).toBeGreaterThan(0);
    } finally {
      globalThis.Buffer = original;
    }
  });
});

describe('indexPdfText with a corrupt PDF', () => {
  test('reports the parse failure and returns instead of throwing (no retry)', async () => {
    captureError.mockClear();
    const garbage = new TextEncoder().encode('this is not a pdf at all');
    const { run, queries, typesense } = setup({ bytes: garbage });
    await expect(run()).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        siteId: SITE,
        path: PATH,
        source: 'worker_pdf_text',
      }),
    );
    expect(queries.some((q) => q.text.startsWith('UPDATE "Blob"'))).toBe(false);
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });
});

describe('sensibleTitle', () => {
  test.each([
    ['Annual Report 2025', 'Annual Report 2025'],
    ['  Annual Report  ', 'Annual Report'],
    ['Microsoft Word - Q3.docx', null],
    ['Microsoft Word - Q3 plan', 'Q3 plan'],
    ['report.pdf', null],
    ['draft.indd', null],
    ['Untitled', null],
    ['ab', null],
    ['', null],
    [undefined, null],
    ['x'.repeat(201), null],
  ])('%j -> %j', (input, expected) => {
    expect(sensibleTitle(input)).toBe(expected);
  });
});

describe('indexPdfText', () => {
  test('writes title and description, upserts the search document', async () => {
    const { run, patch, typesense } = setup();
    await run();

    expect(patch().title).toBeTruthy();
    expect(patch().description.length).toBeGreaterThan(0);
    expect(patch().description.length).toBeLessThanOrEqual(200);

    expect(typesense.upsertDocument).toHaveBeenCalledTimes(1);
    const [siteId, doc] = typesense.upsertDocument.mock.calls[0];
    expect(siteId).toBe(SITE);
    expect(doc).toMatchObject({
      id: 'blob-1',
      path: PATH,
      title: patch().title,
    });
    expect(doc.content.length).toBeGreaterThan(0);
    expect(doc.content.length).toBeLessThanOrEqual(100_000);
  });

  test('a PDF deleted while its text is indexed does not stay in search', async () => {
    const { run, typesense } = setup({ pageSha: async () => null });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledTimes(1);
    expect(typesense.deleteDocument).toHaveBeenCalledWith(SITE, 'blob-1');
  });

  test('a PDF replaced while its text is indexed ends with the newer text', async () => {
    const { run, typesense, files } = setup({
      pageSha: async () => computeGitBlobSha(files[KEY]),
    });
    typesense.upsertDocument.mockImplementationOnce(async () => {
      files[KEY] = SCANNED_PDF;
    });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledTimes(2);
    expect(typesense.upsertDocument.mock.calls[0][1].content).not.toBe('');
    expect(typesense.upsertDocument.mock.calls[1][1].content).toBe('');
  });

  test('a changed file (sha mismatch) is left alone', async () => {
    const { run, queries, typesense } = setup();
    await run({ sha: 'not-the-sha' });
    expect(queries).toHaveLength(0);
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });

  test('a missing file is left alone', async () => {
    const { run, queries, typesense } = setup({ bytes: null });
    await run({ sha: 'any' });
    expect(queries).toHaveLength(0);
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });

  test('a lost address or replaced file (UPDATE matches no row) is not indexed', async () => {
    const { run, typesense } = setup({ updateRows: [] });
    await run();
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });

  test('a PDF with no text keeps its page: no description, title-only search document', async () => {
    const { run, patch, typesense } = setup({ bytes: SCANNED_PDF });
    await run();

    expect(patch()).not.toHaveProperty('description');
    expect(patch().title).toBeTruthy();
    const [, doc] = typesense.upsertDocument.mock.calls[0];
    expect(doc.title).toBe(patch().title);
    expect(doc.content).toBe('');
  });

  test('a file over the 25 MB cap is left alone', async () => {
    const { run, queries } = setup();
    const storage = {
      type: 'r2',
      bucket: null,
      client: {
        get: async () => ({ size: 26 * 1024 * 1024 }),
      },
    };
    await run({ storage });
    expect(queries).toHaveLength(0);
  });
});
