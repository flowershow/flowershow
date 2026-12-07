import type { Page } from '@playwright/test';
import { CLOUD } from './auth';

/**
 * Call a tRPC mutation the way the dashboard does (batched, superjson), with
 * the page's session cookie. Returns the HTTP status and, on error, the tRPC
 * error code (e.g. `FORBIDDEN`, `NOT_FOUND`).
 */
export async function trpcMutation(
  page: Page,
  path: string,
  input: unknown,
): Promise<{ status: number; code?: string }> {
  const res = await page.request.post(`${CLOUD}/api/trpc/${path}?batch=1`, {
    data: { '0': { json: input } },
  });
  const body = await res.json().catch(() => null);
  const item = Array.isArray(body) ? body[0] : body;
  const code = item?.error?.json?.data?.code;
  return {
    status: res.status(),
    code: typeof code === 'string' ? code : undefined,
  };
}

/**
 * Call a tRPC query the way the dashboard does (batched GET, superjson), with
 * the page's cookies. Returns the HTTP status and, on error, the tRPC error
 * code (e.g. `UNAUTHORIZED`).
 */
export async function trpcQuery(
  page: Page,
  path: string,
  input: unknown,
): Promise<{ status: number; code?: string }> {
  const encoded = encodeURIComponent(JSON.stringify({ '0': { json: input } }));
  const res = await page.request.get(
    `${CLOUD}/api/trpc/${path}?batch=1&input=${encoded}`,
  );
  const body = await res.json().catch(() => null);
  const item = Array.isArray(body) ? body[0] : body;
  const code = item?.error?.json?.data?.code;
  return {
    status: res.status(),
    code: typeof code === 'string' ? code : undefined,
  };
}
