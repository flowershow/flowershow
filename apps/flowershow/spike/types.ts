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
  queries: number;
  rowsRead: number;
  dbBytes: number;
  memHits: number;
  r2Hits: number;
  misses: number;
};

export type SpikeEnv = {
  DB_DO: DurableObjectNamespace;
  BUCKET: R2Bucket;
  CACHE_BUCKET: R2Bucket;
  ASSETS: Fetcher;
  CF_VERSION_METADATA: { id: string };
  SPIKE_ADMIN_SECRET: string;
  REQ?: RequestState;
};
