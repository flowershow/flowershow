-- Undoes migration.sql: the function goes back to its first version, and with it
-- the deadlock between publishing and deleting a site. Nothing is lost.
-- Run by hand (Prisma does not run this file). Prisma still lists the migration
-- as applied afterwards, so bringing this back takes a new migration.
-- To remove site versions altogether, run this first and then the undo.sql of
-- 20261227120000_site_version.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER site_delete_site_version ON "Site";
DROP FUNCTION site_deletion_started();
CREATE OR REPLACE FUNCTION renew_site_versions(site_ids TEXT[]) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO "SiteVersion" ("site_id", "version")
  SELECT "id", gen_random_uuid()::text FROM "Site"
  WHERE "id" = ANY (site_ids)
  ORDER BY "id"
  FOR KEY SHARE
  ON CONFLICT ("site_id") DO UPDATE SET "version" = EXCLUDED."version";
$$;
DROP FUNCTION site_version_lock_key(TEXT);
COMMIT;
