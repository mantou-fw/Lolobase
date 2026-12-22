ALTER TABLE "kanban_tasks" ALTER COLUMN "position" SET DATA TYPE numeric(24, 12) USING "position"::numeric;--> statement-breakpoint
ALTER TABLE "kanban_columns" ADD COLUMN "key" text;--> statement-breakpoint
UPDATE "kanban_columns" SET "key" = "id"::text WHERE "key" IS NULL;--> statement-breakpoint
ALTER TABLE "kanban_columns" ALTER COLUMN "key" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "kanban_columns_board_key_unique" ON "kanban_columns" USING btree ("board_id","key");
