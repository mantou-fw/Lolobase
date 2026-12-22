# Proxmox Terraform IaC & Local Deploy Pipeline

This folder manages the Proxmox LXC container declaratively using the [`bpg/proxmox`](https://registry.terraform.io/providers/bpg/proxmox/latest/docs) provider, paired with a rolling local deploy pipeline (`pnpm deploy:proxmox`) that restarts the service and rolls back on failure. It is **not zero-downtime**: there is a brief service interruption during `systemctl restart`.

## 1. Prerequisites

Install Terraform:

```powershell
winget install Hashicorp.Terraform
```

Create a **least-privilege** Proxmox API token. Avoid `--privsep=0` root tokens:

```bash
pveum role add TerraformLolobase -privs "VM.Allocate,VM.Audit,VM.Config.CPU,VM.Config.Disk,VM.Config.Memory,VM.Config.Network,VM.Config.Options,VM.PowerMgmt,Datastore.AllocateSpace,Datastore.Audit,SDN.Use"
pveum user add terraform-wiki@pve
pveum acl modify / --users terraform-wiki@pve --roles TerraformLolobase
pveum user token add terraform-wiki@pve terraform --privsep=1
```

Copy `terraform.tfvars.example` to `terraform.tfvars` (strictly gitignored) and fill in your Proxmox endpoint, node name, datastore, API token, `postgres_db_password` (>= 12 URL-safe chars; prefer `TF_VAR_postgres_db_password` or a secret manager), and firewall source CIDRs.

> **Terraform state contains the PostgreSQL password and other sensitive values.** Use an encrypted remote backend or otherwise protect `terraform.tfstate`; never commit it.

Always validate and review a plan before applying:

```powershell
terraform -chdir=infra/terraform init
terraform -chdir=infra/terraform validate
terraform -chdir=infra/terraform fmt -check
terraform -chdir=infra/terraform plan
# only after reviewing the plan:
terraform -chdir=infra/terraform apply
```

`proxmox_insecure` defaults to `false`; enable it only for a trusted local Proxmox endpoint using a self-signed certificate.

## 2. Fresh Container Bootstrap

A fresh Debian LXC needs host prerequisites before the app deploy can run. `app.tf` provisions `terraform_data.app_bootstrap` on container creation, which uploads and runs `scripts/provision-app-host.sh` as root. It:

- Creates the system `wiki` user/group (no interactive login shell).
- Installs Node.js 22.x latest from NodeSource (satisfying `package.json` `engines.node >=22.15`) and `pnpm@10`.
- Creates root-owned `/opt/wiki-kb`, `/opt/wiki-kb-staging`, `/usr/local/lib/wiki-kb`, `/etc/wiki-kb`, and wiki-owned `/var/lib/wiki-kb/assets` + `node_modules`.
- Installs base packages (`curl`, `ca-certificates`, `gnupg`).

`postgres.tf` runs after `app_bootstrap` to avoid apt lock contention.

## 3. Import an Existing LXC Container (Non-Destructive)

If your LXC container is already running and holds PostgreSQL data in `/var/lib/postgresql` / `/var/backups/wiki-kb`, import it into Terraform state once:

```powershell
terraform -chdir=infra/terraform init
terraform -chdir=infra/terraform import proxmox_virtual_environment_container.wiki_kb <PROXMOX_NODE>/<CT_ID>
terraform -chdir=infra/terraform plan
```

> `lifecycle { prevent_destroy = true }` is enabled so Terraform will not destroy your container or database.
>
> Provisioners on `terraform_data` run when those resources are created. For imported/existing containers, run the host bootstrap and PostgreSQL scripts manually (or deploy via `remote-install.sh`, which runs PostgreSQL provisioning on every deploy).

### Manual existing-container bootstrap (no secrets in argv/history)

```bash
scp scripts/provision-app-host.sh root@<ct-ip>:/root/wiki-kb-provision-app-host.sh
ssh root@<ct-ip> 'chmod 700 /root/wiki-kb-provision-app-host.sh && bash /root/wiki-kb-provision-app-host.sh'

scp scripts/provision-postgres.sh root@<ct-ip>:/root/wiki-kb-provision-postgres.sh
ssh -t root@<ct-ip> '
  chmod 700 /root/wiki-kb-provision-postgres.sh
  read -rsp "PostgreSQL password: " PW; echo
  umask 077
  printf %s "$PW" > /root/wiki-kb-pg-password
  unset PW
  chmod 600 /root/wiki-kb-pg-password
  PG_DB_PASSWORD_FILE=/root/wiki-kb-pg-password PG_DB_NAME=lolobase PG_DB_USER=lolobase \
    bash /root/wiki-kb-provision-postgres.sh
  rc=$?
  rm -f /root/wiki-kb-pg-password
  exit $rc
'
```

`provision-postgres.sh` refuses to run as non-root or from a group/world-writable script path. The password is read from the interactive prompt into a root-only 0600 file and passed by file path (`PG_DB_PASSWORD_FILE`), never via command-line arguments or shell history.

## 4. PostgreSQL + pgvector Provisioning

- `postgres.tf` uploads `scripts/provision-postgres.sh` and a password file into a root-only `/root/wiki-kb-provision` directory created by a setup remote-exec (`0700 root:root`, never predictable `/tmp`), chmods them `700`/`600`, runs by password file path (`PG_DB_PASSWORD_FILE`), and removes both files on exit via trap, so the password never appears in remote-exec argv or process lists. `app.tf` similarly stages `provision-app-host.sh` under `/root/wiki-kb-provision` and removes it after bootstrap.

The script:

- Installs PostgreSQL + matching `postgresql-<major>-pgvector` (adds PGDG repository when needed).
- Ensures the role/database and extensions `pgcrypto`, `pg_trgm`, `vector`.
- Writes `DATABASE_URL`, default `PG_POOL_MAX=10`, `PG_SSL_MODE`, `PGVECTOR_ENABLED=true` into `/etc/wiki-kb/env` (mode 0640, root:wiki when available). Existing `PG_SSL_MODE`/`PG_POOL_MAX`/`PGVECTOR_ENABLED` values are preserved; `PG_SSL_MODE` is only defaulted when unset. Set `postgres_ssl_mode = "require"` or `"verify-full"` for remote/managed PostgreSQL.
- Installs root:postgres 0750 `/usr/local/bin/wiki-kb-pg-backup` plus `/etc/cron.d/wiki-kb-pg-backup` (runs as `postgres` at 02:15 daily).

### Backup specification, retention, and off-host copy

- Backups use `pg_dump -Fc` custom format under `/var/backups/wiki-kb` (directory owned `postgres:postgres`, mode 0700), named `<db>-YYYYMMDD-HHMMSS.dump`, mode 0600.
- Logs go to `/var/log/wiki-kb-pg-backup.log` (postgres-owned 0640). The script uses a trap to remove partial `.partial` files and exits non-zero (and logs `ERROR`) on any failure.
- Retention defaults to 14 days (`postgres_backup_retention_days` / `PG_BACKUP_RETENTION_DAYS`).
- Local backups are on the same LXC and are **not** an off-host copy. Mount an off-host NFS/SMB/remote path and set `postgres_backup_offhost_dir` (or `PG_BACKUP_OFFHOST_DIR`): the script copies each verified `.dump` there, prunes old copies, and exits non-zero if the configured directory is unavailable. Alternatively copy `/var/backups/wiki-kb` off-host via host backup/snapshot tooling (Proxmox backups/snapshots are still recommended, but are not a substitute for tested DB restores).

### Restore and restore-drill procedure

```bash
# Inspect archive contents
sudo -u postgres pg_restore --list /var/backups/wiki-kb/lolobase-YYYYMMDD-HHMMSS.dump

# Restore drill into a scratch database (safe, non-destructive)
sudo -u postgres createdb lolobase_restore_drill
sudo -u postgres pg_restore --no-owner --exit-on-error -d lolobase_restore_drill \
  /var/backups/wiki-kb/lolobase-YYYYMMDD-HHMMSS.dump
sudo -u postgres psql -d lolobase_restore_drill -c \
  "SELECT (SELECT count(*) FROM pages) AS pages, (SELECT count(*) FROM users) AS users;"
sudo -u postgres dropdb lolobase_restore_drill

# Production restore outline: stop wiki-kb, take a fresh emergency dump, restore
# the desired dump into a fresh/clean database, reassign ownership/grants, then
# start wiki-kb and run the smoke test. Never test restores directly over prod.
```

Run a restore drill periodically (and after backup configuration changes), record the dump timestamp/counts, and verify off-host copies by restoring one from the off-host location.

## 5. Firewall, TLS, and Encryption

- `firewall.tf` enables the Proxmox container firewall with default-DROP inbound, allows SSH (22) and `wiki_port` from `ssh_allowed_source`/`app_allowed_source`, and drops TCP 5432 from all network sources by default. Only set `postgres_allowed_source` to the app host CIDR if PostgreSQL is reached from a separate host; the local app uses loopback.
- `PG_SSL_MODE` supports `disable`, `prefer`, `require`, `verify-full`. Local loopback PostgreSQL defaults to `disable`; use TLS when the database is remote. The provisioning script never overwrites an existing `PG_SSL_MODE`.
- Encryption at rest: `ct_datastore` must be backed by LUKS-encrypted storage or encrypted ZFS. Attest with `ct_datastore_encrypted = true`; set `enforce_encrypted_storage = true` in production so Terraform fails plan unless encryption is attested. Backups inherit the same storage protection; protect off-host copies separately.
- If exposing the app beyond a trusted LAN, terminate HTTPS at a reverse proxy and keep `app_allowed_source` restricted.

## 6. Local Deploy Pipeline (`pnpm deploy:proxmox`)

Create a gitignored `.deploy.local.json` in the repo root (or pass `-ProxmoxHost` / `-CtId` / `-Port` flags or set `$env:PROXMOX_HOST` / `$env:PROXMOX_CT_ID` / `$env:WIKI_PORT`):

```json
{
  "proxmoxHost": "root@192.168.1.100",
  "ctId": 132,
  "port": 3000
}
```

Then run:

```powershell
pnpm deploy:proxmox
```

The pipeline runs local tests/checks, builds locally, uploads the release artifact, and runs `remote-install.sh`, which:

- Refuses to run as root unless Node >=22.15, pnpm, `curl`, and the `wiki` user exist.
- Verifies the provisioning script is root-owned/non-writable in staging, copies it to root-only `/usr/local/lib/wiki-kb/provision-postgres.sh`, checks its SHA-256 and owner/0700 permissions, and runs that copy (never a wiki-writable path).
- Keeps app build/scripts root-owned and non-writable by `wiki`; only `node_modules` and runtime data are wiki-writable.
- Reads existing DB password from `DATABASE_URL` via stdin (never `node` argv) or takes `POSTGRES_PASSWORD`/`POSTGRES_PASSWORD_FILE`, writes it to a root-only temp file, and removes it via trap.
- Preserves `/etc/wiki-kb/env` with restrictive permissions; updates `PORT`/`ORIGIN` to match the deploy `-Port` and refuses to write `http://:3000` if the container IP cannot be determined.
- Uses a consistent lockfile content hash for dependency sync.
- Restarts `wiki-kb.service`, checks local health on the configured port, and on failure rolls back to `build.prev`/`scripts.prev` + previous package files and restarts the old release. The previous release is only deleted after the health check succeeds.

Optional flags:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -ApplyInfra
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -SkipChecks
```
