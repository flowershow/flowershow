# Give Premium for a set time through a Stripe subscription (flowershow-nc5b)

**Problem.** We sometimes give a site Premium for free for a set time (a free year for telling us why you cancelled). Today that is a manual grant in the database. Nothing ends it by itself, and the owner cannot keep Premium by paying before it ends (flowershow-0m6i). PR #1697 (flowershow-36xg) adds an end date column and keeps the rest.

Stripe can hold the end date instead. Checked in a Stripe sandbox: a subscription on the Premium yearly price with a 100%-off coupon that applies once, set to end at its period end, on a customer with no card, is `active` with a paid $0 invoice. At the period end Stripe ends it and sends `customer.subscription.deleted`, which the webhook already handles.

What is missing: a per-site subscription only counts once it has a `Subscription` row, and that row is written only on `checkout.session.completed`. A subscription made without our checkout gives the site nothing (checked: the `created` event is answered 200 and the site stays Free).

## Approaches

1. **End date column on the site (PR #1697).** Built, reviewed and green. Someone runs a script to end grants, and the owner cannot pay to keep Premium before the grant ends.
2. **The webhook sets up a subscription made by hand in the Stripe dashboard.** First choice, dropped after the plan review. The person granting has six things to get right by hand (customer, price, coupon, three metadata keys, the end). The webhook needs a guard for each, cannot stop a charge that a missing coupon causes, and refuses silently. It also changes the money path.
3. **A script makes the subscription and writes the row (this plan).** One command. Price, coupon, end and metadata are always the same; the owner's email comes from the database; a refusal is printed to the person running it. Nothing in the running app's money path changes: once the row exists, every later event goes through the code that handles any subscription. It needs production database access and a live Stripe key, as `scripts/end-manual-grants.ts` needs the database.
4. **A free trial instead of a coupon.** Rejected: the billing panel and other code treat only `active` as Premium, so a `trialing` site would show "Free" and an upgrade button.
5. **A code the customer redeems in our checkout.** Rejected: the customer has to act.
6. **An account plan (Unlimited) made by hand.** The webhook already sets these up. Rejected: it gives more than was promised.

Ola picked the Stripe route, to be proven in a sandbox before #1697 is closed or merged. 3 over 2 is the builder's call.

## Change

**`scripts/grant-premium.ts <site id> <label> [--apply]`.** Dry run by default. The label (`why-cancelled`) goes in `metadata.grant`, so a later churn count can leave these out and the billing panel can tell a gift from a purchase. It is always a year: a year from today outlasts any paid subscription it takes over.

It refuses, with the reason printed, when:

- the site does not exist or is temporary, or its owner has no email
- the owner has an account plan, paid or granted (the site is Premium already, and a per-site subscription would be folded into the plan)
- the site has a live subscription that is not set to end (a paying customer), going by Stripe, not by the row
- the site has a paid subscription set to end with more than 31 days left (those days were paid for)
- the site already has a grant in its free period (with `--apply` the owner's sites are reconciled first, which repairs a run that stopped after writing the row)

Otherwise, with `--apply`:

0. Refuse if a checkout link for the site made in the last hour was paid and is not recorded yet, then close the site's open checkout links (added after the pre-merge review: a payment the webhook records after the grant's row would be charged and lost).
1. Make sure the coupon exists (100% off, once).
2. Create a new Stripe customer with the owner's email and no card, so nothing can be charged unless the owner adds one. Create the subscription: the Premium yearly price, the coupon, `cancel_at_period_end`, metadata `platform`, `siteId`, `userId`, `grant`. Both calls carry an idempotency key, so a rerun within a day after a crash picks up the same subscription.
3. Read the subscription back and stop unless it is `active`, set to end, and its first invoice is $0.
4. In one transaction, replace the site's `Subscription` row (only the row that was read, so a checkout recorded in between makes the write fail; the new subscription is then cancelled). A manual grant is handed over (`planSource` MANUAL → SITE): the reconciler never ends a manual grant, so without this the site would stay Premium after the subscription ends.
5. `reconcileUserSitePlans`.
6. Cancel the paid subscription it took over, if any (its id is kept on the grant as `metadata.replaces`, so a rerun can finish this), and expire open checkout links for the site. Fail if a checkout was paid meanwhile, or unless the site is PREMIUM/SITE.

A site whose paid subscription is still running but set to end is taken over in its last 31 days: the new row replaces the old one, the site stays Premium and keeps its custom domain. The old Stripe subscription is cancelled once its row is gone, so its event finds no row and is ignored, and it cannot be reactivated and charge a card with nothing to record it. A run that stops between the row and the cancellation leaves it running: the same command with `--apply` finishes it.

`--apply` on a database that is not local needs the live Stripe key and Vercel access. A test subscription recorded in production would never end.

**Billing panel.** A granted subscription shows "Free, granted by Flowershow" in place of the price while it is set to end, and never the sentence about unused Premium time being credited. `stripe.getSiteSubscription` already reads the Stripe subscription for the discount; it also returns `granted`: `metadata.grant` is set and the subscription is still in its first period. From the first renewal on it is an ordinary subscription everywhere.

**Steps for the person granting:** `docs/agents/free-premium.md`, linked from `AGENTS.md`.

## Not in this change

- No change to the webhook, the checkout or manual grants. Grants with no end stay manual grants.
- No email before or when the grant ends (flowershow-16b7 stays open). The existing emails do not fire: the row is born set to end, and the end is not a failed payment.
- No changelog entry: only granted sites see the new line.

## Proof

- Unit tests: each refusal, the dry run, the Stripe calls, the row and its transaction, the handover of a manual grant, the takeover of an ending subscription, a first invoice that is not $0, the arguments, the `--apply` guard, the router field.
- End to end in the "Flowershow DEV" Stripe sandbox (isolated; it lacks the account-plan products, so checkout and account plans are not covered there), with the app run locally on a scratch database and `stripe listen` forwarding events to the unchanged webhook:
  - the script on a Free site, on a manual grant, and on a site with an old cancelled row
  - a grant-shaped subscription on a test clock moved one year: Stripe ends it and the site goes Free
  - the same un-cancelled with no card and moved past the renewal
- The panel line, seen in a browser.

## What could go wrong

- **A crash between Stripe and the row.** A rerun within 24 hours gets the same subscription back. Later than that it makes a second one; the script prints the subscription id as soon as it exists, so the first can be cancelled by hand.
- **The owner reactivates in the billing portal without adding a card.** The renewal fails and the subscription goes `past_due`. The site stays Premium until Stripe gives up, as for any customer whose card fails. That it then cancels is a live Stripe setting, to be confirmed before the first grant.
- **Plan switching in the billing portal.** If the live portal lets customers switch plans with proration, the unpaid year could become credit. Also to be confirmed.
- **Stripe numbers.** These count as subscribers, and as cancellations when they end. Leave out subscriptions with `metadata.grant` that are still in their first period.
- **The owner buys an account plan during the grant.** The grant is folded into it and cancelled, with $0 credit.
