-- Phase 0 pre-Gate-3 carry-forward hardening (G2-M-04).
-- Idempotent.

-- G2-M-04: align the database sanitizer with the application sanitizer
-- (separator-insensitive IP keys, forwarded-* keys, bracketed / IPv4-mapped
-- IPv6 values). The 0016 version missed e.g. `forwarded` keys and `[::1]`.
CREATE OR REPLACE FUNCTION "lolobase_is_raw_ip_value"(value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
	SELECT CASE
		WHEN value IS NULL THEN false
		WHEN btrim(value) ~ '^\s*(?:\d{1,3}\.){3}\d{1,3}\s*$' THEN true
		WHEN position(':' in value) = 0 THEN false
		ELSE regexp_replace(btrim(value), '^\[|\]$', '', 'g') ~ '^[0-9a-fA-F:.]{2,45}$'
			AND (
				array_length(
					string_to_array(regexp_replace(btrim(value), '^\[|\]$', '', 'g'), ':'),
					1
				) >= 3
				OR regexp_replace(btrim(value), '^\[|\]$', '', 'g') LIKE '%::%'
			)
	END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION "lolobase_sanitize_event_meta"(value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	k text;
	v jsonb;
	result_obj jsonb := '{}'::jsonb;
	result_arr jsonb := '[]'::jsonb;
	lk text;
	norm text;
BEGIN
	IF value IS NULL THEN
		RETURN '{}'::jsonb;
	END IF;
	IF jsonb_typeof(value) = 'object' THEN
		FOR k, v IN SELECT e.key, e.value FROM jsonb_each(value) AS e LOOP
			lk := lower(k);
			norm := regexp_replace(lk, '[\s._-]', '', 'g');
			IF norm IN ('ip','ipaddress','clientip','remoteaddress','xforwardedfor','forwardedfor','forwarded')
				OR lk LIKE '%rawip%' OR lk LIKE '%raw_ip%' OR lk LIKE '%forwarded%' THEN
				CONTINUE;
			END IF;
			IF jsonb_typeof(v) IN ('object', 'array') THEN
				result_obj := result_obj || jsonb_build_object(k, "lolobase_sanitize_event_meta"(v));
			ELSIF jsonb_typeof(v) = 'string' AND "lolobase_is_raw_ip_value"(v #>> '{}') THEN
				CONTINUE;
			ELSE
				result_obj := result_obj || jsonb_build_object(k, v);
			END IF;
		END LOOP;
		RETURN result_obj;
	ELSIF jsonb_typeof(value) = 'array' THEN
		FOR v IN SELECT jsonb_array_elements(value) LOOP
			IF jsonb_typeof(v) IN ('object', 'array') THEN
				result_arr := result_arr || jsonb_build_array("lolobase_sanitize_event_meta"(v));
			ELSIF jsonb_typeof(v) = 'string' AND "lolobase_is_raw_ip_value"(v #>> '{}') THEN
				CONTINUE;
			ELSE
				result_arr := result_arr || jsonb_build_array(v);
			END IF;
		END LOOP;
		RETURN result_arr;
	ELSE
		RETURN value;
	END IF;
END;
$$;--> statement-breakpoint

-- G2-M-04: one-shot repair of rows backfilled from legacy docs_events
-- metadata by 0012. 0016 already attempted this UPDATE, but `events` is
-- FORCE ROW LEVEL SECURITY with SELECT/INSERT policies only, so even the table
-- owner updated zero rows. The migration role owns the table: disable RLS for
-- this transaction (ALTER TABLE takes an exclusive lock), repair, restore.
ALTER TABLE "events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "events"
SET "meta" = "lolobase_sanitize_event_meta"("meta")
WHERE "meta" IS NOT NULL
	AND "meta" <> '{}'::jsonb
	AND "meta" <> "lolobase_sanitize_event_meta"("meta");--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Defense in depth: future inserts cannot persist raw IPs even if a call site
-- forgets the application sanitizer. The UPDATE branch is inert for the
-- runtime role because `events` has no UPDATE policy (append-only).
CREATE OR REPLACE FUNCTION "lolobase_events_sanitize_meta"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	NEW."meta" := "lolobase_sanitize_event_meta"(NEW."meta");
	RETURN NEW;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_events_sanitize_meta" ON "events";--> statement-breakpoint
CREATE TRIGGER "trg_events_sanitize_meta"
	BEFORE INSERT OR UPDATE OF "meta" ON "events"
	FOR EACH ROW EXECUTE FUNCTION "lolobase_events_sanitize_meta"();
