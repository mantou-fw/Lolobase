#!/usr/bin/env bash
# Remote deploy/install for Lolobase. Runs as root on the target LXC.
# - Validates root-owned infrastructure scripts before execution (never execute
#   scripts from a wiki-writable directory as root).
# - Keeps app build/scripts root-owned and non-writable by the service user.
# - Preserves /etc/wiki-kb/env with restrictive permissions and no secrets in argv.
set -Eeuo pipefail
umask 077

APP_DIR="/opt/wiki-kb"
STAGE_DIR="/opt/wiki-kb-staging"
DATA_DIR="/var/lib/wiki-kb"
ENV_FILE="/etc/wiki-kb/env"
PROVISION_DIR="/usr/local/lib/wiki-kb"
PROVISION_SCRIPT="$PROVISION_DIR/provision-postgres.sh"
SERVICE_USER="wiki"
SERVICE_GROUP="wiki"
LOCK_HASH_FILE="/etc/wiki-kb/pnpm-lock-hash"
WIKI_PORT_VALUE="${WIKI_PORT:-3000}"
PG_PASSWORD_TEMP=""
HAD_PREVIOUS_RELEASE=0
NEED_INSTALL=0
OLD_LOCK_HASH=""

log() { echo "[remote] $*"; }
die() { echo "[remote] ERROR: $*" >&2; exit 1; }

cleanup() {
  if [ -n "${PG_PASSWORD_TEMP:-}" ]; then
    rm -f "$PG_PASSWORD_TEMP" || true
  fi
}
trap cleanup EXIT

assert_root() {
  if [ "$(id -u)" -ne 0 ]; then
    die "remote-install.sh must run as root"
  fi
}

