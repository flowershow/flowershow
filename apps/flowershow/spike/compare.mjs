// Compares page text on the test Worker with the same pages on the live site.
// Usage: node spike/compare.mjs <origin> <liveOrigin>
const [a, b] = process.argv.slice(2);
const paths = ['/docs', '/docs/faq', '/blog', '/changelog', '/docs/reference/custom-domain', '/docs/reference/config-file', '/about', '/pricing', '/'];
const text = async (o, p) => { const r = await fetch(o + p); const h = await r.text(); return { status: r.status, words: h.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean), client: h.includes('BAILOUT_TO_CLIENT_SIDE_RENDERING') }; };
await Promise.all(paths.map(async (p) => {
  const [x, y] = await Promise.all([text(a, p), text(b, p)]);
  const have = new Set(x.words); const uniq = [...new Set(y.words)]; const miss = uniq.filter((w) => !have.has(w));
  console.log(p, `status ${x.status}/${y.status}`, `words ${x.words.length}/${y.words.length}`, `live words missing here ${miss.length}/${uniq.length}`, x.client ? 'browser-rendered' : '', miss.slice(0, 8).join(' '));
}));
