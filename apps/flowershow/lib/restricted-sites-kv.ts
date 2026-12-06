import { env } from '@/env.mjs';
import {
  CLOUDFLARE_ACCOUNT_ID,
  RESTRICTED_SITES_KV_NAMESPACE_ID,
} from '@/lib/restricted-sites-kv-config';

// The constants live in a separate module so tests can substitute them.
export { CLOUDFLARE_ACCOUNT_ID, RESTRICTED_SITES_KV_NAMESPACE_ID };

const API = 'https://api.cloudflare.com/client/v4';

let warned = false;

/** Returns the base URL and token, or null when not configured (non-production). Throws in production. */
function config(): { base: string; token: string } | null {
  const token = env.CLOUDFLARE_API_TOKEN;
  const ns = RESTRICTED_SITES_KV_NAMESPACE_ID;
  if (token && ns) {
    return {
      base: `${API}/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${ns}`,
      token,
    };
  }
  if (env.NEXT_PUBLIC_VERCEL_ENV === 'production') {
    throw new Error('Restricted-sites KV is not configured');
  }
  if (!warned) {
    warned = true;
    console.warn(
      'Restricted-sites KV is not configured (CLOUDFLARE_API_TOKEN / namespace id); skipping.',
    );
  }
  return null;
}

async function failure(what: string, res: Response): Promise<Error> {
  let detail = '';
  try {
    const body = (await res.json()) as { errors?: { message?: string }[] };
    detail = body?.errors?.[0]?.message ?? '';
  } catch {
    // not JSON
  }
  return new Error(
    `Restricted-sites KV ${what} failed: ${res.status}${detail ? ` ${detail}` : ''}`,
  );
}

/**
 * Marks `siteId` restricted (PUT value "1") or public (DELETE) in the Worker's
 * KV. In production a missing token or namespace id throws; elsewhere it warns
 * once and returns. Throws on a non-2xx (404 on DELETE counts as success).
 */
export async function setSiteRestricted(
  siteId: string,
  restricted: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  const url = `${cfg.base}/values/${encodeURIComponent(siteId)}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
  };
  if (restricted) {
    headers['Content-Type'] = 'text/plain';
    const res = await fetchImpl(url, {
      method: 'PUT',
      headers,
      body: '1',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw await failure('PUT', res);
  } else {
    const res = await fetchImpl(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 404) throw await failure('DELETE', res);
  }
}

/** Lists every key in the namespace (pages through the cursor). */
export async function listRestrictedSiteIds(
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const cfg = config();
  if (!cfg) return [];
  const ids: string[] = [];
  let cursor = '';
  do {
    const url = `${cfg.base}/keys${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw await failure('list', res);
    const body = (await res.json()) as {
      result: { name: string }[];
      result_info?: { cursor?: string };
    };
    ids.push(...body.result.map((k) => k.name));
    cursor = body.result_info?.cursor ?? '';
  } while (cursor);
  return ids;
}
