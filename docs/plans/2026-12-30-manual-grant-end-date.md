# Store the end date of a manual Premium grant on the site (flowershow-36xg)

**Problem.** We give a site Premium by hand with `plan = 'PREMIUM', plan_source = 'MANUAL'`. Nothing in the database says when that grant ends. For grants that are meant to end (the 3 months promised to people who cancelled, the free year for telling us why they cancelled) the dates are in private files on one machine, and `scripts/end-manual-grants.ts` reads those files. A lost file means the grants never end, a site in two files ends at the earlier date, and the owner can't see when the grant ends.

**Change.**

- `Site.manual_grant_ends_at`, a nullable timestamp. Null means the grant has no end. It is set in the same statement as the grant:
  `UPDATE "Site" SET plan = 'PREMIUM', plan_source = 'MANUAL', manual_grant_ends_at = '2027-12-30' WHERE id = '…';`
- `scripts/end-manual-grants.ts` takes no file. It lists every site that has an end date (temporary sites excepted: the reconciler never looks at them) and, with `--apply`, ends the ones whose date passed more than 4 days ago (the grace it has today). Ending works as now: the site goes back to whatever its owner pays for, and a site that becomes Free loses its custom domain, in the database and on Vercel. A removal that fails on Vercel is only logged and no later run retries it, as before; the script prints each site's custom domain so it can be checked by eye, and sends its logs before it exits.
- The script also prints how many manual grants have no end date, so a grant that was meant to end but got no date is noticed.
- The script clears the date as its last step. A run that fails halfway leaves the site listed, so the next run finishes its plan; a grant whose date was changed before the script's first write to it is left alone. One failing site is reported and the run goes on to the next.
- The site's billing panel shows "Granted until December 30, 2027" under "Premium (granted by Flowershow)". `stripe.getSiteBillingStatus` returns the date; only the owner gets it, as today.

**Not in this change.**

- Nothing ends a grant by itself. Someone still runs the script. A scheduled job can come with admin grants (flowershow-gyj.21).
- No email before a grant ends (flowershow-16b7).
- The reconciler still never ends a manual grant, dated or not. Ending a grant stays something a person starts and sees the result of.
- A date is cleared only by the script, 4 days or more after it passes. A grant ended by hand before that keeps its date until the next run.
- No changelog entry: only sites we granted Premium to see the new line.
- The owner of a granted site still can't buy per-site Premium before the grant ends (checkout refuses a granted site). An account plan can be bought at any time.

**Moving the existing grants.** After the migration is live, each line of the two private lists becomes one statement, run by hand on production:
`UPDATE "Site" SET manual_grant_ends_at = GREATEST(manual_grant_ends_at, '<date>') WHERE id = '<site id>' AND plan = 'PREMIUM' AND plan_source = 'MANUAL';`
`GREATEST` ignores an empty column and keeps the later date for a site in both lists. Each statement must report `UPDATE 1`; lines already marked `# ended` are skipped. The 10 cancel-bonus sites must be moved before the first ending run on 2027-02-01. Their listed dates can be up to 3 days before the date the customer was emailed, and the billing panel will now show them, so add 3 days when moving them.

**What could go wrong.**

- A grant made with the old statement (no date) on a site that still carries a past date would end at the next run. The app has no write that takes a site off a manual grant, so only a grant ended by hand can leave a date behind. The grant statement documented in the schema therefore always sets the column, to a date or to `NULL`, and the script prints every site it would end before anything is written (dry run is the default).
- "Granted until" is the day the grant ends, not always the day Premium ends: a site with a subscription or an account plan stays Premium, and the script ends a grant at least 4 days after its date.
- The migration takes a brief exclusive lock on `Site`. It gives up after 3 seconds instead of queueing every read behind it. If that happens the deploy fails: mark the migration rolled back (`prisma migrate resolve --rolled-back 20261230120000_manual_grant_ends_at`) and deploy again.
- The date shown is the UTC calendar day of the stored timestamp, so it matches what was typed in the statement.
