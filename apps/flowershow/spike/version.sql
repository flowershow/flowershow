-- The version column and triggers the prototype's cache needs. Not a migration:
-- spike/load.mjs runs it on the test database after the real migrations.
-- Any change to a site's files, tags, links or settings moves its version on, in
-- the same transaction, so cache entries made from the old state are never read.
ALTER TABLE "Site" ADD COLUMN content_version integer NOT NULL DEFAULT 0;

-- Every update of a site row moves it on, whether or not the caller did.
CREATE FUNCTION site_version_next() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.content_version = OLD.content_version THEN
    NEW.content_version := OLD.content_version + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_version BEFORE UPDATE ON "Site"
  FOR EACH ROW EXECUTE FUNCTION site_version_next();

-- Once per statement, not per row: a bulk change costs one bump per site.
CREATE FUNCTION bump_changed_sites() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Site" SET content_version = content_version + 1
    WHERE id IN (SELECT DISTINCT site_id FROM changed);
  RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Blob', 'Tag', 'Link', 'Publish'] LOOP
    EXECUTE format('CREATE TRIGGER version_insert AFTER INSERT ON %I REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION bump_changed_sites()', t);
    EXECUTE format('CREATE TRIGGER version_update AFTER UPDATE ON %I REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION bump_changed_sites()', t);
    EXECUTE format('CREATE TRIGGER version_delete AFTER DELETE ON %I REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION bump_changed_sites()', t);
  END LOOP;
END $$;

CREATE FUNCTION bump_user_sites() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE user_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER user_version AFTER UPDATE OF username, image, name ON "User"
  FOR EACH ROW EXECUTE FUNCTION bump_user_sites();
