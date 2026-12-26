// Measures page views on the Postgres test Worker: time and queries for uncached
// and cached pages, whether pages arrive whole, and publish-then-read freshness.
// Usage: SPIKE_TEST_DATABASE_URL=... node spike/measure.mjs <origin> [--pages=30] [--remote]
import { SITE, testBucket, testDatabase } from './test-target.mjs';

const origin = process.argv[2];
const pages = Number(process.argv.find((a) => a.startsWith('--pages='))?.slice(8) ?? 30);
const { db } = await testDatabase();
const bump = () => db.query('UPDATE "Site" SET content_version = content_version + 1 WHERE id = $1', [SITE]);

async function get(path) {
  const t = performance.now();
  try {
    const r = await fetch(origin + path, { headers: { 'x-spike-measure': '1' }, signal: AbortSignal.timeout(30_000) });
    const body = await r.text();
    const how = r.headers.get('x-spike') ?? '';
    const n = (k) => Number(how.match(new RegExp(`${k}=(\\d+)`))?.[1] ?? Number.NaN);
    return { path, status: r.status, body, ms: performance.now() - t, how, db: n('db'), rows: n('rows'), conns: n('conns'), worker: n('ms') };
  } catch (e) {
    return { path, status: 0, body: '', ms: performance.now() - t, how: String(e.message) };
  }
}
/** Why a page is not whole, or null. A page can say 200 and still be cut off. */
const broken = (r) =>
  r.status !== 200 ? `status ${r.status} ${r.how}`
  : !r.body.trimEnd().endsWith('</html>') ? `cut off at ${r.body.length} characters`
  : /Application error|__next_error__/.test(r.body) ? 'error page'
  : null;
const quantile = (a, q) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]); };
const spread = (a) => `${quantile(a, 0.5)} (p95 ${quantile(a, 0.95)}, max ${quantile(a, 1)})`;
function report(name, list) {
  const bad = list.map((r) => [r.path, broken(r)]).filter(([, why]) => why);
  console.log(`${name}: ${list.length - bad.length}/${list.length} whole; ms ${spread(list.map((r) => r.ms))}; in worker ms ${spread(list.map((r) => r.worker))}; queries ${spread(list.map((r) => r.db))}; rows ${spread(list.map((r) => r.rows))}; connections ${spread(list.map((r) => r.conns))}`);
  for (const [path, why] of bad.slice(0, 5)) console.log('  BAD', path, why);
}

try {
  await get('/'); // start the isolate
  const map = await (await fetch(`${origin}/sitemap.xml`)).text();
  const all = [...map.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
  // Spread over the whole site, not only its first folder.
  const paths = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / pages)) === 0).slice(0, pages);
  if (!paths.length) throw new Error('No pages in the sitemap');

  const uncached = [], cached = [], dataOnly = [];
  for (const p of paths) {
    await bump(); // a new version: neither the page nor its data is cached
    uncached.push(await get(p));
    dataOnly.push(await get(`${p}?utm_source=x`)); // skips the page cache only
    cached.push(await get(p));
  }
  report('uncached, one at a time', uncached);
  report('data cached, page rendered', dataOnly);
  report('page cached', cached);
  const same = cached.filter((r, i) => r.how.startsWith('page-hit') && r.body === uncached[i].body).length;
  console.log(`cached pages identical to the first render: ${same}/${paths.length}`);

  await bump();
  const queue = [...paths], together = [];
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) together.push(await get(queue.shift())); }));
  report('uncached, six readers at once', together);

  // Publish, then read at once: the stored file first, then its row, as the publish worker does.
  const bucket = await testBucket();
  const path = 'spike-fresh.md';
  let stale = 0, reads = 0, notWhole = 0, during = 0;
  const lag = [];
  try {
    for (let i = 1; i <= 12; i++) {
      const mark = `edition-${Date.now()}-${i}`;
      const text = `# Freshness test\n\nThis page says ${mark}.\n`;
      await bucket.put(`${SITE}/main/raw/${path}`, text, 'text/markdown');
      const racing = Promise.all([1, 2, 3].map(() => get('/spike-fresh')));
      await db.query(`INSERT INTO "Blob" (id, site_id, path, app_path, size, sha, metadata, extension, created_at, updated_at)
        VALUES ('spikefresh', $1, $2, '/spike-fresh', $3, $4, '{"title":"Freshness test"}', 'md', now(), now())
        ON CONFLICT (site_id, path) DO UPDATE SET sha = excluded.sha, updated_at = excluded.updated_at`, [SITE, path, text.length, mark]);
      const t = performance.now();
      const after = await Promise.all([1, 2, 3, 4, 5].map(() => get('/spike-fresh')));
      lag.push(performance.now() - t);
      reads += after.length;
      stale += after.filter((r) => !r.body.includes(mark)).length;
      notWhole += after.filter(broken).length;
      during += (await racing).length;
    }
    await db.query(`DELETE FROM "Blob" WHERE id = 'spikefresh'`);
    const gone = await get('/spike-fresh');
    console.log(`freshness: 12 publishes, ${reads} reads straight after (and ${during} during): ${stale} stale, ${notWhole} not whole; ms until all 5 readers had the new page ${spread(lag)}; deleted page answers ${gone.status}`);
  } finally {
    await db.query(`DELETE FROM "Blob" WHERE id = 'spikefresh'`);
    await bucket.close();
  }
} finally {
  await db.end();
}
