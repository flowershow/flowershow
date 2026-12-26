// Functional checks against the deployed test Worker. Runs requests in parallel.
// Usage: node spike/check.mjs <origin>
const origin = process.argv[2];
const cases = [
  ['/', 200, /Flowershow/], ['/docs', 200, /Docs|Documentation/i], ['/blog', 200, /blog/i],
  ['/changelog', 200, /changelog/i], ['/tags', 200, /tag/i], ['/pricing', 200, /pric/i],
  ['/docs/custom-domain', 307, /./], ['/config.json', 200, /siteName/],
  ['/custom.css', 200, /./], ['/README.md', 200, /./], ['/sitemap.xml', 200, /<urlset/],
  ['/rss.xml', 200, /<rss/], ['/llms.txt', 200, /./], ['/robots.txt', 200, /User-agent/i],
  ['/_og', 200, /PNG/], ['/no-such-page', 404, /./], ['/?utm_source=x', 200, /Flowershow/],
];
const out = await Promise.all(cases.map(async ([path, status, re]) => {
  const t = Date.now();
  try {
    const res = await fetch(origin + path, { signal: AbortSignal.timeout(30000), redirect: 'manual' });
    const body = await res.text();
    const ok = res.status === status && re.test(body) && !/Application error/.test(body) && (status !== 200 || !/__next_error__/.test(body));
    return `${ok ? 'ok  ' : 'FAIL'} ${path} ${res.status} ${body.length}b ${Date.now() - t}ms ${res.headers.get('x-spike') ?? ''}${res.status >= 500 ? ' ' + (body.match(/Error[^<]{0,80}\d{4}|<title>[^<]*/g) ?? []).join(' | ') : ''}`;
  } catch (e) { return `FAIL ${path} ${e.message}`; }
}));
console.log(out.join('\n'));
