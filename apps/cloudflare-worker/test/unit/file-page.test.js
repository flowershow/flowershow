import { describe, expect, test, vi } from 'vitest';
import { claimAddress, processFilePage } from '../../src/file-page.js';

vi.mock('../../src/utils.js', async (orig) => ({
  ...(await orig()),
  captureError: vi.fn(async () => {}),
}));
const { captureError } = await import('../../src/utils.js');

const SITE = 'site-1';
const BYTES = new TextEncoder().encode('%PDF-1.4 fake');

function memoryR2(files) {
  const objects = new Map(Object.entries(files));
  return {
    type: 'r2',
    bucket: null,
    client: {
      get: async (key) => {
        const bytes = objects.get(key);
        if (!bytes) return null;
        return {
          size: bytes.length,
          body: new ReadableStream({
            start(c) {
              c.enqueue(bytes.slice());
              c.close();
            },
          }),
        };
      },
    },
  };
}

/** Recording sql; `respond(text, values)` may return rows for a query. */
function createSql(respond = () => undefined) {
  const queries = [];
  let blob;
  const sql = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ text, values });
    const rows = respond(text, values);
    if (rows) return rows;
    if (text.startsWith('INSERT INTO "Blob"')) {
      blob = { app_path: values[3], sha: values[5] };
      return [{ id: 'blob-new' }];
    }
    if (text.startsWith('SELECT sha FROM "Blob"') && blob?.app_path) {
      return [blob];
    }
    return [];
  };
  return { sql, queries };
}

const upserts = (queries) =>
  queries.filter((q) => q.text.startsWith('INSERT INTO "Blob"'));
// Values order in upsertBlob: id, site, path, app_path, extension, sha, size, metadata
const appPathOf = (q) => q.values[3];
const metadataOf = (q) => q.values[7];
const publishFileUpdates = (queries) =>
  queries.filter((q) => q.text.startsWith('UPDATE "PublishFile"'));

function setup({
  path = 'report.pdf',
  bytes = BYTES,
  blobs = {},
  respond,
} = {}) {
  const key = `${SITE}/main/raw/${path}`;
  const storage = memoryR2({ [key]: bytes });
  const { sql, queries } = createSql((text, values) => {
    if (respond) {
      const r = respond(text, values);
      if (r) return r;
    }
    if (text.startsWith('SELECT id, sha, metadata FROM "Blob"')) {
      return blobs.self ? [blobs.self] : [];
    }
    if (text.startsWith('SELECT path FROM "Blob"')) {
      return blobs.holders ?? [];
    }
    if (text.startsWith('SELECT id, path FROM "Blob"')) {
      return blobs.others ?? [];
    }
  });
  const typesense = {
    deleteDocument: vi.fn(async () => {}),
    upsertDocument: vi.fn(async () => {}),
  };
  const create = vi.fn(async () => {});
  const env = { DOC_CONVERSION_WORKFLOW: { create } };
  const run = () =>
    processFilePage({
      storage,
      sql,
      typesense,
      env,
      siteId: SITE,
      path,
      key,
      publishId: 'pub-1',
    });
  return { run, queries, typesense, create, env };
}

