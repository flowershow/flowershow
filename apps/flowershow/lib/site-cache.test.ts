import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, findUnique, options } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  findUnique: vi.fn(),
  options: [] as { revalidate: number; tags: string[] }[],
}));

// Like Next's: keyed by key parts, and a throw is not stored.
vi.mock('next/cache', () => ({
  unstable_cache:
    (
      fn: () => Promise<unknown>,
      parts: string[],
      opts: { revalidate: number; tags: string[] },
    ) =>
    async () => {
      options.push(opts);
      const key = JSON.stringify(parts);
      if (!store.has(key)) store.set(key, await fn());
      return store.get(key);
    },
}));
vi.mock('@/server/db', () => ({ default: { siteVersion: { findUnique } } }));

import { siteCache } from './site-cache';

const opts = { siteId: 's1', name: 'read', deps: ['a'] as unknown[] };

describe('siteCache', () => {
  beforeEach(() => {
    store.clear();
    options.length = 0;
    findUnique.mockReset().mockResolvedValue({ version: 'v1' });
  });

  it('serves the stored copy while the version is the same', async () => {
    const fn = vi.fn().mockResolvedValue('page');
    expect(await siteCache(fn, opts)).toBe('page');
    expect(await siteCache(fn, opts)).toBe('page');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('reads again as soon as the version changes', async () => {
    await siteCache(async () => 'old', opts);
    findUnique.mockResolvedValue({ version: 'v2' });
    expect(await siteCache(async () => 'new', opts)).toBe('new');
  });

  it('keeps sites, names and outside values apart', async () => {
    await siteCache(async () => 1, opts);
    expect(await siteCache(async () => 2, { ...opts, siteId: 's2' })).toBe(2);
    expect(await siteCache(async () => 3, { ...opts, name: 'other' })).toBe(3);
    expect(await siteCache(async () => 4, { ...opts, deps: ['b'] })).toBe(4);
  });

  it('never stores a failure', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage down'))
      .mockResolvedValue('page');
    await expect(siteCache(fn, opts)).rejects.toThrow('storage down');
    expect(await siteCache(fn, opts)).toBe('page');
  });

  it('keeps the tags, so purges still work', async () => {
    await siteCache(async () => 1, { ...opts, tags: ['s1-config'] });
    expect(options[0]).toEqual({ revalidate: 3600, tags: ['s1', 's1-config'] });
  });

  it.each([
    ['there is no version row', () => findUnique.mockResolvedValue(null)],
    [
      'the lookup fails (table missing, say)',
      () => findUnique.mockRejectedValue(new Error('no table')),
    ],
  ])('lasts 60 seconds when %s', async (_, setup) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setup();
    expect(await siteCache(async () => 'page', opts)).toBe('page');
    expect(options[0]!.revalidate).toBe(60);
  });

  it('never brings back an old copy when a later lookup fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    findUnique.mockRejectedValue(new Error('database down'));
    await siteCache(async () => 'old', opts);
    vi.advanceTimersByTime(60_000);
    expect(await siteCache(async () => 'new', opts)).toBe('new');
    vi.useRealTimers();
  });
});

/** Source files that could cache site data. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /(?<!\.test)\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

describe('call sites', () => {
  // Reads the source text, so it misses: helpers outside lib/listing and
  // lib/post, tables reached through a nested select, and `User` fields other
  // than the username (the only one whose change renews the version).
  it('read only tables whose changes renew the version', () => {
    const migration = readFileSync(
      join(
        __dirname,
        '../prisma/migrations/20261227120000_site_version/migration.sql',
      ),
      'utf8',
    );
    const covered = new Set(
      [...migration.matchAll(/CREATE TRIGGER .*? ON "(\w+)"/g)].map((m) =>
        m[1]!.toLowerCase(),
      ),
    );
    const cached = files.flatMap(({ path, text }) =>
      /lib\/(listing|post)\//.test(path)
        ? [text]
        : [
            ...text.matchAll(
              /(?:siteCache\(|const load = async)[\s\S]*?name: '/g,
            ),
          ].map((m) => m[0]),
    );
    const read = cached.flatMap((text) =>
      [
        ...text.matchAll(
          /\b(?:db|prisma)\.(\w+)\.(?:find|count|group|aggregate)/g,
        ),
        ...text.matchAll(/\b(?:FROM|JOIN) "(\w+)"/g),
      ].map((m) => m[1]!.toLowerCase()),
    );
    expect(read.length).toBeGreaterThan(10);
    expect([...new Set(read)].filter((t) => !covered.has(t))).toEqual([]);
  });

  const root = join(__dirname, '..');
  const files = ['app', 'components', 'lib', 'server']
    .flatMap((d) => sources(join(root, d)))
    .filter((f) => !f.endsWith('lib/site-cache.ts'))
    .map((path) => ({ path, text: readFileSync(path, 'utf8') }));

  it('all have their own name', () => {
    const calls = files.flatMap(({ text }) => text.match(/siteCache\(/g) ?? []);
    const names = files
      .filter(({ text }) => text.includes('siteCache('))
      .flatMap(({ text }) =>
        [...text.matchAll(/\bname: '([^']+)',\s*deps:/g)].map((m) => m[1]),
      );
    expect(names).toHaveLength(calls.length);
    expect(new Set(names).size).toBe(names.length);
  });

  it('only analytics uses unstable_cache directly', () => {
    const direct = files
      .filter(({ text }) => /\bunstable_cache\(/.test(text))
      .map(({ path }) => path.slice(root.length + 1));
    expect(direct.every((p) => p.startsWith('lib/site-analytics/'))).toBe(true);
  });
});
