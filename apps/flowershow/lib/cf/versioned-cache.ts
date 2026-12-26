// Spike (flwrprd-8ks): cache entries keyed by the site's content version.
//
// Every entry's key holds the site's `content_version`, which a database trigger
// bumps on any change to the site or its files. A publish moves the version on,
// so older entries are never read again: nothing expires and nothing is purged.
import { getCloudflareContext } from '@opennextjs/cloudflare';
import superjson from 'superjson';
import { siteGateSelect } from '@/lib/site-access';
import prisma from '@/server/db';
import { readEntry, today, writeEntry } from '@/spike/entry-store';
import type { SpikeEnv } from '@/spike/types';

const cf = () => {
  const { env, ctx } = getCloudflareContext();
  return { env: env as unknown as SpikeEnv, ctx };
};

/** The site this request was routed to (resolved once, in worker.ts). */
export const requestSiteId = () => cf().env.REQ?.head?.id ?? null;

async function siteVersion(siteId: string): Promise<number | null> {
  const req = cf().env.REQ;
  if (req?.head?.id === siteId) return req.head.version;
  if (req?.versions.has(siteId)) return req.versions.get(siteId)!;
  const row = await prisma.site.findUnique({
    where: { id: siteId },
    select: { contentVersion: true },
  });
  if (row) req?.versions.set(siteId, row.contentVersion);
  return row?.contentVersion ?? null;
}

async function through(
  siteId: string,
  key: unknown[],
  load: () => Promise<string>,
): Promise<string> {
  const version = await siteVersion(siteId);
  if (version === null) return load();
  const { env, ctx } = cf();
  const id = `data/${env.CF_VERSION_METADATA.id}/${siteId}/${version}/${today()}/${await digest(JSON.stringify(key))}`;
  // Memory only: an R2 read costs more than the small query it would save, and
  // finished pages are kept in R2 anyway (spike/page-cache.ts).
  const hit = await readEntry(env, id, { memoryOnly: true });
  if (hit !== null) return hit;
  const value = await load();
  writeEntry(env, ctx, id, value, { persist: false });
  return value;
}

/** Dates survive (superjson). */
export async function versioned<T>(
  siteId: string,
  key: unknown[],
  load: () => Promise<T>,
): Promise<T> {
  return superjson.parse<T>(
    await through(siteId, key, async () => superjson.stringify(await load())),
  );
}

/** Same signature as next/cache's. The first tag is always the site id here. */
export function unstable_cache<A extends unknown[], T>(
  fn: (...args: A) => Promise<T>,
  keyParts?: string[],
  options?: { tags?: string[]; revalidate?: number | false },
): (...args: A) => Promise<T> {
  return async (...args: A) => {
    const siteId = options?.tags?.[0];
    if (!siteId) return fn(...args);
    const key = [fn.toString(), keyParts ?? [], args];
    // Plain JSON, as unstable_cache does; each caller gets its own copy.
    const json = await through(siteId, key, async () =>
      JSON.stringify({ v: await fn(...args) }),
    );
    return JSON.parse(json).v as T;
  };
}

/** The access and routing fields of a site, cached like everything else. */
export const siteGate = (siteId: string) =>
  versioned(siteId, ['site-gate'], () =>
    prisma.site.findUnique({ where: { id: siteId }, select: siteGateSelect }),
  );

async function digest(text: string) {
  const buf = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(buf)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
