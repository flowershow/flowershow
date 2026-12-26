// Spike (flwrprd-8ks): derive the SQLite (D1 / Durable Object) schema from the
// Postgres one, so the two never drift.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync('prisma/schema.prisma', 'utf8');
const out = src
  .replace(
    /datasource db \{[\s\S]*?\n\}/,
    'datasource db {\n  provider = "sqlite"\n  url      = "file:./dev.db"\n}',
  )
  .replace(
    /generator client \{[\s\S]*?\n\}/,
    'generator client {\n  provider        = "prisma-client-js"\n  engineType      = "client"\n}',
  )
  .replace(/ @db\.JsonB/g, '')
  .replace(/String\[\](\s+@map\("redirect_uris"\))/, 'Json$1');
mkdirSync('prisma/sqlite', { recursive: true });
writeFileSync('prisma/sqlite/schema.prisma', out);
