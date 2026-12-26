// What readers see when parts of a publish fail or race. ~40 s.
// Usage: node spike/failures.mjs <origin>
import { readFileSync } from 'node:fs';
const [origin] = process.argv.slice(2);
const secret = readFileSync('.env.spike-admin', 'utf8').trim();
const SITE = 'spikesite0000000000000000', path = 'spike-fail.md', now = () => new Date().toISOString();
const admin = async (p, body) => { const r = await fetch(`${origin}/__spike/${p}`, { method: 'POST', body, headers: { 'x-spike-secret': secret } }); if (!r.ok) throw new Error(await r.text()); return r; };
const sql = async (sql, params = []) => (await admin('sql', JSON.stringify([{ sql, params }]))).json();
const file = (t) => admin(`file?key=${SITE}/main/raw/${path}`, `# Failure test\n\nThis page says ${t}.\n`);
const row = (sha) => sql(`INSERT INTO "Blob" (id, site_id, path, app_path, size, sha, metadata, extension, created_at, updated_at) VALUES ('spikefail', ?, ?, '/spike-fail', 50, ?, '{"title":"Failure test"}', 'md', ?, ?) ON CONFLICT (site_id, path) DO UPDATE SET sha = excluded.sha, updated_at = excluded.updated_at`, [SITE, path, sha, now(), now()]);
const read = async () => { const r = await fetch(`${origin}/spike-fail`); return { t: await r.text(), how: r.headers.get('x-spike') }; };
const say = (ok, what) => console.log(ok ? 'ok  ' : 'NOTE', what);
const run = Date.now();
try {
  await file(`one-${run}`); await row(`one-${run}`); await read();
  say((await read()).t.includes(`one-${run}`), 'published page is served');
  // File stored, but processing died before any row changed.
  await file(`two-${run}`);
  let r = await read();
  say(r.t.includes(`two-${run}`), `file stored, no row changed: reader sees ${r.t.includes(`one-${run}`) ? 'the OLD text' : 'the new text'} (${r.how})`);
  await sql(`INSERT INTO "Publish" (id, site_id, source, started_at) VALUES (?, ?, 'cli', ?)`, [`p${run}`, SITE, now()]);
  await sql(`UPDATE "Publish" SET completed_at = ? WHERE id = ?`, [now(), `p${run}`]);
  r = await read();
  say(r.t.includes(`two-${run}`), `after the publish is marked finished: ${r.t.includes(`two-${run}`) ? 'new text' : 'still old'} (${r.how})`);
  // Ten quick publishes while readers hammer: the last one must win.
  let stop = false; const readers = [1, 2, 3, 4].map(async () => { let n = 0; while (!stop) { await read(); n++; } return n; });
  let last; for (let i = 0; i < 10; i++) { last = `burst${i}-${run}`; await file(last); await row(last); }
  const after = await Promise.all([1, 2, 3, 4, 5, 6].map(read)); stop = true;
  const n = (await Promise.all(readers)).reduce((a, b) => a + b, 0);
  say(after.every((x) => x.t.includes(last)), `10 publishes under ${n} concurrent reads: ${after.filter((x) => !x.t.includes(last)).length} of 6 reads stale afterwards`);
  // Deleted page.
  await sql(`DELETE FROM "Blob" WHERE id = 'spikefail'`);
  const gone = await fetch(`${origin}/spike-fail`); await gone.text(); say(gone.status === 404, `deleted page: ${gone.status} at once`);
} finally { await sql(`DELETE FROM "Blob" WHERE id = 'spikefail'`); await sql(`DELETE FROM "Publish" WHERE id = ?`, [`p${run}`]); }
