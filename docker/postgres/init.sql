-- Lolobase PostgreSQL extensions, applied by the official PostgreSQL docker entrypoint
-- on first cluster initialization (/docker-entrypoint-initdb.d) against POSTGRES_DB.
-- bootstrapDb() also ensures these extensions idempotently at runtime.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
