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

Copy `terraform.tfvars.example` to `terraform.tfvars` (strictly gitignored) and fill in your Proxmox endpoint, node name, datastore, and API token (or export `$env:TF_VAR_proxmox_api_token`).

## 2. Import an Existing LXC Container (Non-Destructive)

If your LXC container is already running with SurrealKV data in `/var/lib/wiki-kb`, import it into Terraform state once:

```powershell
terraform -chdir=infra/terraform init
terraform -chdir=infra/terraform import proxmox_virtual_environment_container.wiki_kb <PROXMOX_NODE>/<CT_ID>
terraform -chdir=infra/terraform plan
```

> `lifecycle { prevent_destroy = true }` is enabled so Terraform will never accidentally destroy your container or database.

## 3. Update Infrastructure (CPU / RAM / Static IP)

Edit your local gitignored `infra/terraform/terraform.tfvars`, then run:

```powershell
pnpm infra:plan
pnpm infra:apply
```

## 4. Zero-Downtime Local Deploy (`pnpm deploy:proxmox`)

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

Optional flags:

```powershell
# Apply Terraform changes before deploying app code
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -ApplyInfra

# Fast redeploy skipping local test/check gate
powershell -ExecutionPolicy Bypass -File scripts/deploy-proxmox.ps1 -SkipChecks
```
