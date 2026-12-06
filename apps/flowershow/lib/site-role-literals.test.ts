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
// site that compares against a literal. The REST/MCP `role: 'owner' | 'editor'`
// type and its zod enum are declarations, not comparisons, and stay allowed.
const FORBIDDEN =
  /[!=]==\s*['"](editor|lapsed_editor)['"]|['"]editor['"]\s*[!=]==|case\s+['"]editor['"]\s*:|['"]lapsed_editor['"]|\bcanManageSite\b|role:\s*['"]EDITOR['"]/;

describe('site role literals', () => {
  it.each([
    "role === 'editor'",
    'role !== "editor"',
    "'editor' === role",
    "'editor' !== role",
    "case 'editor':",
    "x === 'lapsed_editor'",
    'canManageSite(u, s)',
    "{ role: 'EDITOR' }",
  ])('flags %s', (src) => {
    expect(FORBIDDEN.test(src)).toBe(true);
  });

  it.each([
    "role: 'owner' | 'editor';",
    "z.enum(['owner', 'editor'])",
    "return role === 'owner' ? 'owner' : 'editor';",
    "role: { in: ['ADMIN', 'EDITOR'] }",
  ])('allows %s', (src) => {
    expect(FORBIDDEN.test(src)).toBe(false);
  });

  it('no stale role literal outside lib/site-authz.ts', () => {
    const files = sourceFiles([
      'app',
      'lib',
      'components',
      'server',
      'middleware.ts',
    ]);
    // A wrong root would walk nothing and pass silently.
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith('middleware.ts'))).toBe(true);
    const offenders = files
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
