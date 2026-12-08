#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/wiki-kb"
STAGE_DIR="/opt/wiki-kb-staging"
DATA_DIR="/var/lib/wiki-kb"
ENV_FILE="/etc/wiki-kb/env"

mkdir -p "$APP_DIR" "$DATA_DIR/assets" /etc/wiki-kb
chown -R wiki:wiki "$APP_DIR" "$STAGE_DIR" "$DATA_DIR"

# Install/update Linux production dependencies only when lockfile or package.json changed
NEED_INSTALL=0
if [ ! -d "$APP_DIR/node_modules" ] || [ ! -f "$APP_DIR/.lock-hash" ]; then
  NEED_INSTALL=1
else
  OLD_HASH="$(cat "$APP_DIR/.lock-hash")"
  NEW_HASH="$(sha256sum "$STAGE_DIR/package.json" "$STAGE_DIR/pnpm-lock.yaml" | sha256sum | awk '{print $1}')"
  if [ "$OLD_HASH" != "$NEW_HASH" ]; then
    NEED_INSTALL=1
  fi
fi

cp -f "$STAGE_DIR/package.json" "$APP_DIR/package.json"
cp -f "$STAGE_DIR/pnpm-lock.yaml" "$APP_DIR/pnpm-lock.yaml"
chown wiki:wiki "$APP_DIR/package.json" "$APP_DIR/pnpm-lock.yaml"

if [ "$NEED_INSTALL" -eq 1 ]; then
  echo "[remote] Syncing Linux production dependencies..."
  su -s /bin/bash wiki -c "cd '$APP_DIR' && pnpm install --prod --frozen-lockfile"
  sha256sum "$APP_DIR/package.json" "$APP_DIR/pnpm-lock.yaml" | sha256sum | awk '{print $1}' > "$APP_DIR/.lock-hash"
  chown wiki:wiki "$APP_DIR/.lock-hash"
else
  echo "[remote] Dependencies unchanged; skipping pnpm install."
fi

# Atomic swap of build/ and scripts/ (live server never sees a missing build directory)
rm -rf "$APP_DIR/build.next" "$APP_DIR/scripts.next" "$APP_DIR/build.prev" "$APP_DIR/scripts.prev"
cp -a "$STAGE_DIR/build" "$APP_DIR/build.next"
cp -a "$STAGE_DIR/scripts" "$APP_DIR/scripts.next"
chown -R wiki:wiki "$APP_DIR/build.next" "$APP_DIR/scripts.next"

if [ -d "$APP_DIR/build" ]; then mv "$APP_DIR/build" "$APP_DIR/build.prev"; fi
mv "$APP_DIR/build.next" "$APP_DIR/build"

if [ -d "$APP_DIR/scripts" ]; then mv "$APP_DIR/scripts" "$APP_DIR/scripts.prev"; fi
mv "$APP_DIR/scripts.next" "$APP_DIR/scripts"

rm -rf "$APP_DIR/build.prev" "$APP_DIR/scripts.prev" "$STAGE_DIR"

CT_IP="$(ip -4 -o addr show eth0 | awk '{print $4}' | cut -d/ -f1 || true)"

if [ ! -f "$ENV_FILE" ]; then
  SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
HOST=0.0.0.0
PORT=3000
ORIGIN=http://${CT_IP}:3000
WIKI_DB_URL=surrealkv://${DATA_DIR}/wiki.surrealkv
WIKI_DB_NAMESPACE=wiki
WIKI_DB_DATABASE=kb
WIKI_ASSETS_DIR=${DATA_DIR}/assets
WIKI_SESSION_SECRET=${SECRET}
WIKI_KROKI_URL=https://kroki.io
EOF
  chown root:wiki "$ENV_FILE"
  chmod 640 "$ENV_FILE"
fi

cat > /etc/systemd/system/wiki-kb.service <<'EOF'
[Unit]
Description=Local Wiki KB (SvelteKit + Embedded SurrealDB)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=wiki
Group=wiki
WorkingDirectory=/opt/wiki-kb
EnvironmentFile=/etc/wiki-kb/env
ExecStart=/usr/bin/node /opt/wiki-kb/scripts/start.mjs
Restart=on-failure
RestartSec=2
TimeoutStopSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable wiki-kb >/dev/null 2>&1 || true

echo "[remote] Restarting wiki-kb.service..."
systemctl restart wiki-kb

for i in $(seq 1 15); do
  if systemctl is-active --quiet wiki-kb; then
    break
  fi
  sleep 1
done

systemctl is-active --quiet wiki-kb
echo "DEPLOY_CT_IP=${CT_IP}"
