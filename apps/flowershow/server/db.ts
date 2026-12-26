import { getCloudflareContext } from '@opennextjs/cloudflare';
import { PrismaD1 } from '@prisma/adapter-d1';
import { PrismaClient } from '@prisma/client';
import { d1 } from '@/spike/db-client';
import type { SpikeEnv } from '@/spike/types';

// Spike (flwrprd-8ks): one client per request. A client shared by the isolate
// makes requests hang: its first connect is a promise, and Workers never settle
// a promise in a request other than the one that created it.
const clients = new WeakMap<object, PrismaClient>();
let outside: PrismaClient | undefined;

function current(): PrismaClient {
  const env = getCloudflareContext().env as unknown as SpikeEnv;
  const make = () => new PrismaClient({ adapter: new PrismaD1(d1(() => env)) });
  if (!env.REQ) return (outside ??= make());
  let client = clients.get(env.REQ);
  if (!client) clients.set(env.REQ, (client = make()));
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
