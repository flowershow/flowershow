# Local test environment

A local copy of Flowershow with its own database, seeded with one user per plan, that a person or an agent can sign in to and drive in a real browser. Use it to check a change in the real app before merging, not only against mocks.

## Start

From `apps/flowershow`:

```bash
bash scripts/test-env/up.sh   # Docker (Colima), Postgres, S3 mock, .env, migrations, seed
pnpm dev                      # the app on :3000
```

`seed.ts` and `login.ts` refuse any database that is not on localhost, so they can never touch the shared preview or production database.

## Seeded users

| Username | Plan | Sites |
| --- | --- | --- |
| `te-free` | Free | 2 Free |
| `te-premium` | Premium per site | 1 Premium with a custom domain, 1 Free |
| `te-unlimited` | Unlimited | 3 on the plan |
| `te-ultra` | Ultra | 7 on the plan (one with a custom domain), 1 on its own subscription, 1 granted |
| `te-buyer` | none | 2 Free; buy a plan as this user to test real Stripe checkout |

Stripe ids on the seeded subscriptions are fake (`testenv_*`), so anything that calls Stripe for those users fails. Re-running `seed.ts` resets these users.

## Sign in and look

```bash
npx tsx --env-file=.env scripts/test-env/login.ts te-ultra            # mints a session, no OAuth
npx tsx scripts/test-env/browse.ts te-ultra /settings/billing         # screenshot + page text
```

Output goes to `test-results/test-env/` (gitignored), including the login file. `browse.ts` maps `*.flowershow.local` to 127.0.0.1 inside Chromium, so no `/etc/hosts` changes are needed. To use your own browser instead, add `127.0.0.1 cloud.flowershow.local my.flowershow.local` to `/etc/hosts`.

Account plans are on under `next dev` only (`ACCOUNT_PLANS_LIVE` in `lib/account-plans.ts`); every deployed build keeps them off until launch.

## Checks

- `checkout.ts`: buys Unlimited or Ultra as `te-buyer` through real Stripe Checkout (test mode); see below.

## Stripe test mode

Flowershow's Stripe account is Datopian (Viderum Inc), `acct_1GV04eCymwsModW3`; use its **Test mode**, not the Flowershow DEV or STAGING sandboxes, which lack the account-plan products. Its test key is `STRIPE_DATOPIAN_TEST_API_KEY` in Rufus's secrets store. Under local `next dev` all plan prices, per-site Premium included, come from the code ids for that test mode, so a `STRIPE_SECRET_KEY` for another sandbox gets "No such price" at checkout. Run the app on it with webhooks forwarded:

```bash
WH=$(stripe listen --api-key "$STRIPE_DATOPIAN_TEST_API_KEY" --print-secret)
stripe listen --api-key "$STRIPE_DATOPIAN_TEST_API_KEY" \
  --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.upcoming \
  --forward-to localhost:3000/api/stripe/webhook &
STRIPE_SECRET_KEY="$STRIPE_DATOPIAN_TEST_API_KEY" STRIPE_WEBHOOK_SECRET="$WH" pnpm dev
```

Then buy a plan through real Stripe Checkout with card 4242:

```bash
npx tsx --env-file=.env scripts/test-env/login.ts te-buyer
npx tsx scripts/test-env/checkout.ts te-buyer Ultra    # or Unlimited
```

It fills the card form, pays, and waits for the billing page to show the plan; screenshots go to `test-results/test-env/checkout-*.png`. Re-run `seed.ts` to reset `te-buyer`. The Premium and account-plan products and prices come from `scripts/stripe-account-plans-setup.mjs` in the private product repo. Never pass `--live` to the Stripe CLI here.

## Stop

```bash
docker compose -p fs-testenv down     # keep data
docker rm -f fs-testenv-s3
colima stop
```
