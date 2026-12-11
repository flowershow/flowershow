-- An account plan given by hand (no Stripe subscription), e.g. for the team:
--   UPDATE "User" SET account_plan_grant = 'UNLIMITED' WHERE username = '...';
-- It applies on the user's next dashboard visit. Cancel their per-site Premium
-- subscriptions in Stripe first: a grant does not fold them in, so they would
-- keep billing.
ALTER TABLE "User" ADD COLUMN "account_plan_grant" "AccountPlan";