describe('processFilePage', () => {
  test('a lone PDF becomes a page titled from its name and starts text extraction', async () => {
    const { run, queries, create } = setup();
    await run();

    const [upsert] = upserts(queries);
    expect(appPathOf(upsert)).toBe('/report');
    expect(metadataOf(upsert)).toEqual({ title: 'report' });
    expect(publishFileUpdates(queries)).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].params).toMatchObject({
      siteId: SITE,
      path: 'report.pdf',
      size: BYTES.length,
      publishId: 'pub-1',
      kind: 'pdf-text',
    });
  });

  test('titles humanise underscores and dashes', async () => {
    const { run, queries } = setup({ path: 'Q3_report-final.pdf' });
    await run();
    expect(metadataOf(upserts(queries)[0])).toEqual({
      title: 'Q3 report final',
    });
  });

  test('a Markdown page at the address wins: the PDF is stored without app path or workflow', async () => {
    const { run, queries, create } = setup({
      blobs: { holders: [{ path: 'report.md' }] },
    });
    await run();

    const [upsert] = upserts(queries);
    expect(appPathOf(upsert)).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(publishFileUpdates(queries)).toHaveLength(1);
  });

  test('a new PDF is searchable by title before its text is extracted', async () => {
    const order = [];
    const { run, typesense, create } = setup({ path: 'Q3_report.pdf' });
    typesense.upsertDocument.mockImplementation(async () => {
      order.push('upsert');
    });
    create.mockImplementation(async () => {
      order.push('workflow');
    });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledWith(
      SITE,
      expect.objectContaining({
        id: 'blob-new',
        title: 'Q3 report',
        content: '',
        path: 'Q3_report.pdf',
      }),
    );
    expect(order).toEqual(['upsert', 'workflow']);
  });

  test('a PDF deleted while it is indexed does not stay in search', async () => {
    const { run, typesense } = setup({
      respond: (text) =>
        text.startsWith('SELECT sha FROM "Blob"') ? [] : undefined,
    });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledTimes(1);
    expect(typesense.deleteDocument).toHaveBeenCalledWith(SITE, 'blob-new');
  });

  test('a PDF replaced while it is indexed is indexed again, and its text too', async () => {
    let checks = 0;
    const { run, queries, typesense, create } = setup({
      respond: (text) =>
        text.startsWith('SELECT sha FROM "Blob"') && ++checks === 1
          ? [{ sha: 'newer' }]
          : undefined,
    });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledTimes(2);
    // Only the stored version's text is extracted, under an id of its own
    expect(create).toHaveBeenCalledTimes(1);
    const plain = setup();
    await plain.run();
    expect(create.mock.calls[0][0].id).not.toBe(
      plain.create.mock.calls[0][0].id,
    );
    expect(publishFileUpdates(queries)[0].text).toContain("'success'");
  });

  test('a page that lost its address gets no search document', async () => {
    const { run, typesense } = setup({
      blobs: { holders: [{ path: 'report.md' }] },
    });
    await run();
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });

  test('a re-upload with a new sha replaces the search document with a title-only one', async () => {
    const { run, typesense } = setup({
      blobs: { self: { id: 'blob-old', sha: 'old', metadata: { title: 'x' } } },
    });
    await run();
    expect(typesense.upsertDocument).toHaveBeenCalledWith(
      SITE,
      expect.objectContaining({ id: 'blob-new', content: '' }),
    );
  });

  test('a re-upload with a new sha deletes the old search document first', async () => {
    const order = [];
    const { run, typesense, create } = setup({
      blobs: { self: { id: 'blob-old', sha: 'old', metadata: { title: 'x' } } },
    });
    typesense.deleteDocument.mockImplementation(async () => {
      order.push('delete');
    });
    create.mockImplementation(async () => {
      order.push('workflow');
    });
    await run();
    expect(typesense.deleteDocument).toHaveBeenCalledWith(SITE, 'blob-new');
    expect(order).toEqual(['delete', 'workflow']);
  });

  test('the same sha keeps existing metadata and still starts the workflow', async () => {
    const { computeGitBlobSha } = await import('../../src/github.js');
    const sha = await computeGitBlobSha(BYTES);
    const metadata = { title: 'report', description: 'Extracted text' };
    const { run, queries, typesense, create } = setup({
      blobs: { self: { id: 'blob-old', sha, metadata } },
    });
    await run();
    expect(metadataOf(upserts(queries)[0])).toEqual(metadata);
    expect(typesense.deleteDocument).not.toHaveBeenCalled();
    // Extracted text stays indexed until the workflow re-adds it.
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('a workflow failure is reported but the PublishFile still succeeds', async () => {
    const { run, queries, create } = setup();
    create.mockRejectedValue(new Error('boom'));
    await run();
    expect(captureError).toHaveBeenCalled();
    const updates = publishFileUpdates(queries);
    expect(updates).toHaveLength(1);
    expect(updates[0].text).toContain("status = 'success'");
  });

  test('an already-existing workflow instance is ignored', async () => {
    const { run, create } = setup();
    captureError.mockClear();
    create.mockRejectedValue(new Error('instance.already_exists'));
    await run();
    expect(captureError).not.toHaveBeenCalled();
  });
});

