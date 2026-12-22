#!/usr/bin/env bash
# Provision host prerequisites for Lolobase inside a Debian/Ubuntu LXC:
# OS service user/group, Node.js (major matching package.json engines >=22),
# pnpm, and root-owned app directories. Safe to rerun.
set -Eeuo pipefail
umask 022

NODE_MAJOR="${WIKI_NODE_MAJOR:-22}"
SERVICE_USER="wiki"
SERVICE_GROUP="wiki"
APP_DIR="/opt/wiki-kb"
STAGE_DIR="/opt/wiki-kb-staging"
DATA_DIR="/var/lib/wiki-kb"
PROVISION_DIR="/usr/local/lib/wiki-kb"

die() { echo "[provision-app-host] ERROR: $*" >&2; exit 1; }
log() { echo "[provision-app-host] $*"; }

[ "$(id -u)" -eq 0 ] || die "provision-app-host.sh must run as root"
script_mode="$(stat -c '%a' "$0" 2>/dev/null || echo 700)"
if (( (8#$script_mode & 8#022) != 0 )); then
  die "Refusing world/group-writable host bootstrap script (mode ${script_mode})"
fi
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [ "$NODE_MAJOR" -lt 22 ]; then
  die "WIKI_NODE_MAJOR must be >= 22 (package.json engines requires Node >=22)."
fi

export DEBIAN_FRONTEND=noninteractive
log "Installing base packages..."
apt-get update -y
apt-get install -y ca-certificates curl gnupg

CURRENT_NODE_MAJOR=""
if command -v node >/dev/null 2>&1; then
  CURRENT_NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
fi
if [ -z "$CURRENT_NODE_MAJOR" ] || [ "$CURRENT_NODE_MAJOR" -lt "$NODE_MAJOR" ]; then
  log "Installing Node.js ${NODE_MAJOR}.x from NodeSource..."
  setup_script="$(mktemp)"
  trap 'rm -f "${setup_script:-}"' EXIT
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o "$setup_script"
  bash "$setup_script"
  rm -f "$setup_script"
  trap - EXIT
  apt-get install -y nodejs
else
  log "Node.js ${CURRENT_NODE_MAJOR}.x already installed (>= ${NODE_MAJOR})."
fi

ACTUAL_NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$ACTUAL_NODE_MAJOR" -lt "$NODE_MAJOR" ]; then
  die "Node.js ${NODE_MAJOR}+ is required but $(node --version) is installed."
fi

if ! command -v pnpm >/dev/null 2>&1; then
  log "Installing pnpm 10..."
  npm install -g pnpm@10
fi
pnpm --version >/dev/null || die "pnpm installation failed"

if ! getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  groupadd --system "$SERVICE_GROUP"
fi
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --gid "$SERVICE_GROUP" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
  log "Created system user ${SERVICE_USER}"
fi

install -d -o root -g root -m 0755 "$APP_DIR" "$STAGE_DIR" "$PROVISION_DIR"
if getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  install -d -o root -g "$SERVICE_GROUP" -m 0750 /etc/wiki-kb
else
  install -d -o root -g root -m 0750 /etc/wiki-kb
fi
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$DATA_DIR" "$DATA_DIR/assets"
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$APP_DIR/node_modules"

log "Ready: node=$(node --version), pnpm=$(pnpm --version), user=${SERVICE_USER}, dirs=${APP_DIR},${DATA_DIR}"
