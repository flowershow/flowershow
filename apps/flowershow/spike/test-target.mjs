// The test database and bucket the spike scripts may write to.
//
// The connection string comes from SPIKE_TEST_DATABASE_URL only, never from the
// app's own POSTGRES_* variables. A database is accepted when it is empty and
// `--test-database` is given (it is then marked), or when it carries the marker.
// Any account other than the made-up one means real data: always refused.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';

export const SITE = 'spikesite0000000000000000';
export const USER = 'spikeuser';
const ANON = 'anon000000000000000000000000'; // added by a migration
// In its own schema: Prisma refuses to migrate a `public` schema with tables in it.
const MARKER = 'spike_test.marker';

const refuse = (why) => {
  console.error(`Refusing to run: ${why}`);
  process.exit(1);
};

/** Opens the test database, or exits. `create` allows marking an empty one. */
export async function testDatabase({ create = false } = {}) {
  const url = process.env.SPIKE_TEST_DATABASE_URL;
  if (!url) refuse('set SPIKE_TEST_DATABASE_URL to the test database.');
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
  const marked = await one(`SELECT to_regclass('${MARKER}') IS NOT NULL`);
  if (!marked) {
    if (!create) refuse('the database has no test marker. Load it with spike/load.mjs first.');
    const tables = await one(`SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'`);
    if (tables > 0) refuse(`the database has no test marker and is not empty (${tables} tables).`);
    if (!process.argv.includes('--test-database')) refuse('pass --test-database to confirm this empty database is for tests.');
  }
  if (await one(`SELECT to_regclass('public."User"') IS NOT NULL`)) {
    const others = await one('SELECT count(*)::int FROM "User" WHERE id <> ALL($1)', [[USER, ANON]]);
    if (others > 0) refuse(`the database holds ${others} accounts besides the made-up one.`);
  }
  return {
    db,
    url,
    mark: () => db.query(`CREATE SCHEMA IF NOT EXISTS spike_test; CREATE TABLE IF NOT EXISTS ${MARKER} (marked_at timestamptz NOT NULL DEFAULT now())`),
  };
}

/** Stores site files: in wrangler's local bucket, or with `--remote` in the real test bucket. */
export async function testBucket() {
  const bucket = 'flowershow-cf-neon-content';
  if (!process.argv.includes('--remote')) {
    const { getPlatformProxy } = await import('wrangler');
    const proxy = await getPlatformProxy({
      configPath: 'spike/wrangler.bucket.jsonc',
      persist: { path: '.wrangler/state/v3' },
    });
    return {
      put: (key, body, contentType) => proxy.env.BUCKET.put(key, body, { httpMetadata: { contentType } }),
      close: () => proxy.dispose(),
    };
  }
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) refuse('--remote needs CLOUDFLARE_API_TOKEN.');
  const account = readFileSync('wrangler.neon.jsonc', 'utf8').match(/"account_id": "(\w+)"/)[1];
  return {
    async put(key, body, contentType) {
      const path = key.split('/').map(encodeURIComponent).join('/');
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${path}`, {
        method: 'PUT', body, headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
      });
      if (!res.ok) throw new Error(`upload ${key}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    },
    close: async () => {},
  };
}

/** The app's real migrations. */
export const migrate = (url) =>
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, POSTGRES_PRISMA_URL: url, POSTGRES_URL_NON_POOLING: url },
  }).toString();
