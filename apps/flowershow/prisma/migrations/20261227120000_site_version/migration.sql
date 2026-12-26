-- One random id per site, replaced whenever something the public pages are
-- built from changes. Cache keys include it, so a change shows on the next view.
-- Additive: no existing table, column or row changes. Undo with undo.sql.
-- Why a random id and not a counter: after restoring an older backup a counter
-- would repeat numbers that are already in cache keys.
--
-- Prisma sends this file as one batch, which Postgres runs all-or-nothing. An
-- explicit BEGIN would make Prisma report "transaction aborted" instead of the
-- real error. By hand, use psql --single-transaction.

-- Take every lock now, or give up (3 seconds per table) and change nothing.
SET LOCAL lock_timeout = '3s';
LOCK TABLE "User", "Site", "Blob", "Tag", "Link" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "SiteVersion" (
    "site_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,

    CONSTRAINT "SiteVersion_pkey" PRIMARY KEY ("site_id"),
    CONSTRAINT "SiteVersion_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Reading ids from "Site" skips a site that is being deleted (its files go in
-- the same statement). Every writer locks the site row first, then its version,
-- in id order, so writers wait for each other instead of deadlocking.
-- SECURITY DEFINER: a role that may write files needs no rights on this table.
CREATE FUNCTION renew_site_versions(site_ids TEXT[]) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO "SiteVersion" ("site_id", "version")
  SELECT "id", gen_random_uuid()::text FROM "Site"
  WHERE "id" = ANY (site_ids)
  ORDER BY "id"
  FOR KEY SHARE
  ON CONFLICT ("site_id") DO UPDATE SET "version" = EXCLUDED."version";
$$;

-- For tables with a site_id column.
CREATE FUNCTION site_content_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM renew_site_versions(ARRAY(SELECT DISTINCT "site_id" FROM changed));
  RETURN NULL;
END $$;

CREATE FUNCTION site_settings_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM renew_site_versions(ARRAY(SELECT "id" FROM changed));
  RETURN NULL;
END $$;

-- Site addresses contain the owner's username.
CREATE FUNCTION site_owner_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM renew_site_versions(ARRAY(
    SELECT s."id" FROM changed
    JOIN before ON before."id" = changed."id"
    JOIN "Site" s ON s."user_id" = changed."id"
    WHERE before."username" IS DISTINCT FROM changed."username"
  ));
  RETURN NULL;
END $$;

CREATE TRIGGER blob_insert_site_version AFTER INSERT ON "Blob" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER blob_update_site_version AFTER UPDATE ON "Blob" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER blob_delete_site_version AFTER DELETE ON "Blob" REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();

CREATE TRIGGER tag_insert_site_version AFTER INSERT ON "Tag" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER tag_update_site_version AFTER UPDATE ON "Tag" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER tag_delete_site_version AFTER DELETE ON "Tag" REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();

CREATE TRIGGER link_insert_site_version AFTER INSERT ON "Link" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER link_update_site_version AFTER UPDATE ON "Link" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();
CREATE TRIGGER link_delete_site_version AFTER DELETE ON "Link" REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_content_changed();

CREATE TRIGGER site_insert_site_version AFTER INSERT ON "Site" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_settings_changed();
CREATE TRIGGER site_update_site_version AFTER UPDATE ON "Site" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_settings_changed();

CREATE TRIGGER user_update_site_version AFTER UPDATE ON "User" REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION site_owner_changed();

INSERT INTO "SiteVersion" ("site_id", "version")
SELECT "id", gen_random_uuid()::text FROM "Site";
