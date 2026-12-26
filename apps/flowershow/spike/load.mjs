// Loads the test database: the app's real migrations, the version column and
// triggers, one made-up user, and a site made of this repo's public docs.
// Safe to repeat. See spike/README.md.
// Usage: SPIKE_TEST_DATABASE_URL=... node spike/load.mjs <host> --test-database [--remote] [--rows-only]
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import {
  extractDescription, extractInlineTags, frontmatterTags, getContentType,
  isFilePagePath, mergePageTags, pageSlugFromPath, tagIdentity,
} from '@flowershow/core';
import matter from 'gray-matter';
import { imageSize } from 'image-size';
import { migrate, SITE, testBucket, testDatabase, USER } from './test-target.mjs';

const host = process.argv[2];
if (!host || host.startsWith('--')) throw new Error('Give the host the Worker is served on, e.g. localhost:8797');
const { db, url, mark } = await testDatabase({ create: true });
await mark();
console.log(migrate(url).trim().split('\n').at(-1));
const { rows: [{ has }] } = await db.query(`SELECT count(*)::int AS has FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Site' AND column_name = 'content_version'`);
if (!has) await db.query(`BEGIN; ${readFileSync('spike/version.sql', 'utf8')} COMMIT;`);

const root = '../../content/flowershow-app';
const TEXT = /^(mdx?|css|json|csv|canvas|html|js|svg)$/;
const id = (s) => `c${createHash('sha256').update(s).digest('hex').slice(0, 24)}`;
const extOf = (path) => extname(path).slice(1).toLowerCase();
const files = readdirSync(root, { recursive: true }).filter((f) => {
  const st = statSync(join(root, f));
  return st.isFile() && st.size < (TEXT.test(extOf(f)) ? 1_000_000 : 80_000) && !f.split('/').some((p) => p.startsWith('.'));
});

const blobs = [], tags = [];
for (const path of files) {
  const buf = readFileSync(join(root, path));
  const ext = extOf(path);
  let metadata = null, dims = {};
  if (ext === 'md' || ext === 'mdx') {
    // Like the publish worker, a page with broken frontmatter still publishes.
    let data = {}, content = buf.toString();
    try { ({ data, content } = matter(content)); } catch {}
    metadata = { ...data, title: data.title ?? content.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').pop().replace(/\.mdx?$/, ''), description: data.description ?? extractDescription(content) ?? undefined };
    for (const t of mergePageTags(frontmatterTags(data), extractInlineTags(content)))
      tags.push({ id: id(path + t.tag), site_id: SITE, blob_id: id(path), tag: t.tag, identity: tagIdentity(t.tag), source: t.source });
  } else {
    try { dims = imageSize(buf); } catch {}
  }
  blobs.push({
    id: id(path), site_id: SITE, path, app_path: metadata || isFilePagePath(path) ? pageSlugFromPath(path) : null,
    permalink: metadata?.permalink ?? null, size: buf.length,
    sha: createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex'),
    metadata, extension: ext, width: dims.width ?? null, height: dims.height ?? null,
  });
}

if (!process.argv.includes('--rows-only')) {
  const bucket = await testBucket();
  const queue = [...files];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const path = queue.shift();
      await bucket.put(`${SITE}/main/raw/${path}`, readFileSync(join(root, path)), getContentType(extOf(path)));
    }
  }));
  await bucket.close();
}

await db.query('BEGIN');
await db.query(`INSERT INTO "User" (id, username, email, updated_at) VALUES ($1, 'app-review', 'demo@example.com', now()) ON CONFLICT (id) DO NOTHING`, [USER]);
await db.query(`INSERT INTO "Site" (id, subdomain, custom_domain, project_name, user_id, plan, updated_at, config_json, enable_rss, syntax_mode)
  VALUES ($1, 'demo-docs', $2, 'demo-docs', $3, 'PREMIUM', now(), '{"enableRss":true,"syntaxMode":"md"}', true, 'md')
  ON CONFLICT (id) DO UPDATE SET custom_domain = excluded.custom_domain`, [SITE, host, USER]);
await db.query(`INSERT INTO "Blob" (id, site_id, path, app_path, permalink, size, sha, metadata, extension, width, height, created_at, updated_at)
  SELECT id, site_id, path, app_path, permalink, size, sha, metadata, extension, width, height, now(), now()
  FROM jsonb_populate_recordset(NULL::"Blob", $1::jsonb)
  ON CONFLICT (site_id, path) DO UPDATE SET sha = excluded.sha, size = excluded.size, metadata = excluded.metadata, updated_at = excluded.updated_at`, [JSON.stringify(blobs)]);
await db.query(`INSERT INTO "Tag" (id, site_id, blob_id, tag, identity, source)
  SELECT id, site_id, blob_id, tag, identity, source FROM jsonb_populate_recordset(NULL::"Tag", $1::jsonb) ON CONFLICT DO NOTHING`, [JSON.stringify(tags)]);
await db.query('COMMIT');
await db.query('ANALYZE');
const { rows: [r] } = await db.query(`SELECT content_version AS version, (SELECT count(*)::int FROM "Blob") AS files, (SELECT count(*)::int FROM "Tag") AS tags FROM "Site" WHERE id = $1`, [SITE]);
console.log(`loaded for ${host}:`, r);
await db.end();
