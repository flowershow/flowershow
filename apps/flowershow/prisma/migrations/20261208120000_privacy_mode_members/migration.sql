-- Private sites PR 2: the third read mode, and the least role as the default.
ALTER TYPE "PrivacyMode" ADD VALUE 'MEMBERS';
ALTER TABLE "SiteMember" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
ALTER TABLE "SiteInvite" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