assert_root_script() {
  local file="$1"
  [ -f "$file" ] && [ ! -L "$file" ] || die "Missing or symlinked root script: $file"
  local uid gid mode
  read -r uid gid mode < <(stat -c '%u %g %a' "$file")
  [ "$uid" = "0" ] && [ "$gid" = "0" ] || die "Refusing non-root-owned script: $file (owner ${uid}:${gid})"
  if (( (8#$mode & 8#077) != 0 )); then
    die "Refusing script accessible to group/others: $file (mode ${mode}); expected 0700 root:root"
  fi
}

assert_root_not_group_writable() {
  local dir="$1"
  [ -d "$dir" ] || die "Missing directory: $dir"
  local uid gid mode
  read -r uid gid mode < <(stat -c '%u %g %a' "$dir")
  [ "$uid" = "0" ] || die "Refusing non-root-owned directory: $dir (owner ${uid}:${gid})"
  if (( (8#$mode & 8#022) != 0 )); then
    die "Refusing group/world-writable directory for root scripts: $dir (mode ${mode})"
  fi
}

preflight() {
  assert_root
  if [ "$(id -u "$SERVICE_USER" 2>/dev/null || true)" = "" ]; then
    die "OS user '${SERVICE_USER}' is missing. Run scripts/provision-app-host.sh (Terraform app_bootstrap) first."
  fi
  if ! getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
    die "OS group '${SERVICE_GROUP}' is missing. Run scripts/provision-app-host.sh (Terraform app_bootstrap) first."
  fi
  command -v node >/dev/null 2>&1 || die "Node.js is missing. Run scripts/provision-app-host.sh (requires Node.js >=22.15)."
  local node_version
  node_version="$(node --version 2>/dev/null || true)"
  if ! node -e "const [major,minor]=process.versions.node.split('.').map(Number); process.exit(major > 22 || (major === 22 && minor >= 15) ? 0 : 1)" >/dev/null 2>&1; then
    die "Node.js >=22.15 is required (found ${node_version:-unknown}); run scripts/provision-app-host.sh."
  fi
  command -v pnpm >/dev/null 2>&1 || die "pnpm is missing. Run scripts/provision-app-host.sh."
  command -v curl >/dev/null 2>&1 || die "curl is missing; install curl before deploying."
  command -v systemctl >/dev/null 2>&1 || die "systemctl is required."
  if ! [[ "$WIKI_PORT_VALUE" =~ ^[0-9]+$ ]] || [ "$WIKI_PORT_VALUE" -lt 1 ] || [ "$WIKI_PORT_VALUE" -gt 65535 ]; then
    die "Invalid WIKI_PORT: ${WIKI_PORT_VALUE}"
  fi
}

detect_ct_ip() {
  local attempt ip
  for attempt in $(seq 1 20); do
    ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1 || true)"
    if [ -z "$ip" ]; then
      ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
    fi
    if [ -n "$ip" ]; then
      printf '%s' "$ip"
      return 0
    fi
    sleep 1
  done
  return 1
}

write_env_file() {
  local target="$1"
  local tmp
  tmp="$(mktemp "${target}.XXXXXX")"
  chmod 640 "$tmp"
  cat > "$tmp"
  if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
    chown root:"$SERVICE_GROUP" "$tmp"
  else
    chown root:root "$tmp"
  fi
  chmod 640 "$tmp"
  mv "$tmp" "$target"
}

upsert_env_file() {
  local key="$1"
  local value="$2"
  local tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  chmod 640 "$tmp"
  grep -v "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
    chown root:"$SERVICE_GROUP" "$tmp"
  else
    chown root:root "$tmp"
  fi
  chmod 640 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

lock_hash() {
  (cd "$1" && sha256sum package.json pnpm-lock.yaml | sha256sum | awk '{print $1}')
}

restart_and_check() {
  if ! systemctl restart wiki-kb; then
    return 1
  fi
  local i
  for i in $(seq 1 15); do
    if systemctl is-active --quiet wiki-kb; then
      break
    fi
    sleep 1
  done
  if ! systemctl is-active --quiet wiki-kb; then
    return 1
  fi
  curl -fsS --max-time 8 "http://127.0.0.1:${WIKI_PORT_VALUE}/_auth?mode=signup" -o /dev/null || return 1
  return 0
}

rollback_release() {
  log "Deployment health check failed; attempting rollback to previous release..."
  systemctl stop wiki-kb >/dev/null 2>&1 || true
  if [ -d "$APP_DIR/build.prev" ]; then
    rm -rf "$APP_DIR/build"
    mv "$APP_DIR/build.prev" "$APP_DIR/build"
  fi
  if [ -d "$APP_DIR/scripts.prev" ]; then
    rm -rf "$APP_DIR/scripts"
    mv "$APP_DIR/scripts.prev" "$APP_DIR/scripts"
  fi
  if [ -f "$APP_DIR/.package.json.prev" ]; then
    install -o root -g root -m 0644 "$APP_DIR/.package.json.prev" "$APP_DIR/package.json"
  fi
  if [ -f "$APP_DIR/.pnpm-lock.yaml.prev" ]; then
    install -o root -g root -m 0644 "$APP_DIR/.pnpm-lock.yaml.prev" "$APP_DIR/pnpm-lock.yaml"
  fi
  if [ "$NEED_INSTALL" -eq 1 ] && [ "$HAD_PREVIOUS_RELEASE" -eq 1 ] && [ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/pnpm-lock.yaml" ]; then
    log "Re-syncing previous production dependencies..."
    su -s /bin/bash "$SERVICE_USER" -c "cd '$APP_DIR' && pnpm install --prod --frozen-lockfile" || true
  fi
  if [ -n "$OLD_LOCK_HASH" ]; then
    printf '%s\n' "$OLD_LOCK_HASH" > "$LOCK_HASH_FILE"
    chown root:root "$LOCK_HASH_FILE"
    chmod 600 "$LOCK_HASH_FILE"
  fi
  systemctl daemon-reload >/dev/null 2>&1 || true
  if systemctl restart wiki-kb; then
    for _ in $(seq 1 15); do
      if systemctl is-active --quiet wiki-kb; then
        log "Rollback restored the previous release and restarted wiki-kb.service."
        return 0
      fi
      sleep 1
    done
  fi
  log "Rollback restart failed; manual intervention required."
  return 1
}

# ---------- Preflight / safe root script staging ----------
preflight

assert_root_not_group_writable "$STAGE_DIR"
assert_root_not_group_writable "$STAGE_DIR/scripts"
[ -f "$STAGE_DIR/scripts/provision-postgres.sh" ] || die "Staging is missing scripts/provision-postgres.sh"
[ -f "$STAGE_DIR/scripts/remote-install.sh" ] || true
STAGE_PROVISION="$STAGE_DIR/scripts/provision-postgres.sh"
[ ! -L "$STAGE_PROVISION" ] || die "Refusing symlinked provisioning script in staging"
read -r stage_uid stage_gid stage_mode < <(stat -c '%u %g %a' "$STAGE_PROVISION")
[ "$stage_uid" = "0" ] || die "Staging provisioning script must be root-owned (owner ${stage_uid}:${stage_gid})"
if (( (8#$stage_mode & 8#022) != 0 )); then
  die "Staging provisioning script must not be group/world-writable (mode ${stage_mode})"
fi
install -d -o root -g root -m 0755 "$PROVISION_DIR"
assert_root_not_group_writable "$PROVISION_DIR"
SOURCE_HASH="$(sha256sum "$STAGE_PROVISION" | awk '{print $1}')"
install -o root -g root -m 0700 "$STAGE_PROVISION" "${PROVISION_SCRIPT}.tmp"
mv "${PROVISION_SCRIPT}.tmp" "$PROVISION_SCRIPT"
INSTALLED_HASH="$(sha256sum "$PROVISION_SCRIPT" | awk '{print $1}')"
[ "$SOURCE_HASH" = "$INSTALLED_HASH" ] || die "Provisioning script hash mismatch after root-owned copy"
assert_root_script "$PROVISION_SCRIPT"
log "Root-owned provisioning script verified (${PROVISION_SCRIPT}, sha256=${INSTALLED_HASH:0:12}...)"

# ---------- Directories / ownership ----------
CT_IP="$(detect_ct_ip || true)" || true
[ -n "$CT_IP" ] || die "Could not determine container IPv4 address; refusing to write malformed ORIGIN=http://:${WIKI_PORT_VALUE}"

mkdir -p "$APP_DIR" "$DATA_DIR/assets" /etc/wiki-kb
chown root:root "$APP_DIR"
chmod 0755 "$APP_DIR"
chown root:"$SERVICE_GROUP" /etc/wiki-kb
chmod 0750 /etc/wiki-kb
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$DATA_DIR" "$DATA_DIR/assets"
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$APP_DIR/node_modules"
# Do not recursively chown app/scripts/build to wiki. Only runtime data and
# node_modules are writable by the service account.
if [ -d "$STAGE_DIR" ]; then
  chown -R root:root "$STAGE_DIR"
  chmod -R go-w "$STAGE_DIR"
fi

# ---------- Production dependency sync ----------
if [ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/pnpm-lock.yaml" ]; then
  HAD_PREVIOUS_RELEASE=1
  cp -p "$APP_DIR/package.json" "$APP_DIR/.package.json.prev"
  cp -p "$APP_DIR/pnpm-lock.yaml" "$APP_DIR/.pnpm-lock.yaml.prev"
fi
NEW_HASH="$(lock_hash "$STAGE_DIR")"
if [ -f "$LOCK_HASH_FILE" ]; then
  OLD_LOCK_HASH="$(cat "$LOCK_HASH_FILE" 2>/dev/null || true)"
fi
if [ ! -d "$APP_DIR/node_modules" ] || [ -z "$OLD_LOCK_HASH" ] || [ "$OLD_LOCK_HASH" != "$NEW_HASH" ]; then
  NEED_INSTALL=1
fi
install -o root -g root -m 0644 "$STAGE_DIR/package.json" "$APP_DIR/package.json"
install -o root -g root -m 0644 "$STAGE_DIR/pnpm-lock.yaml" "$APP_DIR/pnpm-lock.yaml"

if [ "$NEED_INSTALL" -eq 1 ]; then
  log "Syncing Linux production dependencies..."
  if ! su -s /bin/bash "$SERVICE_USER" -c "cd '$APP_DIR' && HOME='$DATA_DIR' pnpm install --prod --frozen-lockfile"; then
    if [ -f "$APP_DIR/.package.json.prev" ]; then
      install -o root -g root -m 0644 "$APP_DIR/.package.json.prev" "$APP_DIR/package.json"
    fi
    if [ -f "$APP_DIR/.pnpm-lock.yaml.prev" ]; then
      install -o root -g root -m 0644 "$APP_DIR/.pnpm-lock.yaml.prev" "$APP_DIR/pnpm-lock.yaml"
    fi
    if [ -n "$OLD_LOCK_HASH" ]; then
      printf '%s\n' "$OLD_LOCK_HASH" > "$LOCK_HASH_FILE"
      chown root:root "$LOCK_HASH_FILE"
      chmod 600 "$LOCK_HASH_FILE"
    fi
    die "Production dependency install failed; previous package files were restored."
  fi
  printf '%s\n' "$NEW_HASH" > "$LOCK_HASH_FILE"
  chown root:root "$LOCK_HASH_FILE"
  chmod 600 "$LOCK_HASH_FILE"
else
  log "Dependencies unchanged; skipping pnpm install."
fi

# ---------- Prepare new root-owned release ----------
rm -rf "$APP_DIR/build.next" "$APP_DIR/scripts.next"
cp -a "$STAGE_DIR/build" "$APP_DIR/build.next"
cp -a "$STAGE_DIR/scripts" "$APP_DIR/scripts.next"
chown -R root:root "$APP_DIR/build.next" "$APP_DIR/scripts.next"
chmod -R go-w "$APP_DIR/build.next" "$APP_DIR/scripts.next"

rm -rf "$APP_DIR/build.prev" "$APP_DIR/scripts.prev"
if [ -d "$APP_DIR/build" ]; then mv "$APP_DIR/build" "$APP_DIR/build.prev"; fi
mv "$APP_DIR/build.next" "$APP_DIR/build"
if [ -d "$APP_DIR/scripts" ]; then mv "$APP_DIR/scripts" "$APP_DIR/scripts.prev"; fi
mv "$APP_DIR/scripts.next" "$APP_DIR/scripts"
chown root:root "$APP_DIR/build" "$APP_DIR/scripts"
chmod -R go-w "$APP_DIR/build" "$APP_DIR/scripts"

# ---------- Sensitive env file (created restrictive from the start) ----------
if [ ! -f "$ENV_FILE" ]; then
  SECRET="$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")"
  write_env_file "$ENV_FILE" <<EOF
NODE_ENV=production
HOST=0.0.0.0
PORT=${WIKI_PORT_VALUE}
ORIGIN=http://${CT_IP}:${WIKI_PORT_VALUE}
WIKI_ASSETS_DIR=${DATA_DIR}/assets
WIKI_SESSION_SECRET=${SECRET}
WIKI_KROKI_URL=https://kroki.io
EOF
else
  if [ -n "${WIKI_PORT:-}" ]; then
    upsert_env_file PORT "$WIKI_PORT_VALUE"
    upsert_env_file ORIGIN "http://${CT_IP}:${WIKI_PORT_VALUE}"
  fi
  if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
    chown root:"$SERVICE_GROUP" "$ENV_FILE"
    chmod 640 "$ENV_FILE"
  else
    chown root:root "$ENV_FILE"
    chmod 600 "$ENV_FILE"
  fi
fi
[ -s "$ENV_FILE" ] || die "Environment file was not created: $ENV_FILE"

# ---------- PostgreSQL + pgvector provisioning (root-owned script) ----------
PG_PASSWORD_TEMP="$(mktemp /root/wiki-kb-pg-password.XXXXXX)"
chmod 600 "$PG_PASSWORD_TEMP"
EXISTING_DB_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
HAS_EXPLICIT_PASSWORD=0
if [ -n "${POSTGRES_PASSWORD_FILE:-}" ] && [ -f "$POSTGRES_PASSWORD_FILE" ] && [ -z "${POSTGRES_PASSWORD:-}" ]; then
  tr -d '\r\n' < "$POSTGRES_PASSWORD_FILE" > "$PG_PASSWORD_TEMP"
  HAS_EXPLICIT_PASSWORD=1
elif [ -n "${POSTGRES_PASSWORD:-}" ]; then
  printf '%s' "$POSTGRES_PASSWORD" > "$PG_PASSWORD_TEMP"
  HAS_EXPLICIT_PASSWORD=1
fi
if [ "$HAS_EXPLICIT_PASSWORD" -eq 0 ]; then
  if [ -n "$EXISTING_DB_URL" ]; then
    # Read URL from stdin; never place the secret URL on the node process argv.
    printf '%s' "$EXISTING_DB_URL" | node -e "
      let input = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => { input += chunk; });
      process.stdin.on('end', () => {
        try {
          const url = new URL(input.trim());
          process.stdout.write(decodeURIComponent(url.password || ''));
        } catch {}
      });
    " > "$PG_PASSWORD_TEMP"
    [ -s "$PG_PASSWORD_TEMP" ] || die "Could not extract PostgreSQL password from existing DATABASE_URL; set POSTGRES_PASSWORD_FILE or POSTGRES_PASSWORD."
  else
    node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))" > "$PG_PASSWORD_TEMP"
  fi
fi
[ -s "$PG_PASSWORD_TEMP" ] || die "Could not resolve PostgreSQL password; set POSTGRES_PASSWORD or POSTGRES_PASSWORD_FILE."
chmod 600 "$PG_PASSWORD_TEMP"
PG_DB_NAME="${POSTGRES_DB:-lolobase}"
PG_DB_USER="${POSTGRES_USER:-lolobase}"
assert_root_script "$PROVISION_SCRIPT"
log "Provisioning PostgreSQL + pgvector and database ${PG_DB_NAME}..."
PG_DB_NAME="$PG_DB_NAME" PG_DB_USER="$PG_DB_USER" PG_DB_PASSWORD_FILE="$PG_PASSWORD_TEMP" \
  PG_ENV_FILE="$ENV_FILE" PG_BACKUP_RETENTION_DAYS="${PG_BACKUP_RETENTION_DAYS:-14}" \
  PG_BACKUP_OFFHOST_DIR="${PG_BACKUP_OFFHOST_DIR:-}" PG_SSL_MODE="${PG_SSL_MODE:-}" \
  bash "$PROVISION_SCRIPT"
rm -f "$PG_PASSWORD_TEMP"
PG_PASSWORD_TEMP=""
if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  chown root:"$SERVICE_GROUP" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
else
  chmod 600 "$ENV_FILE"
fi

# ---------- systemd service ----------
cat > /etc/systemd/system/wiki-kb.service <<EOF
[Unit]
Description=Lolobase (SvelteKit + PostgreSQL + MCP)
After=network-online.target postgresql.service
Wants=network-online.target postgresql.service

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_GROUP}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=/usr/bin/node ${APP_DIR}/scripts/start.mjs
Restart=on-failure
RestartSec=2
TimeoutStopSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable wiki-kb >/dev/null 2>&1 || true

log "Restarting wiki-kb.service..."
if ! restart_and_check; then
  if [ "$HAD_PREVIOUS_RELEASE" -eq 1 ]; then
    rollback_release || true
  fi
  die "wiki-kb.service failed to start or pass the local health check on port ${WIKI_PORT_VALUE}"
fi

# Keep previous release only during the switch; remove after verified health.
rm -rf "$APP_DIR/build.prev" "$APP_DIR/scripts.prev" "$APP_DIR/.package.json.prev" "$APP_DIR/.pnpm-lock.yaml.prev" "$STAGE_DIR"
log "Deployment healthy on port ${WIKI_PORT_VALUE}."
echo "DEPLOY_CT_IP=${CT_IP}"
