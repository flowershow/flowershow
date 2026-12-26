// Measures page views and freshness on the deployed test Worker (~50 s).
// Usage: node spike/measure.mjs <origin> [fresh|load]
import { readFileSync } from 'node:fs';
const [origin, only] = process.argv.slice(2);
const secret = readFileSync('.env.spike-admin', 'utf8').trim();
const admin = (path, body) => fetch(`${origin}/__spike/${path}`, { method: 'POST', body, headers: { 'x-spike-secret': secret } }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); return r; });
const SITE = 'spikesite0000000000000000';
const get = async (p, headers = {}) => { const t = performance.now(); const r = await fetch(origin + p, { headers, signal: AbortSignal.timeout(30000) }); const body = await r.text(); return { status: r.status, body, ms: performance.now() - t, how: r.headers.get('x-spike') ?? '' }; };
const med = (a) => Math.round(a.sort((x, y) => x - y)[a.length >> 1]);

// 1. Freshness: publish, then read at once from many readers.
if (only !== 'load') {
  let stale = 0, reads = 0; const lag = [];
  const path = 'spike-fresh.md';
  for (let i = 1; i <= 12; i++) {
    const mark = `edition-${Date.now()}-${i}`;
    const text = `# Freshness test\n\nThis page says ${mark}.\n`;
    await admin(`file?key=${SITE}/main/raw/${path}`, text);
    // Readers hammering while the row is written: they may see old or new.
    const during = Promise.all([1, 2, 3].map(() => get('/spike-fresh')));
    const now = new Date().toISOString();
    await admin('sql', JSON.stringify([{ sql: `INSERT INTO "Blob" (id, site_id, path, app_path, size, sha, metadata, extension, created_at, updated_at) VALUES ('spikefresh', ?, ?, '/spike-fresh', ?, ?, ?, 'md', ?, ?) ON CONFLICT (site_id, path) DO UPDATE SET sha = excluded.sha, updated_at = excluded.updated_at`, params: [SITE, path, text.length, mark, JSON.stringify({ title: 'Freshness test' }), now, now] }]));
    const t = performance.now();
    const after = await Promise.all([1, 2, 3, 4, 5].map(() => get('/spike-fresh')));
    lag.push(performance.now() - t);
    reads += after.length; stale += after.filter((r) => !r.body.includes(mark)).length;
    await during;
  }
  console.log(`freshness: ${reads} reads straight after 12 publishes, ${stale} stale; median ${med(lag)} ms until all 5 readers had the new page`);
}
// 2. Load: a crawl-like mix over real pages.
if (only !== 'fresh') {
  const xml = (await get('/sitemap.xml')).body;
  const paths = [...xml.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]).slice(0, 40);
  for (const round of ['cold', 'warm', 'warm again']) {
    const q = [...paths], out = [];
    await Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (q.length) out.push(await get(q.shift())); }));
    console.log(round, out.length, 'pages; bad', out.filter((r) => r.status !== 200).length, 'page-hits', out.filter((r) => r.how.startsWith('page-hit')).length, 'median ms', med(out.map((r) => r.ms)));
  }
  const q = paths.map((p) => `${p}?utm_source=x`), out = []; // skips the page cache, uses the data cache
  await Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (q.length) out.push(await get(q.shift())); }));
  console.log('data cache only', out.length, 'pages; bad', out.filter((r) => r.status !== 200).length, 'median ms', med(out.map((r) => r.ms)));
}
