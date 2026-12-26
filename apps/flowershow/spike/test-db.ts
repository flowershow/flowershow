// Spike (flwrprd-8ks): the test database. SQLite inside a Durable Object, the
// engine D1 is built on, behind the part of the D1 API that Prisma's adapter
// uses. Swapping in a real D1 binding means deleting this file.
import { DurableObject } from 'cloudflare:workers';
import type { Result } from './db-client';

export class TestDb extends DurableObject {
  query(sql: string, params: SqlStorageValue[]): Result {
    const cur = this.ctx.storage.sql.exec(sql, ...params);
    const rows = [...cur.raw()] as SqlStorageValue[][];
    return {
      columns: cur.columnNames,
      rows,
      changes: cur.rowsWritten,
      rowsRead: cur.rowsRead,
    };
  }

  script(sql: string) {
    this.ctx.storage.sql.exec(sql);
  }
}

