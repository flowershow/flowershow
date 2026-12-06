-- Private sites: existing editors become admins. Today's editors have what PR 1 calls admin
-- rights, and current code never reads the role, so nobody's access changes. Runs as its own
-- deploy, gated on Rufus.
UPDATE "SiteMember" SET "role" = 'ADMIN' WHERE "role" = 'EDITOR';
UPDATE "SiteInvite" SET "role" = 'ADMIN' WHERE "role" = 'EDITOR';
