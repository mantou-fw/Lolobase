# Proxmox Terraform IaC & Local Deploy Pipeline

This folder manages the Proxmox LXC container declaratively using the [`bpg/proxmox`](https://registry.terraform.io/providers/bpg/proxmox/latest/docs) provider, paired with a zero-downtime local deploy pipeline (`pnpm deploy:proxmox`).

## 1. Prerequisites

Install Terraform:

```powershell
winget install Hashicorp.Terraform
```

Create a Proxmox API token on your Proxmox host:

```bash
pveum user token add root@pam terraform-wiki --privsep=0
```

Copy `terraform.tfvars.example` to `terraform.tfvars` (strictly gitignored) and fill in your Proxmox endpoint, node name, datastore, API token, and a URL-safe `postgres_db_password` (>= 12 chars; pass via `TF_VAR_postgres_db_password` or a secret manager when possible).

## 2. Import an Existing LXC Container (Non-Destructive)

If your LXC container is already running and holds PostgreSQL data in `/var/lib/postgresql` / `/var/backups/wiki-kb`, import it into Terraform state once:

```powershell
terraform -chdir=infra/terraform init
terraform -chdir=infra/terraform import proxmox_virtual_environment_container.wiki_kb <PROXMOX_NODE>/<CT_ID>
terraform -chdir=infra/terraform plan
```

> `lifecycle { prevent_destroy = true }` is enabled so Terraform will never accidentally destroy your container or database.
>
> Terraform provisioners only run when the container resource is created/replaced. For imported/existing containers, run `provision-postgres.sh` once on the container (or simply deploy via `remote-install.sh`, which invokes it unconditionally):
>
> ```bash
> ssh root@<ct-ip> 'PG_DB_PASSWORD=<secret> bash -s' < scripts/provision-postgres.sh
> ```

## 3. PostgreSQL + pgvector Provisioning

`postgres.tf` defines a `terraform_data.postgres_provision` resource that uploads `scripts/provision-postgres.sh` and runs it inside the container when `provision_postgres = true`:

- Installs PostgreSQL + the matching `postgresql-<major>-pgvector` package (adds the PGDG apt repository when needed).
- Ensures the role (`postgres_db_user`) and database (`postgres_db_name`).
- Creates extensions `pgcrypto`, `pg_trgm`, and `vector` as the `postgres` superuser.
- Writes `DATABASE_URL`, `PG_POOL_MAX`, `PG_SSL_MODE`, and `PGVECTOR_ENABLED` into `/etc/wiki-kb/env` without hardcoding secrets in the repo.
- Installs `/etc/cron.d/wiki-kb-pg-backup` + `/usr/local/bin/wiki-kb-pg-backup`: gzip-compressed nightly `pg_dump` backups under `/var/backups/wiki-kb`, pruning files older than `postgres_backup_retention_days` (default 14).

Provisioning uses SSH (`ct_ssh_user`, optional `ct_ssh_private_key_path`, or the local SSH agent), so provide `ct_ssh_public_keys` / a reachable IP (static CIDR or reported DHCP lease). Set `provision_postgres = false` if you want Terraform to only manage the LXC and handle PostgreSQL separately.

## 4. Update Infrastructure (CPU / RAM / Static IP)

Edit your local gitignored `infra/terraform/terraform.tfvars`, then run:

```powershell
pnpm infra:plan
pnpm infra:apply
```

## 5. Zero-Downtime Local Deploy (`pnpm deploy:proxmox`)

Create a gitignored `.deploy.local.json` in the repo root (or pass `-ProxmoxHost` / `-CtId` flags or set `$env:PROXMOX_HOST` / `$env:PROXMOX_CT_ID`):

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

The pipeline runs local tests/checks, builds locally, uploads the artifact to staging, runs `remote-install.sh` (which invokes `provision-postgres.sh` for PostgreSQL + pgvector setup/update), atomically swaps `build/`/`scripts/`, restarts `wiki-kb.service`, and verifies HTTP/MCP + PostgreSQL service health. Existing `/etc/wiki-kb/env` values are preserved; the PostgreSQL password can also be supplied via `POSTGRES_PASSWORD` or `POSTGRES_PASSWORD_FILE` on the target host.

Optional flags:

```powershell
# Apply Terraform changes before deploying app code
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -ApplyInfra

# Fast redeploy skipping local test/check gate
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -SkipChecks
```
