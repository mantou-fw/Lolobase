-- Phase 1 E3 Part 1 (T-20261223-15): hybrid-search columns on doc_chunks.
-- Stays on the single standard pgvector/pgvector:pg16 image: only the already
-- required pg_trgm extension is used (no PGroonga / pg_bigm).
-- Idempotent: every statement can be re-run safely.

-- CJK bigram extractor mirroring tokenizeSearchQuery() CJK handling in
-- src/lib/domain/search/fuzzy-search.ts (CJK runs -> all 2-character bigrams).
-- Keep the character ranges in sync with CJK_RUN_RE.
CREATE OR REPLACE FUNCTION "lolobase_cjk_bigrams"(input text)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	run text;
	bigrams text[] := '{}'::text[];
	i integer;
BEGIN
	IF input IS NULL OR input = '' THEN
		RETURN bigrams;
	END IF;
	FOR run IN
		SELECT (regexp_matches(input, '[㐀-䶿一-鿿぀-ヿ가-힯]+', 'g'))[1]
	LOOP
		IF length(run) >= 2 THEN
			FOR i IN 1..(length(run) - 1) LOOP
				bigrams := bigrams || substr(run, i, 2);
			END LOOP;
		END IF;
	END LOOP;
	RETURN ARRAY(SELECT DISTINCT unnest(bigrams) ORDER BY 1);
END;
$$;--> statement-breakpoint

ALTER TABLE "doc_chunks" ADD COLUMN IF NOT EXISTS "search_vector" "tsvector";--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD COLUMN IF NOT EXISTS "content_bigrams" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint

-- Deterministic maintenance of the lexical columns from heading/content.
CREATE OR REPLACE FUNCTION "lolobase_doc_chunks_search_fields"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	NEW."search_vector" :=
		setweight(to_tsvector('simple', coalesce(NEW."heading", '')), 'A') ||
		setweight(to_tsvector('simple', coalesce(NEW."content", '')), 'B');
	NEW."content_bigrams" := "lolobase_cjk_bigrams"(
		coalesce(NEW."heading", '') || ' ' || coalesce(NEW."content", '')
	);
	RETURN NEW;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_doc_chunks_search_fields" ON "doc_chunks";--> statement-breakpoint
CREATE TRIGGER "trg_doc_chunks_search_fields"
	BEFORE INSERT OR UPDATE OF "heading", "content" ON "doc_chunks"
	FOR EACH ROW EXECUTE FUNCTION "lolobase_doc_chunks_search_fields"();--> statement-breakpoint

-- Backfill existing rows (recomputed deterministically on every run).
UPDATE "doc_chunks"
SET
	"search_vector" =
		setweight(to_tsvector('simple', coalesce("heading", '')), 'A') ||
		setweight(to_tsvector('simple', coalesce("content", '')), 'B'),
	"content_bigrams" = "lolobase_cjk_bigrams"(
		coalesce("heading", '') || ' ' || coalesce("content", '')
	);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "doc_chunks_search_vector_gin_idx"
	ON "doc_chunks" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doc_chunks_content_bigrams_gin_idx"
	ON "doc_chunks" USING gin ("content_bigrams");--> statement-breakpoint
-- Trigram lexical matching for Latin typos and short CJK queries. The indexed
-- expression is (heading || ' ' || content); queries must use the same shape.
CREATE INDEX IF NOT EXISTS "doc_chunks_content_trgm_idx"
	ON "doc_chunks" USING gin ((coalesce("heading", '') || ' ' || "content") gin_trgm_ops);
