# Giving a site Premium for free

Two ways, by whether it should end.

| | For a set time | With no end |
|---|---|---|
| How | `scripts/grant-premium.ts`: a free Stripe subscription | A manual grant, by SQL (the statement is in `prisma/schema.prisma`, on `Site.planSource`) |
| Ends | By itself, when Stripe ends the subscription | Never, until someone changes the row |
| Owner sees | "Free, granted by Flowershow" and the end date | "Premium (granted by Flowershow)" |
| Owner can pay to keep it | Yes, from the billing portal | No |

## For a set time

From `apps/flowershow`, with the production database and Stripe key in the environment:

```bash
npx tsx scripts/grant-premium.ts <site id> <label>            # dry run: says what it would do, or why not
npx tsx scripts/grant-premium.ts <site id> <label> --apply
```

The label says why, in lower case with dashes (`why-cancelled`). It is stored on the Stripe subscription as `metadata.grant`.

**What it makes.** A new Stripe customer with the owner's email and no card, and a subscription on the Premium yearly price that is free through a coupon applied once (`flowershow-granted-premium`, made on first use) and set to end at its period end. Nothing can be charged unless the owner adds a card. No email is sent: write to the owner yourself.

**What it needs.**

- `POSTGRES_PRISMA_URL` for production, and the app's other env vars.
- `STRIPE_SECRET_KEY`: a live key that can write customers, subscriptions and coupons.
- For `--apply`: `NEXT_PUBLIC_VERCEL_ENV=production`, `PROJECT_ID_VERCEL` and `AUTH_BEARER_TOKEN`. Bringing the owner's sites in line can take a custom domain off another of their sites, and without these Vercel would keep it.

The first line it prints names the Stripe mode and the database host. Check both before `--apply`.

**What it refuses**, with the reason printed:

- an owner with an account plan (Unlimited or Ultra, paid or granted): the site is Premium already
- a site with a subscription that is not ending: a paying customer
- a site that already has a grant
- an owner with no email, a temporary site, a price that is not a Premium price

**Sites that are Premium already.**

- **A manual grant** is handed over to the subscription, so it ends when the subscription ends. If the site is in a private list for `scripts/end-manual-grants.ts`, mark its line `# ended`.
- **A paid subscription that is cancelled but still running** is taken over at once: the site stays Premium and keeps its custom domain, and the free time starts today, not when the paid time would have run out. The old subscription is left to run out in Stripe. Grant these before the paid time ends; afterwards the site is Free and has lost its custom domain.

**Afterwards.**

- The owner sees "Free, granted by Flowershow" and "Your subscription will end on …" in the site's billing panel. "Manage Subscription" opens the Stripe portal, where they can reactivate the plan and add a card; from then on they are a paying subscriber at the full price.
- At the end Stripe cancels the subscription and the site goes back to whatever its owner pays for. A site that becomes Free loses its custom domain. No email is sent at the end (flowershow-16b7).
- An owner who reactivates without adding a card: the renewal fails, the site stays Premium while Stripe retries, then goes Free.
- An owner who buys Unlimited or Ultra during the grant: the grant is folded into the plan and cancelled.
- To take a grant back early, cancel the subscription in Stripe.

**If it stops halfway.** The subscription id is printed as soon as the subscription exists. Run the same command again within 24 hours and it picks up that subscription. Later than that, cancel the printed subscription in Stripe first, or the site ends up with two.

**Counting subscribers and churn.** These subscriptions are `active` in Stripe and end with the reason `cancellation_requested`, like a customer who cancelled. Leave out any subscription with `metadata.grant`.
