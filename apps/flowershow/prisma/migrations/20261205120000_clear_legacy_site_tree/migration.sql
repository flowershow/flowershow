-- Site.tree held the full recursive GitHub tree of each GitHub-synced site.
-- It was written on every sync until June 2026 and is no longer read anywhere,
-- but every full-row Site read still shipped it over the wire (flowershow-9pyw:
-- ~6.5 TB/month of Neon egress). Clear it now; dropping the column is a
-- follow-up once no deployed code still selects it, so old instances keep
-- working during rollout.
UPDATE "Site" SET "tree" = NULL WHERE "tree" IS NOT NULL;
