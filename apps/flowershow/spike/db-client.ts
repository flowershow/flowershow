// Client side of the test database (see test-db.ts).
import type { RequestState, SpikeEnv } from './types';

export type Result = {
  columns: string[];
  rows: (string | number | null | ArrayBuffer)[][];
  changes: number;
  rowsRead: number;
};

export const stub = (env: SpikeEnv) =>
  env.DB_DO.get(env.DB_DO.idFromName('test-db')) as unknown as {
    query(sql: string, params: unknown[]): Promise<Result>;
    script(sql: string): Promise<void>;
  };

export async function dbQuery(
  env: SpikeEnv,
  sql: string,
  params: unknown[] = [],
): Promise<Result> {
  const res = await stub(env).query(sql, params);
  const req: RequestState | undefined = env.REQ;
  if (req) {
    req.queries++;
    req.rowsRead += res.rowsRead;
    req.dbBytes += JSON.stringify(res.rows).length;
  }
  return res;
}

/** D1Database look-alike. `getEnv` runs per query: nothing is kept across requests. */
export function d1(getEnv: () => SpikeEnv): D1Database {
  const statement = (sql: string, params: unknown[]) => ({
    bind: (...args: unknown[]) => statement(sql, args),
    async raw({ columnNames }: { columnNames?: boolean } = {}) {
      const r = await dbQuery(getEnv(), sql, params);
      return columnNames ? [r.columns, ...r.rows] : r.rows;
    },
    async run() {
      const r = await dbQuery(getEnv(), sql, params);
      return {
        success: true,
        results: r.rows.map((row) =>
          Object.fromEntries(r.columns.map((c, i) => [c, row[i]])),
        ),
        meta: { changes: r.changes, last_row_id: 0 },
      };
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    exec: (sql: string) => stub(getEnv()).script(sql),
  } as unknown as D1Database;
}
