# Giving a site Premium for free

Two ways, by whether it should end.

| | For a year | With no end |
|---|---|---|
| How | `scripts/grant-premium.ts`: a free Stripe subscription | A manual grant, by SQL (the statement is in `prisma/schema.prisma`, on `Site.planSource`) |
| Ends | By itself, when Stripe ends the subscription | Never, until someone changes the row |
| Owner sees | "Free, granted by Flowershow" and the end date | "Premium (granted by Flowershow)" |
| Owner can pay to keep it | Yes, from the billing portal | No |

## For a year

From `apps/flowershow`, with the production database and Stripe key in the environment:

```bash
npx tsx scripts/grant-premium.ts <site id> <label>            # dry run: says what it would do, or why not
npx tsx scripts/grant-premium.ts <site id> <label> --apply
```

The label says why, in lower case with dashes (`why-cancelled`). It is stored on the Stripe subscription as `metadata.grant`.

**What it makes.** A new Stripe customer with the owner's email and no card, and a subscription on the Premium yearly price that is free through a coupon applied once (`flowershow-granted-premium`, made on first use) and set to end at its period end. Nothing can be charged unless the owner adds a card. No email is sent: write to the owner yourself.

**What it needs.**

- `POSTGRES_PRISMA_URL` for production, and the app's other env vars.
- `STRIPE_SECRET_KEY`: the live key. A restricted key must be able to write customers, subscriptions, coupons and checkout sessions, and read invoices.
- For `--apply`: `NEXT_PUBLIC_VERCEL_ENV=production`, `PROJECT_ID_VERCEL` and `AUTH_BEARER_TOKEN`. Bringing the owner's sites in line can take a custom domain off another of their sites, and without these Vercel would keep it.

`--apply` refuses a test key on any database that is not local: the production webhook would never hear that a test subscription ended, and the site would stay Premium. On a local database it is the other way round: it refuses the live key, which would make real subscriptions and cancel real ones, and a production env, which on a local host means production through a tunnel. It cannot tell a tunnel from a local database when the env is not production: do not point a dev env at the production database. The first line printed names the Stripe mode and the database host, and a dry run says if `--apply` would be refused here.

The dry run does not check that you have the right site: read the project name and the owner's email it prints before you add `--apply`.

**Before the first grant, check two settings in live Stripe** (not readable with our keys, and not the same as in a sandbox):

- Billing → Revenue recovery: when all retries of a failed payment are used up, the subscription is **cancelled**. With "mark as unpaid" or "leave past due", an owner who reactivates without a card keeps Premium.
- Billing → Customer portal: customers cannot switch plans, or switching does not prorate. Otherwise a switch could turn the unpaid year into credit.

**What it refuses**, with the reason printed:

- an owner with an account plan (Unlimited or Ultra, paid or granted): the site is Premium already
- a site with a subscription that is not ending: a paying customer
- a site with a paid subscription that is cancelled but has more than 31 days left (see below)
- a site that already has a grant. A second year cannot be given until the first has ended, and by then the site has been Free and has lost its custom domain
- a site with a checkout link made in the last hour that was paid and that the webhook has not recorded yet: look again in a few minutes. A payment through an older link that was never recorded is not seen (flowershow-gyjd): if the webhook has been failing, look in Stripe for a subscription of this site first
- an owner with no email, a temporary site

With `--apply` it first closes the site's open checkout links. The owner can still open a new one until the grant is recorded, so it looks again at the end and fails loudly if one was paid.

**Sites that are Premium already.**

- **A manual grant** is handed over to the subscription, so it ends when the subscription ends. If the site is in a private list for `scripts/end-manual-grants.ts`, mark its line `# ended`.
- **A paid subscription that is cancelled but still running** is taken over in its last 31 days. The site stays Premium and keeps its custom domain. The free year starts today, the paid days left are dropped, and the paid subscription is cancelled in Stripe. Earlier than 31 days before the end the script refuses and says the date. Do not wait past the end: then the site is Free and has lost its custom domain.

**Afterwards.**

- The owner sees "Free, granted by Flowershow" and "Your subscription will end on …" in the site's billing panel. "Manage Subscription" opens the Stripe portal, where they can reactivate the plan and add a card. From the first renewal on they are a paying subscriber at the full price.
- At the end Stripe cancels the subscription and the site goes back to whatever its owner pays for. A site that becomes Free loses its custom domain. No email is sent before or at the end (flowershow-16b7).
- An owner who reactivates without adding a card: the renewal fails, the site stays Premium while the subscription is past due, then goes Free when Stripe cancels it. Tried in a sandbox on a test clock: past due at the renewal, cancelled after the sandbox's retries. Whether live Stripe cancels is the setting above. While it is past due the panel does not offer the portal (flowershow-5rk1).
- An owner who buys Unlimited or Ultra during the grant: the grant is folded into the plan and cancelled, with no credit.
- To take a grant back early, cancel the subscription in Stripe **immediately** (it is set to end at its period end already). The site goes Free at once.
- Bringing the owner's sites in line can change another of their sites. Each change is printed as "Site … set to …".

**If it stops halfway.** The subscription id is printed as soon as the subscription exists. Run the same command again with `--apply`:

- before the row was written, and within 24 hours: it picks up the same subscription and finishes. If Stripe rejects the repeated call (the owner's email or name, the project name, or the site's paid subscription changed in between), cancel the printed subscription in Stripe and use another label
- after the row was written: it says "already granted" and exits 1, having finished what was left: the site's plan, the paid subscription it took over ("Cancelled the paid subscription …") and open checkout links
- after the row was written, if the owner got an account plan in between: it refuses with "has an account plan" and finishes nothing. If the stopped run said "Takes over from a paid subscription …", cancel that subscription in Stripe by hand
- later than 24 hours with no row written: cancel the printed subscription in Stripe first, or Stripe ends up with two
- "cancelled since: use another label" means Stripe handed back a subscription of an earlier run that was cancelled

**Errors that need a person.**

- "Could not record …: cancelled it in Stripe, site not changed": the database refused the row, most likely because the site's subscription changed during the run (a checkout was recorded). The new subscription is cancelled and the customer made for it stays in Stripe with no card. Look at the site again.
- "Could not record …, nor see whether it is recorded: nothing cancelled": the database could not be reached. Run the same command again.
- "Could not record … and could not cancel it": cancel the named subscription in Stripe.
- "A checkout for this site was paid during the run: … was charged and is not recorded": the grant is in place and the owner also paid. Cancel and refund that subscription in Stripe.
- "the site is …, not PREMIUM/SITE": run again; if it says the same, someone changed the site's plan during the run and it has to be set by hand.

**Counting subscribers and churn.** A grant is `active` in Stripe and ends with the reason `cancellation_requested`, like a customer who cancelled. Leave out a subscription that has `metadata.grant` and is still in its first period (`start_date` equals `current_period_start`). After its first renewal its owner is a paying customer.
