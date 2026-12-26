# Prototype: the app on Cloudflare Workers with Postgres

Throwaway, never merged. This branch (`spike/cloudflare-neon`) uses Postgres through Hyperdrive; the SQLite variant is on `spike/cloudflare`.

## Run it locally

From `apps/flowershow`, with a throwaway Postgres on port 55432:

```bash
docker run -d --name cfneon-pg -e POSTGRES_USER=spike -e POSTGRES_PASSWORD=spike -e POSTGRES_DB=spike -p 127.0.0.1:55432:5432 postgres:16-alpine
export SPIKE_TEST_DATABASE_URL=postgres://spike:spike@localhost:55432/spike
bash spike/make-env.sh                       # placeholder settings, once
npx prisma generate
npx opennextjs-cloudflare build -c wrangler.neon.jsonc
node spike/load.mjs localhost:8797 --test-database
npx wrangler dev -c wrangler.neon.jsonc --port 8797
node spike/check.mjs http://localhost:8797
node spike/measure.mjs http://localhost:8797
node spike/session.mjs http://localhost:8797
```

`spike/slow-proxy.mjs` adds a delay to each database trip. Point `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` at it. It overstates the real cost: locally each request pays for the whole Postgres handshake, which Hyperdrive answers near the Worker.

## Run it on Cloudflare (not done yet)

Use an empty database on a Neon branch, and the direct (not pooled) connection string. Load it before creating Hyperdrive or deploying.

```bash
export SPIKE_TEST_DATABASE_URL='postgresql://…?sslmode=require'   # the Neon test database
npx wrangler r2 bucket create flowershow-cf-neon-content
npx wrangler r2 bucket create flowershow-cf-neon-cache
node spike/load.mjs flowershow-cf-neon.<account>.workers.dev --test-database --remote
npx wrangler hyperdrive create flowershow-cf-neon --connection-string="$SPIKE_TEST_DATABASE_URL" --caching-disabled
# put the id it prints in wrangler.neon.jsonc
npx wrangler deploy -c wrangler.neon.jsonc
node spike/measure.mjs https://flowershow-cf-neon.<account>.workers.dev --remote
```

Query caching must stay off: cached rows would hide a publish.

## What protects real data

`load.mjs`, `measure.mjs` and `session.mjs` read only `SPIKE_TEST_DATABASE_URL`. They refuse a database that has tables but no test marker, an empty one without `--test-database`, and any database with accounts besides the made-up one.
