import { getCloudflareContext } from '@opennextjs/cloudflare';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { SpikeEnv } from '@/spike/types';

// Spike (flwrprd-8ks): one client per request, on the request's own pool (see
// spike/pg.ts). A client shared by the isolate makes requests hang.
const clients = new WeakMap<object, PrismaClient>();

function current(): PrismaClient {
  const req = (getCloudflareContext().env as unknown as SpikeEnv).REQ;
  if (!req) throw new Error('Database used outside a request');
  let client = clients.get(req);
  if (!client) {
    const adapter = new PrismaPg({});
    // Not passed to the constructor: it checks `instanceof Pool`, and the
    // Worker entry and the Next.js bundle each hold their own copy of `pg`.
    (adapter as unknown as { externalPool: unknown }).externalPool = req.pool;
    client = new PrismaClient({ adapter });
    clients.set(req, client);
  }
  return client;
}

export const db = new Proxy({} as PrismaClient, {
  get(_t, prop) {
    const client = current();
    const value = Reflect.get(client, prop);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

// TODO temp
export default db;
