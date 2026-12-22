#!/usr/bin/env bash
# Provision/update local PostgreSQL + pgvector for Lolobase.
# Safe to rerun: installs packages if missing, updates role password, ensures
# database/extensions, writes PG_* env keys (restrictive perms, preserving
# existing TLS settings), and installs a custom-format pg_dump cron.
set -Eeuo pipefail
umask 077

DB_NAME="${PG_DB_NAME:-${POSTGRES_DB:-lolobase}}"
DB_USER="${PG_DB_USER:-${POSTGRES_USER:-lolobase}}"
DB_PASSWORD="${PG_DB_PASSWORD:-${POSTGRES_PASSWORD:-}}"
DB_PASSWORD_FILE="${PG_DB_PASSWORD_FILE:-}"
ENV_FILE="${PG_ENV_FILE:-/etc/wiki-kb/env}"
BACKUP_DIR="${PG_BACKUP_DIR:-/var/backups/wiki-kb}"
BACKUP_OFFHOST_DIR="${PG_BACKUP_OFFHOST_DIR:-}"
RETENTION_DAYS="${PG_BACKUP_RETENTION_DAYS:-14}"
DEFAULT_PG_SSL_MODE="${PG_SSL_MODE:-disable}"
BACKUP_BIN="/usr/local/bin/wiki-kb-pg-backup"
BACKUP_LOG="/var/log/wiki-kb-pg-backup.log"
CRON_FILE="/etc/cron.d/wiki-kb-pg-backup"

die() { echo "[provision-postgres] ERROR: $*" >&2; exit 1; }
log() { echo "[provision-postgres] $*"; }

if [ "$(id -u)" -ne 0 ]; then
  die "provision-postgres.sh must run as root"
