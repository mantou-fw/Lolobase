ALTER TABLE "page_links" DROP CONSTRAINT "page_links_target_page_id_pages_id_fk";--> statement-breakpoint
ALTER TABLE "page_links" ALTER COLUMN "target_page_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "page_links" ADD COLUMN "target_slug" text;--> statement-breakpoint
UPDATE "page_links" pl SET "target_slug" = p."slug" FROM "pages" p WHERE p."id" = pl."target_page_id" AND pl."target_slug" IS NULL;--> statement-breakpoint
ALTER TABLE "page_links" ALTER COLUMN "target_slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" DROP COLUMN "search_vector";--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(description, '')), 'B') || setweight(to_tsvector('simple', coalesce(content, '')), 'C') || setweight(to_tsvector('simple', coalesce(frontmatter::text, '')), 'D')) STORED;--> statement-breakpoint
CREATE INDEX "pages_search_vector_gin_idx" ON "pages" USING gin ("search_vector");--> statement-breakpoint
ALTER TABLE "page_links" ADD CONSTRAINT "page_links_target_page_id_pages_id_fk" FOREIGN KEY ("target_page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "page_links_source_target_slug_idx" ON "page_links" USING btree ("source_page_id","target_slug");--> statement-breakpoint
CREATE INDEX "page_links_target_slug_idx" ON "page_links" USING btree ("target_slug");
