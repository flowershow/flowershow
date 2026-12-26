-- Undoes migration.sql. Run by hand (Prisma does not run this file).
-- Loses only the cache ids. Triggers go first (CASCADE), so no write ever meets
-- a trigger whose table is gone. If it stops at the lock timeout, run it again.
-- Prisma still lists the migration as applied afterwards, so bringing this back
-- takes a new migration.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION site_content_changed() CASCADE;
DROP FUNCTION site_settings_changed() CASCADE;
DROP FUNCTION site_owner_changed() CASCADE;
DROP FUNCTION renew_site_versions(TEXT[]);
DROP TABLE "SiteVersion";
COMMIT;
