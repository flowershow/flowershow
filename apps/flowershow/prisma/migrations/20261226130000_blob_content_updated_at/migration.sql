-- When a published file's content last changed (the "Updated" date in page
-- headers). Null until a change is seen: a first publish is not an update, and
-- past dates are unknown.
ALTER TABLE "Blob" ADD COLUMN "content_updated_at" TIMESTAMP(3);

-- A trigger, so every writer (worker queue, GitHub sync, converters) is covered.
CREATE FUNCTION "blob_set_content_updated_at"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."content_updated_at" := timezone('utc', now());
  RETURN NEW;
END;
$$;

-- `sha` is the git blob hash of the content: republishing or resyncing the same
-- file leaves it, and so the date, alone.
CREATE TRIGGER "blob_content_updated_at"
BEFORE UPDATE ON "Blob"
FOR EACH ROW
WHEN (OLD."sha" IS DISTINCT FROM NEW."sha")
EXECUTE FUNCTION "blob_set_content_updated_at"();
