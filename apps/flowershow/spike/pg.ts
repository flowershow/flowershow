// Spike (flwrprd-8ks): Postgres through Hyperdrive.
//
// One pool per request, shared by worker.ts and Prisma: Workers do not let one
// request use a socket another request opened. Opening one is cheap because
// Hyperdrive keeps the real database connections.
import { Pool, type PoolClient } from 'pg';
import type { RequestState, SpikeEnv } from './types';

export function openPool(env: SpikeEnv, req: RequestState): Pool {
  // A Worker may have six connections waiting at once; R2 needs one too.
  const pool = new Pool({
    connectionString: env.HYPERDRIVE.connectionString,
    max: 5,
  });
  pool.on('error', (e) => {
    // Closing a socket on Workers also raises an error on it: expected at the end.
    if (!pool.ending) console.error('idle connection failed', e.message);
  });
  pool.on('connect', (client: PoolClient) => {
    req.connections++;
    const query = client.query.bind(client) as (...a: unknown[]) => unknown;
    const count = (r: { rowCount?: number | null } | undefined) => {
      req.rows += r?.rowCount ?? 0;
    };
    // Counts every statement, BEGIN and COMMIT included.
    client.query = ((...args: unknown[]) => {
      req.queries++;
      const cb = args.at(-1);
      if (typeof cb === 'function') {
        args[args.length - 1] = (err: unknown, r: never) => {
          count(r);
          cb(err, r);
        };
        return query(...args);
      }
      return (query(...args) as Promise<never>).then((r) => {
        count(r);
        return r;
      });
    }) as never;
  });
  return pool;
}
