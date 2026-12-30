import { S3Client } from '@aws-sdk/client-s3';
import postgres from 'postgres';

const REQUIRED_ENV_VARS = [
  'DATABASE_URL',
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'SYNC_TRIGGER_SECRET',
];

export function validateEnv(env) {
  for (const v of REQUIRED_ENV_VARS) {
    if (!env[v]) throw new Error(`Missing required env var: ${v}`);
  }
}

export function getStorageClient(env) {
  if (env.ENVIRONMENT === 'dev') {
    const s3Client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      region: env.S3_REGION,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
    return { type: 's3', client: s3Client, bucket: env.S3_BUCKET };
  }
  return { type: 'r2', client: env.BUCKET, bucket: null };
}

export function getPostgresClient(env) {
  return postgres(env.DATABASE_URL, {
    max: 1, // Minimize connections since we can't reuse them
    idle_timeout: 2, // Reduce idle timeout since we'll create new connections
    fetch_types: false,
  });
}

// One entry per try.
const TYPESENSE_TIMEOUTS_MS = [5000, 10_000];

/**
 * Typesense client built on the runtime's `fetch`, not the `typesense` SDK: the
 * SDK sends requests through axios, whose fetch adapter (>= 1.20) always sets
 * `cache: 'default'`, which workerd rejects, so every call failed.
 * Non-2xx responses throw an Error carrying `httpStatus` and `reason` (the
 * `message` from Typesense's JSON error body, e.g. "Field `authors` must be an
 * array.").
 *
 * A request that times out, loses its connection or gets a 429 or 5xx is tried
 * once more, because a page whose request fails is left out of search. The
 * timeouts are long because a queue batch sends more requests at once than the
 * six connections a Worker may have waiting for headers, and a request's
 * timeout also runs while it waits for its turn.
 */
export function getTypesenseClient(env) {
  if (!env.TYPESENSE_API_KEY || !env.TYPESENSE_HOST) return null;
  const baseUrl = `${env.TYPESENSE_PROTOCOL}://${env.TYPESENSE_HOST}:${env.TYPESENSE_PORT}`;

  async function send(method, path, body, timeoutMs) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'X-TYPESENSE-API-KEY': env.TYPESENSE_API_KEY,
        'Content-Type': 'application/json',
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text();
      let reason = text;
      try {
        reason = JSON.parse(text).message ?? text;
      } catch {
        // not JSON: keep the raw body
      }
      const error = new Error(
        `Typesense ${method} ${path}: ${res.status} ${reason}`,
      );
      error.httpStatus = res.status;
      error.reason = reason;
      throw error;
    }
    // The timeout can also fire while the body is read
    return await res.json();
  }

  async function request(method, path, document) {
    const body = document === undefined ? undefined : JSON.stringify(document);
    const [firstTimeout, secondTimeout] = TYPESENSE_TIMEOUTS_MS;
    try {
      return await send(method, path, body, firstTimeout);
    } catch (error) {
      // No status: a timeout or a network failure. workerd throws a plain
      // Error for the latter, so the error's class says nothing.
      const status = error.httpStatus;
      if (status && status !== 429 && status < 500) throw error;
    }
    // Random, so that a batch's failed requests don't all come back at once
    await new Promise((resolve) =>
      setTimeout(resolve, 250 + Math.random() * 500),
    );
    return send(method, path, body, secondTimeout);
  }

  const collection = (name) => `/collections/${encodeURIComponent(name)}`;
  return {
    upsertDocument: (name, document) =>
      request('POST', `${collection(name)}/documents?action=upsert`, document),
    deleteDocument: (name, id) =>
      request(
        'DELETE',
        `${collection(name)}/documents/${encodeURIComponent(id)}`,
      ),
    deleteCollection: (name) => request('DELETE', collection(name)),
  };
}
