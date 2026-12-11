-- An account plan given by hand (no Stripe subscription), e.g. for the team:
--   UPDATE "User" SET account_plan_grant = 'UNLIMITED' WHERE username = '...';
ALTER TABLE "User" ADD COLUMN "account_plan_grant" "AccountPlan";
