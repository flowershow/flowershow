import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// flat-ui builds a cell's link as an HTML string from the cell text. Upstream
// leaves `"` in the URL unescaped, so a CSV cell could inject attributes into
// the anchor. Our pnpm patch (patches/@githubocto__flat-ui.patch) escapes the
// URL. flat-ui's Grid is virtualised and does not render in jsdom, so this
// checks that the patch is applied to the bundles the app and Node load.
describe('@githubocto/flat-ui patch', () => {
  const dist = path.dirname(
    createRequire(import.meta.url).resolve('@githubocto/flat-ui/package.json'),
  );
  for (const file of ['flat-ui.esm.js', 'flat-ui.cjs.development.js']) {
    it(`${file} escapes the URL it puts in a link`, () => {
      const source = readFileSync(path.join(dist, 'dist', file), 'utf8');
      expect(source).toContain('function escapeHtml');
      expect(source).toContain('escapeHtml(matches[0].url)');
      expect(source).not.toMatch(/"<a href=\\"" \+ matches\[0\]\.url/);
    });
  }
  it('the minified bundle escapes it too', () => {
    const source = readFileSync(
      path.join(dist, 'dist', 'flat-ui.cjs.production.min.js'),
      'utf8',
    );
    expect(source).toContain('.replace(/"/g,"&quot;")');
    expect(source).not.toContain(`'<a href="'+e[0].url`);
  });
});
