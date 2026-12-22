DROP INDEX "kanban_tasks_column_position_idx";--> statement-breakpoint
WITH "dup_columns" AS (
	SELECT "column_id" FROM "kanban_tasks" GROUP BY "column_id", "position" HAVING count(*) > 1
), "ranked" AS (
	SELECT "id", row_number() OVER (PARTITION BY "column_id" ORDER BY "position", "id") AS "rn"
	FROM "kanban_tasks" WHERE "column_id" IN (SELECT "column_id" FROM "dup_columns")
)
UPDATE "kanban_tasks" t SET "position" = ranked."rn" * 1000 FROM "ranked" WHERE t."id" = ranked."id";--> statement-breakpoint
DROP INDEX "roles_slug_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "kanban_tasks_column_position_unique" ON "kanban_tasks" USING btree ("column_id","position");--> statement-breakpoint
WITH "ranked" AS (
	SELECT "id", row_number() OVER (PARTITION BY "workspace_id", "daily_date" ORDER BY "created_at", "id") AS "rn"
	FROM "notes" WHERE "daily_date" IS NOT NULL
)
UPDATE "notes" n SET "daily_date" = NULL FROM "ranked" WHERE n."id" = ranked."id" AND ranked."rn" > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_workspace_daily_date_unique" ON "notes" USING btree ("workspace_id","daily_date");--> statement-breakpoint
CREATE INDEX "pages_slug_trgm_gin_idx" ON "pages" USING gin ("slug" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "roles_workspace_slug_unique" ON "roles" USING btree ("workspace_id","slug") WHERE workspace_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "roles_global_slug_unique" ON "roles" USING btree ("slug") WHERE workspace_id IS NULL;