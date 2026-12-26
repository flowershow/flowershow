// Seeds the test Worker with this repo's public docs (content/flowershow-app).
// Usage: node spike/seed.mjs <origin> <customDomain>
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import {
  extractDescription, extractInlineTags, frontmatterTags, getContentType,
  isFilePagePath, mergePageTags, pageSlugFromPath, tagIdentity,
} from '@flowershow/core';
import matter from 'gray-matter';
import { imageSize } from 'image-size';

const [origin, domain] = process.argv.slice(2);
const secret = readFileSync('.env.spike-admin', 'utf8').trim();
const root = '../../content/flowershow-app';
const SITE = 'spikesite0000000000000000';
const call = async (path, init) => {
  const res = await fetch(`${origin}/__spike/${path}`, { method: 'POST', ...init, headers: { 'x-spike-secret': secret, ...init.headers } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
};
const sql = async (list) => (await call('sql', { body: JSON.stringify(list) })).json();
const now = new Date().toISOString();
const id = (s) => `c${createHash('sha256').update(s).digest('hex').slice(0, 24)}`;

const [{ rows }] = await sql([{ sql: `SELECT count(*) FROM sqlite_master WHERE name = 'Site'` }]);
if (rows[0][0] === 0) {
  await call('script', { body: readFileSync('prisma/sqlite/init.sql', 'utf8') });
  await call('script', { body: readFileSync('prisma/sqlite/version-triggers.sql', 'utf8') });
}
const config = readFileSync(join(root, 'config.json'), 'utf8');
await sql([
  { sql: `INSERT OR IGNORE INTO "User" (id, username, email, updated_at) VALUES ('spikeuser', 'app-review', 'demo@example.com', ?)`, params: [now] },
  { sql: `INSERT OR IGNORE INTO "Site" (id, subdomain, custom_domain, project_name, user_id, plan, updated_at, config_json, enable_rss, syntax_mode) VALUES (?, 'demo-docs', ?, 'demo-docs', 'spikeuser', 'PREMIUM', ?, '{"enableRss":true,"syntaxMode":"md"}', 1, 'md')`, params: [SITE, domain, now] },
]);

const files = readdirSync(root, { recursive: true }).filter((f) => {
  const st = statSync(join(root, f));
  return st.isFile() && st.size < (/\.(mdx?|css|json|csv|canvas|html|js|svg)$/.test(f) ? 1_000_000 : 80_000) && !f.split('/').some((p) => p.startsWith('.'));
});
const pool = async (items, n, fn) => {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
};
const statements = [];
await pool(files, 24, async (path) => {
  const buf = readFileSync(join(root, path));
  const ext = extname(path).slice(1).toLowerCase();
  const text = /^(mdx?|css|json|csv|canvas|html|js|svg)$/.test(ext);
  if (!process.argv.includes('--rows-only') && (text || !process.argv.includes('--text-only'))) await call(`file?key=${encodeURIComponent(`${SITE}/main/raw/${path}`)}`, { body: buf, headers: { 'content-type': getContentType(ext) } });
  let metadata = null, tags = [], dims = {};
  if (ext === 'md' || ext === 'mdx') {
    // Like the publish worker, a page with broken frontmatter still publishes.
    let data = {}, content = buf.toString();
    try { ({ data, content } = matter(content)); } catch {}
    metadata = { ...data, title: data.title ?? content.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').pop().replace(/\.mdx?$/, ''), description: data.description ?? extractDescription(content) ?? undefined };
    tags = mergePageTags(frontmatterTags(data), extractInlineTags(content));
  } else {
    try { dims = imageSize(buf); } catch {}
  }
  const page = metadata || isFilePagePath(path);
  const bid = id(path);
  statements.push({
    sql: `INSERT INTO "Blob" (id, site_id, path, app_path, permalink, size, sha, metadata, extension, width, height, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (site_id, path) DO UPDATE SET sha = excluded.sha, size = excluded.size, metadata = excluded.metadata, updated_at = excluded.updated_at`,
    params: [bid, SITE, path, page ? pageSlugFromPath(path) : null, metadata?.permalink ?? null, buf.length, createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex'), metadata ? JSON.stringify(metadata) : null, ext, dims.width ?? null, dims.height ?? null, now, now],
  });
  for (const t of tags) {
    statements.push({ late: true, sql: `INSERT OR IGNORE INTO "Tag" (id, site_id, blob_id, tag, identity, source) VALUES (?,?,?,?,?,?)`, params: [id(path + t.tag), SITE, bid, t.tag, tagIdentity(t.tag), t.source] });
  }
});
for (const late of [false, true]) {
  const list = statements.filter((s) => !!s.late === late).map(({ sql, params }) => ({ sql, params }));
  for (let i = 0; i < list.length; i += 50) await sql(list.slice(i, i + 50));
}
console.log(files.length, 'files;', (await sql([{ sql: 'SELECT content_version, (SELECT count(*) FROM "Blob") FROM "Site"' }]))[0].rows);