describe('processFilePage for CSV and TSV', () => {
  const enc = (text) => new TextEncoder().encode(text);

  test('the header row becomes the description, and no workflow starts', async () => {
    const { run, queries, typesense, create } = setup({
      path: 'sales_2024.csv',
      bytes: enc('name, age ,,city\nAda,36,London\n'),
    });
    await run();

    const [upsert] = upserts(queries);
    expect(appPathOf(upsert)).toBe('/sales_2024');
    const metadata = metadataOf(upsert);
    expect(typeof metadata).toBe('object');
    expect(metadata).toEqual({
      title: 'sales 2024',
      description: 'Table with columns: name, age, city',
    });
    expect(typesense.upsertDocument).toHaveBeenCalledWith(
      SITE,
      expect.objectContaining({
        title: 'sales 2024',
        description: 'Table with columns: name, age, city',
        content: '',
      }),
    );
    expect(create).not.toHaveBeenCalled();
    expect(publishFileUpdates(queries)).toHaveLength(1);
  });

  test('a TSV is split on tabs and a BOM is ignored', async () => {
    const { run, queries } = setup({
      path: 'data.tsv',
      bytes: enc('\uFEFFid\tname, full\tcity\n1\tAda\tLondon\n'),
    });
    await run();
    expect(metadataOf(upserts(queries)[0]).description).toBe(
      'Table with columns: id, name, full, city',
    );
  });

  test('a Windows-1252 header is read as such, not treated as binary', async () => {
    // "café,pays\n" with é as the single byte 0xE9 (invalid UTF-8)
    const bytes = new Uint8Array([
      ...enc('caf'),
      0xe9,
      ...enc(',pays\n1,France\n'),
    ]);
    const { run, queries } = setup({ path: 'cities.csv', bytes });
    await run();
    expect(metadataOf(upserts(queries)[0]).description).toBe(
      'Table with columns: café, pays',
    );
  });

  test('a long header is cut at a cell boundary with an ellipsis', async () => {
    const cols = Array.from({ length: 60 }, (_, i) => `column_${i}`);
    const { run, queries } = setup({
      path: 'wide.csv',
      bytes: enc(`${cols.join(',')}\n1\n`),
    });
    await run();
    const { description } = metadataOf(upserts(queries)[0]);
    expect(description.length).toBeLessThanOrEqual(201);
    expect(description.endsWith(', …')).toBe(false);
    expect(description.endsWith('…')).toBe(true);
    expect(description).toMatch(/column_\d+…$/);
  });

  test('binary garbage gives a page with a title only, without throwing', async () => {
    const garbage = new Uint8Array(500).map((_, i) => (i * 37) % 256);
    const { run, queries, typesense } = setup({
      path: 'broken.csv',
      bytes: garbage,
    });
    await run();
    const metadata = metadataOf(upserts(queries)[0]);
    expect(metadata.title).toBe('broken');
    expect(metadata.description).toBeUndefined();
    expect(typesense.upsertDocument).toHaveBeenCalled();
    expect(publishFileUpdates(queries)).toHaveLength(1);
  });

  test('an empty file gives a title-only page', async () => {
    const { run, queries } = setup({ path: 'empty.csv', bytes: enc('') });
    await run();
    expect(metadataOf(upserts(queries)[0])).toEqual({ title: 'empty' });
  });

  test('a PDF at the same address wins: the CSV stays a download', async () => {
    const { run, queries, typesense } = setup({
      path: 'data.csv',
      bytes: enc('a,b\n1,2\n'),
      blobs: { holders: [{ path: 'data.pdf' }] },
    });
    await run();
    const [upsert] = upserts(queries);
    expect(appPathOf(upsert)).toBeNull();
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });

  test('a CSV demotes a TSV at the same address', async () => {
    const { run, queries } = setup({
      path: 'data.csv',
      bytes: enc('a,b\n'),
      respond: (text) => {
        if (text.startsWith('SELECT id, path FROM "Blob"')) {
          return [{ id: 'tsv-1', path: 'data.tsv' }];
        }
      },
    });
    await run();
    const demote = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
    expect(demote.values).toEqual(['tsv-1']);
  });

  test('the same sha keeps existing metadata', async () => {
    const bytes = enc('a,b\n1,2\n');
    const { computeGitBlobSha } = await import('../../src/github.js');
    const sha = await computeGitBlobSha(bytes);
    const metadata = { title: 'custom', description: 'kept' };
    const { run, queries, typesense } = setup({
      path: 'data.csv',
      bytes,
      blobs: { self: { id: 'blob-old', sha, metadata } },
    });
    await run();
    expect(metadataOf(upserts(queries)[0])).toEqual(metadata);
    expect(typesense.upsertDocument).not.toHaveBeenCalled();
  });
});

describe('processFilePage race with a Markdown page in the same batch', () => {
  test('a Markdown holder that appears after the first check makes the PDF yield', async () => {
    let holderReads = 0;
    const { run, queries, typesense, create } = setup({
      respond: (text) => {
        if (text.startsWith('SELECT path FROM "Blob"')) {
          holderReads += 1;
          return holderReads === 1 ? [] : [{ path: 'report.md' }];
        }
      },
    });
    await run();

    const update = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
    expect(update.text).toContain('app_path = NULL, metadata = NULL');
    expect(update.values).toEqual(['blob-new']);
    expect(typesense.deleteDocument).toHaveBeenCalledWith(SITE, 'blob-new');
    expect(create).not.toHaveBeenCalled();
    expect(publishFileUpdates(queries)).toHaveLength(1);
  });
});

describe('claimAddress', () => {
  test('demotes a higher-ranked page at the address and drops its search document', async () => {
    const { sql, queries } = createSql((text) => {
      if (text.startsWith('SELECT id, path FROM "Blob"')) {
        return [{ id: 'pdf-1', path: 'report.pdf' }];
      }
    });
    const typesense = { deleteDocument: vi.fn(async () => {}) };
    await claimAddress({
      sql,
      typesense,
      env: {},
      siteId: SITE,
      appPath: '/report',
      path: 'report.md',
    });
    const update = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
    expect(update.text).toContain('app_path = NULL, metadata = NULL');
    expect(update.values).toEqual(['pdf-1']);
    expect(typesense.deleteDocument).toHaveBeenCalledWith(SITE, 'pdf-1');
  });

  test('leaves same-rank pages alone (index.md and README.md)', async () => {
    const { sql, queries } = createSql((text) => {
      if (text.startsWith('SELECT id, path FROM "Blob"')) {
        return [{ id: 'r-1', path: 'docs/README.md' }];
      }
    });
    const typesense = { deleteDocument: vi.fn(async () => {}) };
    await claimAddress({
      sql,
      typesense,
      env: {},
      siteId: SITE,
      appPath: '/docs',
      path: 'docs/index.md',
    });
    expect(queries.some((q) => q.text.startsWith('UPDATE "Blob"'))).toBe(false);
    expect(typesense.deleteDocument).not.toHaveBeenCalled();
  });
});
