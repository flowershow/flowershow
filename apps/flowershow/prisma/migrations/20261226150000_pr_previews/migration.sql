-- Pull request previews: each is a temporary Site row pointing at its live site.
ALTER TABLE "Site" ADD COLUMN "pr_previews" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "preview_of_id" TEXT,
ADD COLUMN "preview_pr_number" INTEGER,
ADD COLUMN "preview_head_sha" TEXT,
ADD COLUMN "preview_publish_id" TEXT;

CREATE UNIQUE INDEX "Site_preview_of_id_preview_pr_number_key" ON "Site"("preview_of_id", "preview_pr_number");

ALTER TABLE "Site" ADD CONSTRAINT "Site_preview_of_id_fkey" FOREIGN KEY ("preview_of_id") REFERENCES "Site"("id") ON DELETE SET NULL ON UPDATE CASCADE;
