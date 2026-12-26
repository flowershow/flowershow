-- What production Postgres would get: one narrow row per site, bumped once per
-- statement (not per row), in the same transaction as the change itself.
CREATE TABLE "SiteVersion" (
  site_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
  version bigint NOT NULL DEFAULT 1
);
CREATE FUNCTION bump_site_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SiteVersion" (site_id)
    -- The join skips a site being deleted: its files go by cascade.
    SELECT DISTINCT s.id FROM changed c JOIN "Site" s ON s.id = c.site_id ORDER BY s.id
  ON CONFLICT (site_id) DO UPDATE SET version = "SiteVersion".version + 1;
  RETURN NULL;
END $$;
