import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isMembersOnly, isRestricted } from './privacy-mode';

describe('isRestricted', () => {
  it('is false only for PUBLIC', () => {
    expect(isRestricted('PUBLIC')).toBe(false);
    expect(isRestricted('PASSWORD')).toBe(true);
    expect(isRestricted('MEMBERS')).toBe(true);
    expect(isRestricted(null)).toBe(true);
    expect(isRestricted(undefined)).toBe(true);
  });
});

describe('isMembersOnly', () => {
  it('is true only for MEMBERS', () => {
    expect(isMembersOnly('MEMBERS')).toBe(true);
    expect(isMembersOnly('PUBLIC')).toBe(false);
    expect(isMembersOnly('PASSWORD')).toBe(false);
    expect(isMembersOnly(null)).toBe(false);
    expect(isMembersOnly(undefined)).toBe(false);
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
// itself is checked in exactly these files, and only this many times each.
const PASSWORD_LITERAL_ALLOWED: Record<string, number> = {
  'app/api/sites/id/[siteId]/login/route.ts': 1,
  'server/api/routers/site.ts': 2, // setReadAccess: hash required, hash kept only on PASSWORD
  'components/dashboard/form/read-access-form.tsx': 3, // password field shown, required; warning when leaving PASSWORD
  'app/(cloud)/dashboard/site/[id]/access/page.tsx': 1, // display only: warn that a removed member may know the password
  'lib/site-access.ts': 1,
  'lib/privacy-mode.ts': 0,
  'middleware.ts': 1, // visitor cookie only admits on PASSWORD
};
// Literal on either side of a comparison, `case 'PASSWORD'`, `includes('PASSWORD')`.
const PASSWORD_LITERAL =
  /[!=]==?\s*['"]PASSWORD['"]|['"]PASSWORD['"]\s*[!=]==?|case\s+['"]PASSWORD['"]|includes\(\s*['"]PASSWORD['"]/g;

const SCANNED_ROOTS = [
  'app',
  'lib',
  'components',
  'server',
  'trpc',
  'providers',
  'emails',
  'scripts',
  'middleware.ts',
];

// 'MEMBERS' is compared in exactly one place: isMembersOnly.
const MEMBERS_LITERAL_ALLOWED: Record<string, number> = {
  'lib/privacy-mode.ts': 1,
};
const MEMBERS_LITERAL =
  /[!=]==?\s*['"]MEMBERS['"]|['"]MEMBERS['"]\s*[!=]==?|case\s+['"]MEMBERS['"]|includes\(\s*['"]MEMBERS['"]/g;

describe('privacyMode literals', () => {
  it("'PASSWORD' comparisons appear only in the password-specific files, at the expected counts", () => {
    const actual: Record<string, number> = {};
    for (const f of sourceFiles(SCANNED_ROOTS)) {
      if (/\.test\.tsx?$/.test(f)) continue;
      const rel = f.slice(APP_ROOT.length + 1);
      const n = (readFileSync(f, 'utf8').match(PASSWORD_LITERAL) ?? []).length;
      if (n > 0 || rel in PASSWORD_LITERAL_ALLOWED) actual[rel] = n;
    }
    // Any file not on the allowlist is expected to have zero matches.
    const expected: Record<string, number> = { ...PASSWORD_LITERAL_ALLOWED };
    for (const rel of Object.keys(actual)) expected[rel] ??= 0;
    expect(actual).toEqual(expected);
  });

  it("'MEMBERS' comparisons appear only in lib/privacy-mode.ts", () => {
    const actual: Record<string, number> = {};
    for (const f of sourceFiles(SCANNED_ROOTS)) {
      if (/\.test\.tsx?$/.test(f)) continue;
      const rel = f.slice(APP_ROOT.length + 1);
      const n = (readFileSync(f, 'utf8').match(MEMBERS_LITERAL) ?? []).length;
      if (n > 0 || rel in MEMBERS_LITERAL_ALLOWED) actual[rel] = n;
    }
    expect(actual).toEqual(MEMBERS_LITERAL_ALLOWED);
  });
});
