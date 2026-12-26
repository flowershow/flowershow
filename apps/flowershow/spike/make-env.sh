#!/bin/bash
# Writes .env.production for the test Worker: placeholders and random test
# secrets only. No real service is reachable with these values.
set -euo pipefail
cd "$(dirname "$0")/.."
r() { openssl rand -hex 24; }
[ -f .env.production ] && { echo ".env.production exists"; exit 0; }
PW=$(openssl rand -hex 8)
HASH=$(node -e 'const c=require("crypto");const s=c.randomBytes(16);console.log("scrypt:"+s.toString("base64url")+":"+c.scryptSync(process.argv[1],s,64).toString("base64url"))' "$PW")
cat > .env.production <<EOF
NEXT_PUBLIC_VERCEL_ENV=preview
NEXT_PUBLIC_ROOT_DOMAIN=my.flowershow-spike.example
NEXT_PUBLIC_SITE_DOMAIN=sites.flowershow-spike.example
NEXT_PUBLIC_CLOUD_DOMAIN=flowershow-cf-spike-cloud.datopian.workers.dev
NEXT_PUBLIC_HOME_DOMAIN=home.flowershow-spike.example
NEXT_PUBLIC_VERCEL_DEPLOYMENT_SUFFIX=vercel.invalid
NEXT_PUBLIC_DNS_DOMAIN=example.com
NEXT_PUBLIC_S3_BUCKET_DOMAIN=r2.flowershow-spike.example
NEXT_PUBLIC_AUTH_GITHUB_ID=spike
NEXT_PUBLIC_TURNSTILE_SITE_KEY=3x00000000000000000000FF
NEXT_PUBLIC_TYPESENSE_HOST=typesense.invalid
NEXT_PUBLIC_TYPESENSE_PORT=443
NEXT_PUBLIC_TYPESENSE_PROTOCOL=https
NEXT_PUBLIC_POSTHOG_KEY=spike
NEXT_PUBLIC_POSTHOG_HOST=https://posthog.invalid
NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID=spike
NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID=spike
NEXTAUTH_URL=https://flowershow-cf-spike-cloud.datopian.workers.dev
NEXTAUTH_SECRET=$(r)
POSTGRES_PRISMA_URL=postgresql://unused.invalid/db
POSTGRES_URL_NON_POOLING=postgresql://unused.invalid/db
AUTH_GITHUB_SECRET=spike
AUTH_GOOGLE_ID=spike
AUTH_GOOGLE_SECRET=spike
S3_ENDPOINT=https://s3.invalid
S3_ACCESS_KEY_ID=spike
S3_SECRET_ACCESS_KEY=spike
S3_BUCKET_NAME=spike
GITHUB_APP_ID=1
GITHUB_APP_SLUG=spike
GITHUB_APP_CLIENT_ID=spike
GITHUB_APP_CLIENT_SECRET=spike
GITHUB_APP_WEBHOOK_SECRET=$(r)
GITHUB_APP_PRIVATE_KEY=spike
GITHUB_TOKEN_ENCRYPTION_KEY=$(r)
GTM_ID=GTM-SPIKE
BREVO_API_KEY=spike
BREVO_CONTACT_LISTID=1
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
STRIPE_SECRET_KEY=sk_test_spike
STRIPE_WEBHOOK_SECRET=spike
RESEND_API_KEY=re_spike
DISCORD_PREMIUM_INVITE_URL=https://discord.gg/invalid
TYPESENSE_ADMIN_API_KEY=spike
SITE_ACCESS_JWT_SECRET=$(r)
ANONYMOUS_JWT_SECRET=$(r)
CF_WORKER_URL=https://worker.invalid
CF_WORKER_SECRET=$(r)
SOCIAL_CARDS_ENABLED=true
REVIEW_LOGIN_ENABLED=true
REVIEW_LOGIN_EMAIL=demo@example.com
REVIEW_LOGIN_PASSWORD_HASH=$HASH
EOF
echo "$PW" > .env.spike-login-password
[ -f .env.spike-admin ] || r > .env.spike-admin
