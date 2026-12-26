// Immutable entries: per-isolate memory in front of R2. Safe without expiry
// because a key's value never changes.
import type { SpikeEnv } from './types';

/** Part of every key: listings of upcoming and past items depend on the day. */
export const today = () => new Date().toISOString().slice(0, 10);

const MAX_BYTES = 24 * 1024 * 1024;
const mem = new Map<string, string>();
let bytes = 0;

function remember(key: string, value: string) {
  if (value.length > MAX_BYTES / 8 || mem.has(key)) return;
  mem.set(key, value);
  bytes += value.length;
  for (const [k, v] of mem) {
    if (bytes <= MAX_BYTES) break;
    mem.delete(k);
    bytes -= v.length;
  }
}

export async function readEntry(
  env: SpikeEnv,
  key: string,
  { memoryOnly = false } = {},
): Promise<string | null> {
  const hit = mem.get(key);
  if (hit !== undefined) {
    mem.delete(key); // move to the recent end
    mem.set(key, hit);
    if (env.REQ) env.REQ.memHits++;
    return hit;
  }
  const obj = memoryOnly ? null : await env.CACHE_BUCKET.get(key);
  if (!obj) {
    if (env.REQ) env.REQ.misses++;
    return null;
  }
  const value = await obj.text();
  if (env.REQ) env.REQ.r2Hits++;
  remember(key, value);
  return value;
}

export function writeEntry(
  env: SpikeEnv,
  ctx: { waitUntil(p: Promise<unknown>): void },
  key: string,
  value: string,
  { persist = true } = {},
) {
  remember(key, value);
  if (persist) {
    ctx.waitUntil(
      env.CACHE_BUCKET.put(key, value).catch((e) =>
        console.error('cache write failed', e),
      ),
    );
  }
}
