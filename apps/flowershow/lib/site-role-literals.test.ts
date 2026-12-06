import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_ROOT = join(__dirname, '..');

// Same walker as lib/privacy-mode.test.ts.
function sourceFiles(roots: string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) {
        if (name === 'node_modules' || name === '.next') continue;
        walk(join(p, name));
      }
    } else if (/\.tsx?$/.test(p)) {
      out.push(p);
    }
  };
  for (const r of roots) {
    try {
      walk(join(APP_ROOT, r));
    } catch {
      // root does not exist
    }
  }
  return out;
}

// Role decisions go through lib/site-authz.ts (roleAllows, canPublishToSite,
// canAdminSite, ...), so a new role on the ladder cannot be missed at a call
// site that compares against a literal.
const FORBIDDEN =
  /[!=]==\s*['"](editor|lapsed_editor)['"]|['"]lapsed_editor['"]|\bcanManageSite\b|role:\s*['"]EDITOR['"]/;

describe('site role literals', () => {
  it('no stale role literal outside lib/site-authz.ts', () => {
    const offenders = sourceFiles([
      'app',
      'lib',
      'components',
      'server',
      'middleware.ts',
    ])
      .filter(
        (f) =>
          !f.endsWith('lib/site-authz.ts') &&
          !/\.test\.tsx?$|__tests__/.test(f),
      )
      .filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')))
      .map((f) => relative(APP_ROOT, f));
    expect(offenders).toEqual([]);
  });
});
