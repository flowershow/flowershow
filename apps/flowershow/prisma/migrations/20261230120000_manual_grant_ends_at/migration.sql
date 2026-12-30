-- When a Premium grant made by hand ends. NULL: it has no end.
--   UPDATE "Site" SET plan = 'PREMIUM', plan_source = 'MANUAL',
--     manual_grant_ends_at = '2027-12-30' WHERE id = '...';
-- Nothing ends a grant by itself: scripts/end-manual-grants.ts does, when run.
-- Additive: one nullable column, no rows rewritten.
SET LOCAL lock_timeout = '3s';

ALTER TABLE "Site" ADD COLUMN "manual_grant_ends_at" TIMESTAMP(3);
