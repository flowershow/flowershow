-- Any change to a site's files, tags or settings moves its version on, so
-- cache entries made from the old state are never read again.
CREATE TRIGGER blob_insert_version AFTER INSERT ON "Blob" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER blob_update_version AFTER UPDATE ON "Blob" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER blob_delete_version AFTER DELETE ON "Blob" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = OLD.site_id;
END;
CREATE TRIGGER tag_insert_version AFTER INSERT ON "Tag" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER tag_update_version AFTER UPDATE ON "Tag" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER tag_delete_version AFTER DELETE ON "Tag" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = OLD.site_id;
END;
CREATE TRIGGER link_insert_version AFTER INSERT ON "Link" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER link_update_version AFTER UPDATE ON "Link" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
CREATE TRIGGER link_delete_version AFTER DELETE ON "Link" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = OLD.site_id;
END;
CREATE TRIGGER site_update_version AFTER UPDATE ON "Site"
WHEN NEW.content_version = OLD.content_version BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.id;
END;
CREATE TRIGGER user_update_version AFTER UPDATE OF username, image, name ON "User" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE user_id = NEW.id;
END;
-- Safety net: a file whose processing failed changes no row, but every publish
-- ends by setting completed_at.
CREATE TRIGGER publish_update_version AFTER UPDATE ON "Publish" BEGIN
  UPDATE "Site" SET content_version = content_version + 1 WHERE id = NEW.site_id;
END;
