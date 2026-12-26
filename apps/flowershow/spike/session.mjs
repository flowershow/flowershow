// Signed-in and private-site checks on the test Worker.
// Usage: node spike/session.mjs <siteOrigin> <cloudOrigin>
import { readFileSync } from 'node:fs';
const [origin, cloud] = process.argv.slice(2);
const secret = readFileSync('.env.spike-admin', 'utf8').trim();
const password = readFileSync('.env.spike-login-password', 'utf8').trim();
const sql = (sql, params = []) => fetch(`${origin}/__spike/sql`, { method: 'POST', headers: { 'x-spike-secret': secret }, body: JSON.stringify([{ sql, params }]) }).then((r) => r.json());
const SITE = 'spikesite0000000000000000';
const jar = new Map();
const go = async (url, init = {}) => {
  const res = await fetch(url, { redirect: 'manual', ...init, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers } });
  for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  return res;
};
const say = (ok, what) => console.log(ok ? 'ok  ' : 'FAIL', what);

let r = await go(`${cloud}/`); say([302, 307].includes(r.status), `dashboard sends visitors to login (${r.status} ${r.headers.get('location')})`);
r = await go(`${cloud}/login`); say(r.status === 200, `login page ${r.status}`);
const { csrfToken } = await (await go(`${cloud}/api/auth/csrf`)).json();
r = await go(`${cloud}/api/auth/callback/review-login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken, email: 'demo@example.com', password, json: 'true' }) });
say(r.status === 200 && [...jar.keys()].some((k) => k.includes('session-token')), `password sign-in ${r.status} ${(await r.text()).slice(0, 120)}`);
for (const p of ['/', '/settings', '/tokens', `/site/${SITE}/settings`, `/site/${SITE}/settings/appearance`, `/site/${SITE}/access`]) {
  r = await go(cloud + p); const b = await r.text();
  say(r.status === 200 && !/Application error/.test(b), `dashboard ${p} ${r.status} ${b.length}b`);
}
// Settings change through the app's own API must show at once on the public site.
const title = `Demo ${Date.now()}`;
r = await go(`${cloud}/api/trpc/site.updateDbConfig?batch=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ 0: { json: { siteId: SITE, config: { banner: { text: title } } } } }) });
const t = await r.text(); console.log('     settings save:', r.status, t.slice(0, 160));
let pub = await (await fetch(origin + '/docs')).text(); say(pub.includes(title), 'settings change shows on the next public page view');
// Public to private: the cached page must stop being served at once.
await fetch(origin + '/docs').then((x) => x.text());
const hit = await fetch(origin + '/docs'); await hit.text(); console.log('     before going private:', hit.status, hit.headers.get('x-spike'));
await sql(`UPDATE "Site" SET privacy_mode = 'PASSWORD' WHERE id = ?`, [SITE]);
try {
  const results = await Promise.all(['/docs', '/', '/custom.css', '/README.md', '/sitemap.xml', '/llms.txt', '/docs?page=1'].map(async (p) => { const x = await fetch(origin + p, { redirect: 'manual' }); return [p, x.status, x.headers.get('location'), (await x.text()).length]; }));
  for (const [p, status, loc, len] of results) say(status !== 200, `private ${p}: ${status} ${loc ?? ''} ${len}b`);
} finally { await sql(`UPDATE "Site" SET privacy_mode = 'PUBLIC' WHERE id = ?`, [SITE]); }
pub = await fetch(origin + '/docs'); say(pub.status === 200, `public again: ${pub.status}`);
