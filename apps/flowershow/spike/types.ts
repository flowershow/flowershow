import type { Pool } from 'pg';

export type SiteHead = {
  id: string;
  version: number;
  subdomain: string;
  customDomain: string | null;
  projectName: string;
  privacyMode: string;
  tokenVersion: number;
  username: string;
  anonymous: boolean;
};

/** Per-request state, passed to the app on `env`. */
export type RequestState = {
  head: SiteHead | null;
  versions: Map<string, number>;
  pool: Pool;
  connections: number;
  queries: number;
  rows: number;
  memHits: number;
  r2Hits: number;
  misses: number;
};

export type SpikeEnv = {
  HYPERDRIVE: Hyperdrive;
  BUCKET: R2Bucket;
  CACHE_BUCKET: R2Bucket;
  ASSETS: Fetcher;
  CF_VERSION_METADATA: { id: string };
  REQ?: RequestState;
};
