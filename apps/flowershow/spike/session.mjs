// Signed-in, private-site and transaction checks on the Postgres test Worker.
// Usage: SPIKE_TEST_DATABASE_URL=... node spike/session.mjs <origin> [--cloud-host=<host>]
// Locally the dashboard's hostname (from .env.production) is sent as the Host header.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { SITE, testDatabase } from './test-target.mjs';

const origin = process.argv[2];
const envFile = readFileSync('.env.production', 'utf8');
const cloudHost = process.argv.find((a) => a.startsWith('--cloud-host='))?.slice(13) ?? envFile.match(/^NEXT_PUBLIC_CLOUD_DOMAIN=(.+)$/m)[1];
const password = readFileSync('.env.spike-login-password', 'utf8').trim();
const { db } = await testDatabase();
const jar = new Map();
/** fetch cannot set Host, so the dashboard is asked for with node:http. */
const cloud = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const url = new URL(origin + path);
  const req = (url.protocol === 'https:' ? https : http).request(url, { method, timeout: 30_000, headers: { host: cloudHost, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers, ...(body && { 'content-length': Buffer.byteLength(body) }) } }, async (res) => {
    for (const c of res.headers['set-cookie'] ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    let text = '';
    for await (const chunk of res) text += chunk;
    resolve({ status: res.statusCode, location: res.headers.location, text });
  });
  req.on('error', reject).on('timeout', () => req.destroy(new Error('timeout'))).end(body);
});
const site = async (path) => { const r = await fetch(origin + path, { redirect: 'manual' }); return { status: r.status, how: r.headers.get('x-spike'), text: await r.text() }; };
const say = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) process.exitCode = 1; };
const trpc = (name, json) => cloud(`/api/trpc/${name}?batch=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ 0: { json } }) });

try {
  let r = await cloud('/'); say(r.status === 307, `dashboard sends visitors to login (${r.status})`);
  const { csrfToken } = JSON.parse((await cloud('/api/auth/csrf')).text);
  r = await cloud('/api/auth/callback/review-login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken, email: 'demo@example.com', password, json: 'true' }).toString() });
  say(r.status === 200 && [...jar.keys()].some((k) => k.includes('session-token')), `password sign-in ${r.status}`);
  for (const p of ['/', '/tokens', `/site/${SITE}/settings`, `/site/${SITE}/settings/appearance`, `/site/${SITE}/access`]) {
    r = await cloud(p); say(r.status === 200 && r.text.trimEnd().endsWith('</html>') && !/Application error/.test(r.text), `dashboard ${p} ${r.status} ${r.text.length}b`);
  }
  const title = `Demo ${Date.now()}`;
  r = await trpc('site.updateDbConfig', { siteId: SITE, config: { banner: { text: title } } });
  say(r.status === 200, `settings save ${r.status}`);
  say((await site('/docs')).text.includes(title), 'the change shows on the next public page view');

  // Public to private: the cached page must stop being served at once.
  await site('/docs'); r = await site('/docs'); say(r.how?.startsWith('page-hit'), `cached before going private (${r.how})`);
  await db.query(`UPDATE "Site" SET privacy_mode = 'PASSWORD' WHERE id = $1`, [SITE]);
  try {
    for (const p of ['/docs', '/', '/custom.css', '/README.md', '/sitemap.xml', '/llms.txt', '/docs?page=1']) { r = await site(p); say(r.status !== 200, `private ${p}: ${r.status}`); }
  } finally { await db.query(`UPDATE "Site" SET privacy_mode = 'PUBLIC' WHERE id = $1`, [SITE]); }
  r = await site('/docs'); say(r.status === 200, `public again: ${r.status}`);

  // Transactions: the app counts and inserts under a lock, so requests at the
  // same moment must not overshoot the limit on sites without an account.
  const made = await Promise.all(Array.from({ length: 40 }, () => cloud('/api/sites/anon', { method: 'POST' })));
  const count = (s) => made.filter((m) => m.status === s).length;
  const { rows: [{ n }] } = await db.query(`SELECT count(*)::int AS n FROM "Site" WHERE is_temporary`);
  // The test build has no search service, which each new site needs after its
  // transaction has committed: those requests answer 500 with the row in place.
  const limit = Number(readFileSync('lib/anon-rate-limit.ts', 'utf8').match(/LIMIT_PER_HOUR = (\d+)/)[1]);
  say(n === limit && count(429) === 40 - limit, `40 sites without an account asked for at once: ${n} rows made, limit ${limit}, ${count(429)} refused, ${count(500)} failed after commit (no search service)`);
} finally {
  await db.query(`DELETE FROM "Site" WHERE is_temporary`);
  await db.end();
}
