#!/usr/bin/env bash
# Provision/update local PostgreSQL + pgvector for Lolobase.
# Safe to rerun: installs packages if missing, updates role password, ensures
# database/extensions, writes PG_* env keys, and installs a compressed pg_dump cron.
set -euo pipefail

DB_NAME="${PG_DB_NAME:-${POSTGRES_DB:-lolobase}}"
DB_USER="${PG_DB_USER:-${POSTGRES_USER:-lolobase}}"
DB_PASSWORD="${PG_DB_PASSWORD:-${POSTGRES_PASSWORD:-}}"
ENV_FILE="${PG_ENV_FILE:-/etc/wiki-kb/env}"
BACKUP_DIR="${PG_BACKUP_DIR:-/var/backups/wiki-kb}"
RETENTION_DAYS="${PG_BACKUP_RETENTION_DAYS:-14}"
BACKUP_BIN="/usr/local/bin/wiki-kb-pg-backup"
CRON_FILE="/etc/cron.d/wiki-kb-pg-backup"

if [ -n "$DB_PASSWORD" ] && [ -f "$DB_PASSWORD" ]; then
  DB_PASSWORD="$(tr -d '\r\n' < "$DB_PASSWORD")"
fi

if ! [[ "$DB_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "[provision-postgres] Invalid PG_DB_NAME: $DB_NAME" >&2
  exit 1
fi
if ! [[ "$DB_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "[provision-postgres] Invalid PG_DB_USER: $DB_USER" >&2
  exit 1
fi
if [ -z "$DB_PASSWORD" ]; then
  echo "[provision-postgres] PG_DB_PASSWORD (or POSTGRES_PASSWORD / POSTGRES_PASSWORD_FILE) is required." >&2
  exit 1
fi
if ! [[ "$DB_PASSWORD" =~ ^[A-Za-z0-9._~-]+$ ]]; then
  echo "[provision-postgres] Password must be URL-safe: letters, digits, '.', '_', '~', '-' only." >&2
  exit 1
fi
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "[provision-postgres] PG_BACKUP_RETENTION_DAYS must be a positive integer." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
echo "[provision-postgres] Installing PostgreSQL and pgvector packages..."
apt-get update -y
apt-get install -y postgresql postgresql-contrib curl ca-certificates

PG_MAJOR="$(psql --version | awk '{print $3}' | cut -d. -f1)"
if ! apt-get install -y "postgresql-${PG_MAJOR}-pgvector"; then
  echo "[provision-postgres] pgvector package for PostgreSQL ${PG_MAJOR} not found in default repos; adding PGDG repository..."
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -y
  apt-get install -y "postgresql-${PG_MAJOR}-pgvector"
fi

systemctl enable --now postgresql

ESCAPED_PASSWORD="${DB_PASSWORD//\'/\'\'}"
echo "[provision-postgres] Ensuring role ${DB_USER} and database ${DB_NAME}..."
su -s /bin/bash postgres -c "psql -v ON_ERROR_STOP=1" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${ESCAPED_PASSWORD}';
  ELSE
    ALTER ROLE ${DB_USER} WITH LOGIN PASSWORD '${ESCAPED_PASSWORD}';
  END IF;
END
\$\$;
SELECT 'CREATE DATABASE ' || quote_ident('${DB_NAME}') || ' OWNER ' || quote_ident('${DB_USER}')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}')\gexec
ALTER DATABASE ${DB_NAME} OWNER TO ${DB_USER};
SQL

echo "[provision-postgres] Creating extensions pgcrypto, pg_trgm, vector in ${DB_NAME}..."
su -s /bin/bash postgres -c "psql -v ON_ERROR_STOP=1 -d '${DB_NAME}'" <<SQL
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};
GRANT ALL ON SCHEMA public TO ${DB_USER};
SQL

mkdir -p "$(dirname "$ENV_FILE")"
touch "$ENV_FILE"
# Remove legacy WIKI_DB_* env keys when upgrading an existing deployment.
sed -i '/^WIKI_DB_/d' "$ENV_FILE"

upsert_env() {
  local key="$1"
  local value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

upsert_env DATABASE_URL "postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:5432/${DB_NAME}"
upsert_env PG_POOL_MAX "10"
upsert_env PG_SSL_MODE "disable"
upsert_env PGVECTOR_ENABLED "true"
chmod 640 "$ENV_FILE" || true

# Compressed nightly pg_dump with retention; runs as postgres via local peer auth.
install -d -m 700 -o postgres -g postgres "$BACKUP_DIR"
cat > "$BACKUP_BIN" <<'BACKUP_EOF'
#!/usr/bin/env bash
set -euo pipefail
DB_NAME="__DB_NAME__"
BACKUP_DIR="__BACKUP_DIR__"
RETENTION_DAYS="__RETENTION__"
mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${BACKUP_DIR}/${DB_NAME}-${STAMP}.sql.gz"
pg_dump -U postgres -d "$DB_NAME" | gzip -9 > "$OUT"
find "$BACKUP_DIR" -type f -name "${DB_NAME}-*.sql.gz" -mtime +"$RETENTION_DAYS" -delete
BACKUP_EOF
sed -i "s|__DB_NAME__|${DB_NAME}|g; s|__BACKUP_DIR__|${BACKUP_DIR}|g; s|__RETENTION__|${RETENTION_DAYS}|g" "$BACKUP_BIN"
chmod 750 "$BACKUP_BIN"
chown root:root "$BACKUP_BIN"

cat > "$CRON_FILE" <<'CRON_EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 2 * * * postgres /usr/local/bin/wiki-kb-pg-backup
CRON_EOF
chmod 644 "$CRON_FILE"

echo "[provision-postgres] Ready: database=${DB_NAME}, role=${DB_USER}, extensions=pgcrypto/pg_trgm/vector, backups=${BACKUP_DIR} (retention ${RETENTION_DAYS}d)."
