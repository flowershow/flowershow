import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isRestricted } from './privacy-mode';

describe('isRestricted', () => {
  it('is false only for PUBLIC', () => {
    expect(isRestricted('PUBLIC')).toBe(false);
    expect(isRestricted('PASSWORD')).toBe(true);
    expect(isRestricted('MEMBERS')).toBe(true);
    expect(isRestricted(null)).toBe(true);
    expect(isRestricted(undefined)).toBe(true);
  });
});

const APP_ROOT = join(__dirname, '..');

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

// Every "is this site not public?" check must go through isRestricted, so a
// third mode (MEMBERS, PR 2) cannot be forgotten at one of them. The password
// itself is checked in exactly these files.
const PASSWORD_LITERAL_ALLOWED = [
  'app/api/sites/id/[siteId]/login/route.ts',
  'server/api/routers/site.ts',
  'components/dashboard/form/site-password-form.tsx',
  'lib/site-access.ts',
  'app/(public)/site/[user]/[project]/layout.tsx', // logout button only
  'lib/privacy-mode.ts',
];
describe('privacyMode literals', () => {
  it("no 'PASSWORD' comparison outside the password-specific files", () => {
    const offenders = sourceFiles([
      'app',
      'lib',
      'components',
      'server',
      'middleware.ts',
    ])
      .filter((f) => !PASSWORD_LITERAL_ALLOWED.some((a) => f.endsWith(a)))
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /[!=]==?\s*['"]PASSWORD['"]/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(APP_ROOT.length + 1));
    expect(offenders).toEqual([]);
  });
});
