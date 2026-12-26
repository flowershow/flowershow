-- Deleting a site while it is being published could deadlock: a publish held a
-- file's row and waited for the site's row, while the delete held the site's row
-- and waited for the file's. Now a publish never waits for a site that is being
-- deleted.
-- Additive: one new trigger with its function, and renew_site_versions replaced.
-- No table, column or row changes. Undo with undo.sql.
SET LOCAL lock_timeout = '3s';

-- A delete says so with an advisory lock, before it touches the site's files.
CREATE FUNCTION site_version_lock_key(site_id TEXT) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT hashtextextended('site_version:' || site_id, 0);
$$;

CREATE FUNCTION site_deletion_started() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(site_version_lock_key(OLD."id"));
  RETURN OLD;
END $$;

CREATE TRIGGER site_delete_site_version BEFORE DELETE ON "Site" FOR EACH ROW EXECUTE FUNCTION site_deletion_started();

CREATE OR REPLACE FUNCTION renew_site_versions(site_ids TEXT[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  ready TEXT[];
  busy TEXT[];
BEGIN
  -- The usual case: hold the site row, which keeps a delete or a change of
  -- address out until this transaction ends.
  ready := ARRAY(
    SELECT "id" FROM "Site" WHERE "id" = ANY (site_ids)
    ORDER BY "id"
    FOR KEY SHARE SKIP LOCKED
  );

  -- The others are being deleted or are changing address. Only a delete holds
  -- the advisory lock; its version row goes too, so leave it. For the rest,
  -- holding the lock keeps a delete out, so waiting below is safe. A site that
  -- this transaction has deleted is not visible here.
  IF cardinality(ready) < cardinality(site_ids) THEN
    busy := ARRAY(
      SELECT "id" FROM "Site"
      WHERE "id" = ANY (site_ids) AND "id" <> ALL (ready)
      ORDER BY "id"
    );
    ready := ready || ARRAY(
      SELECT id FROM unnest(busy) id
      WHERE pg_try_advisory_xact_lock_shared(site_version_lock_key(id))
    );
  END IF;

  -- In id order, so writers wait for each other instead of deadlocking.
  INSERT INTO "SiteVersion" ("site_id", "version")
  SELECT id, gen_random_uuid()::text FROM unnest(ready) id
  ORDER BY id
  ON CONFLICT ("site_id") DO UPDATE SET "version" = EXCLUDED."version";
END $$;