fi
script_mode="$(stat -c '%a' "$0" 2>/dev/null || echo 700)"
if (( (8#$script_mode & 8#022) != 0 )); then
  die "Refusing world/group-writable provisioning script (mode ${script_mode})"
fi

if [ -n "${DB_PASSWORD_FILE:-}" ]; then
  if [ ! -f "$DB_PASSWORD_FILE" ]; then
    die "PG_DB_PASSWORD_FILE not found: $DB_PASSWORD_FILE"
  fi
  DB_PASSWORD="$(tr -d '\r\n' < "$DB_PASSWORD_FILE")"
elif [ -n "$DB_PASSWORD" ] && [ -f "$DB_PASSWORD" ]; then
  DB_PASSWORD="$(tr -d '\r\n' < "$DB_PASSWORD")"
fi

if ! [[ "$DB_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  die "Invalid PG_DB_NAME: $DB_NAME"
fi
if ! [[ "$DB_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  die "Invalid PG_DB_USER: $DB_USER"
fi
if [ -z "$DB_PASSWORD" ]; then
  die "PG_DB_PASSWORD / PG_DB_PASSWORD_FILE (or POSTGRES_PASSWORD / POSTGRES_PASSWORD_FILE) is required."
fi
if ! [[ "$DB_PASSWORD" =~ ^[A-Za-z0-9._~-]+$ ]]; then
  die "Password must be URL-safe: letters, digits, '.', '_', '~', '-' only."
fi
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [ "$RETENTION_DAYS" -lt 1 ]; then
  die "PG_BACKUP_RETENTION_DAYS must be a positive integer."
fi
if ! [[ "$BACKUP_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  die "PG_BACKUP_DIR must be an absolute path with safe characters: $BACKUP_DIR"
fi
if [ -n "$BACKUP_OFFHOST_DIR" ] && ! [[ "$BACKUP_OFFHOST_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  die "PG_BACKUP_OFFHOST_DIR must be an absolute path with safe characters."
fi
case "$DEFAULT_PG_SSL_MODE" in
  disable|prefer|require|verify-full) ;;
  *) die "PG_SSL_MODE must be one of disable, prefer, require, verify-full." ;;
esac

# Ensure the environment file exists with restrictive permissions BEFORE any
# secret is written (never world-readable, even briefly).
ENV_DIR="$(dirname "$ENV_FILE")"
if getent group wiki >/dev/null 2>&1; then
  install -d -o root -g wiki -m 0750 "$ENV_DIR"
else
  install -d -o root -g root -m 0750 "$ENV_DIR"
fi
if [ ! -f "$ENV_FILE" ]; then
  install -o root -g root -m 0640 /dev/null "$ENV_FILE"
fi
chmod 640 "$ENV_FILE"

# Read/update env keys without exposing values on process argument lists.
remove_env_prefix() {
  local prefix="$1"
  local tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  chmod 640 "$tmp"
  grep -v "^${prefix}" "$ENV_FILE" > "$tmp" || true
  mv "$tmp" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
}

upsert_env() {
  local key="$1"
  local value="$2"
  local tmp line updated=0
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  chmod 640 "$tmp"
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" == "${key}="* ]]; then
      printf '%s=%s\n' "$key" "$value" >> "$tmp"
      updated=1
    else
      printf '%s\n' "$line" >> "$tmp"
    fi
  done < "$ENV_FILE"
  if [ "$updated" -eq 0 ]; then
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  mv "$tmp" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
}

upsert_env_default() {
  local key="$1"
  local value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    return 0
  fi
  printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
}

remove_env_prefix "WIKI_DB_"

export DEBIAN_FRONTEND=noninteractive
log "Installing PostgreSQL and pgvector packages..."
apt-get update -y
apt-get install -y postgresql postgresql-contrib curl ca-certificates

PG_MAJOR="$(psql --version | awk '{print $3}' | cut -d. -f1)"
if ! apt-get install -y "postgresql-${PG_MAJOR}-pgvector"; then
  log "pgvector package for PostgreSQL ${PG_MAJOR} not found in default repos; adding PGDG repository..."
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
log "Ensuring role ${DB_USER} and database ${DB_NAME}..."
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

log "Creating extensions pgcrypto, pg_trgm, vector in ${DB_NAME}..."
su -s /bin/bash postgres -c "psql -v ON_ERROR_STOP=1 -d '${DB_NAME}'" <<SQL
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};
GRANT ALL ON SCHEMA public TO ${DB_USER};
SQL

upsert_env DATABASE_URL "postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:5432/${DB_NAME}"
upsert_env_default PG_POOL_MAX "10"
upsert_env_default PG_SSL_MODE "$DEFAULT_PG_SSL_MODE"
upsert_env_default PGVECTOR_ENABLED "true"
if getent group wiki >/dev/null 2>&1; then
  chown root:wiki "$ENV_FILE"
else
  chown root:root "$ENV_FILE"
fi
chmod 640 "$ENV_FILE"

# Custom-format nightly pg_dump (pg_restore compatible) with retention, log,
# trap cleanup, and optional off-host copy directory.
install -d -m 700 -o postgres -g postgres "$BACKUP_DIR"
if [ -n "$BACKUP_OFFHOST_DIR" ]; then
  if ! install -d -m 700 -o postgres -g postgres "$BACKUP_OFFHOST_DIR" 2>/dev/null; then
    log "WARN: PG_BACKUP_OFFHOST_DIR is not currently mountable/writable (${BACKUP_OFFHOST_DIR}); backups will report failure until it is mounted."
  fi
fi
if [ ! -f "$BACKUP_LOG" ]; then
  install -o postgres -g postgres -m 0640 /dev/null "$BACKUP_LOG"
else
  chown postgres:postgres "$BACKUP_LOG"
  chmod 640 "$BACKUP_LOG"
fi

cat > "$BACKUP_BIN" <<'BACKUP_EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

DB_NAME="__DB_NAME__"
BACKUP_DIR="__BACKUP_DIR__"
OFFHOST_DIR="__OFFHOST_DIR__"
RETENTION_DAYS="__RETENTION__"
LOG_FILE="__LOG_FILE__"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${BACKUP_DIR}/${DB_NAME}-${STAMP}.dump"
TMP_OUT="${OUT}.partial"
SUCCESS=0

exec >>"$LOG_FILE" 2>&1

cleanup() {
  local status=$?
  if [ -f "$TMP_OUT" ]; then
    rm -f "$TMP_OUT"
  fi
  if [ "$SUCCESS" -ne 1 ] || [ "$status" -ne 0 ]; then
    echo "$(date -Is) ERROR backup failed for ${DB_NAME} (exit ${status})"
    exit "${status:-1}"
  fi
}
trap cleanup EXIT

echo "$(date -Is) INFO starting custom-format backup ${OUT}"
mkdir -p -m 700 "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
pg_dump -Fc -U postgres -d "$DB_NAME" -f "$TMP_OUT"
chmod 600 "$TMP_OUT"
mv "$TMP_OUT" "$OUT"
find "$BACKUP_DIR" -type f -name "${DB_NAME}-*.dump" -mtime +"$RETENTION_DAYS" -delete

if [ -n "$OFFHOST_DIR" ]; then
  if [ ! -d "$OFFHOST_DIR" ] || [ ! -w "$OFFHOST_DIR" ]; then
    echo "$(date -Is) ERROR configured off-host backup directory is unavailable: ${OFFHOST_DIR}"
    exit 2
  fi
  chmod 700 "$OFFHOST_DIR"
  cp -p "$OUT" "$OFFHOST_DIR/$(basename "$OUT")"
  chmod 600 "$OFFHOST_DIR/$(basename "$OUT")"
  find "$OFFHOST_DIR" -type f -name "${DB_NAME}-*.dump" -mtime +"$RETENTION_DAYS" -delete
fi

echo "$(date -Is) INFO backup completed: ${OUT} ($(stat -c '%s' "$OUT") bytes)"
SUCCESS=1
BACKUP_EOF
sed -i \
  -e "s|__DB_NAME__|${DB_NAME}|g" \
  -e "s|__BACKUP_DIR__|${BACKUP_DIR}|g" \
  -e "s|__OFFHOST_DIR__|${BACKUP_OFFHOST_DIR}|g" \
  -e "s|__RETENTION__|${RETENTION_DAYS}|g" \
  -e "s|__LOG_FILE__|${BACKUP_LOG}|g" \
  "$BACKUP_BIN"
# root:postgres 0750 lets cron's postgres user execute it while keeping it
# non-writable by the service account.
chown root:postgres "$BACKUP_BIN"
chmod 750 "$BACKUP_BIN"

cat > "$CRON_FILE" <<'CRON_EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 2 * * * postgres /usr/local/bin/wiki-kb-pg-backup
CRON_EOF
chown root:root "$CRON_FILE"
chmod 644 "$CRON_FILE"

log "Ready: database=${DB_NAME}, role=${DB_USER}, extensions=pgcrypto/pg_trgm/vector, backups=${BACKUP_DIR} (custom pg_dump -Fc, retention ${RETENTION_DAYS}d, log ${BACKUP_LOG}, offhost=${BACKUP_OFFHOST_DIR:-none})."
