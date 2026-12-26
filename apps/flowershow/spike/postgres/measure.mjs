// Cost of the version trigger on Postgres: publishes 600 files over 10
// connections, with and without it. Usage: node measure.mjs <url>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const postgres = createRequire(new URL('../../../cloudflare-worker/package.json', import.meta.url))('postgres');
const url = process.argv[2];
const sql = postgres(url, { max: 10, onnotice() {} });
const setup = `DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE TABLE "Site"(id text primary key, name text);
CREATE TABLE "Blob"(id text primary key, site_id text references "Site"(id) on delete cascade, path text, sha text, unique(site_id, path));
CREATE TABLE "Tag"(id text primary key, site_id text, blob_id text, tag text);
INSERT INTO "Site" VALUES ('s1','one'),('s2','two');`;
const triggers = ['Blob', 'Tag'].map((t) => ['INSERT:NEW', 'UPDATE:NEW', 'DELETE:OLD'].map((o) => {
  const [op, tab] = o.split(':');
  return `CREATE TRIGGER v_${op} AFTER ${op} ON "${t}" REFERENCING ${tab} TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION bump_site_version();`;
}).join('\n')).join('\n');
async function publish(round) {
  const q = Array.from({ length: 600 }, (_, i) => i);
  const t = performance.now();
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (q.length) {
      const i = q.shift();
      await sql`INSERT INTO "Blob" VALUES (${'b' + i}, 's1', ${'p' + i}, ${'r' + round}) ON CONFLICT (site_id, path) DO UPDATE SET sha = EXCLUDED.sha`;
      for (let k = 0; k < 5; k++) await sql`INSERT INTO "Tag" VALUES (${`t${i}-${k}`}, 's1', ${'b' + i}, ${'r' + round}) ON CONFLICT (id) DO UPDATE SET tag = EXCLUDED.tag`;
    }
  }));
  return Math.round(performance.now() - t);
}
for (const mode of ['no trigger', 'trigger']) {
  await sql.unsafe(setup);
  if (mode === 'trigger') await sql.unsafe(readFileSync(new URL('./version-triggers.sql', import.meta.url), 'utf8') + triggers);
  const times = [];
  for (let r = 0; r < 4; r++) times.push(await publish(r));
  console.log(mode, '600 files x 6 writes, 10 connections, ms per publish:', times.join(' '));
}
const v = async () => Number((await sql`SELECT version FROM "SiteVersion" WHERE site_id='s1'`)[0].version);
const a = await v(); await sql`UPDATE "Blob" SET sha='bulk'`; const b = await v();
await sql.begin(async (tx) => { await tx`UPDATE "Blob" SET sha='x' WHERE id='b1'`; throw new Error('rollback'); }).catch(() => {});
const c = await v(); await sql`DELETE FROM "Site" WHERE id='s1'`.catch((e) => console.log('site delete failed:', e.message));
console.log(`600-row statement bumps by ${b - a}; rolled-back write bumps by ${c - b}; versions left after site delete: ${(await sql`SELECT count(*) FROM "SiteVersion"`)[0].count}`);
await sql.end();
