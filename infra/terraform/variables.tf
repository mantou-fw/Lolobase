variable "proxmox_endpoint" {
  type        = string
  description = "Proxmox VE API endpoint URL (e.g. https://192.168.1.100:8006/)"
  default     = "https://192.168.1.100:8006/"
}

variable "proxmox_insecure" {
  type        = bool
  description = "Allow self-signed TLS certificate on local Proxmox VE (insecure; prefer a trusted certificate and keep false)"
  default     = false
}

variable "proxmox_api_token" {
  type        = string
  description = "Proxmox API token in format USER@REALM!TOKENID=UUID (pass via gitignored terraform.tfvars or TF_VAR_proxmox_api_token)"
  sensitive   = true
}

variable "proxmox_node" {
  type        = string
  description = "Target Proxmox node name"
  default     = "pve"
}

variable "ct_id" {
  type        = number
  description = "LXC Container VMID"
  default     = 132
}

variable "ct_hostname" {
  type        = string
  description = "LXC Container hostname"
  default     = "wiki-kb"
}

variable "ct_cores" {
  type        = number
  description = "Number of CPU cores allocated to the LXC container"
  default     = 2
}

variable "ct_memory_mb" {
  type        = number
  description = "Memory in MiB allocated to the LXC container"
  default     = 2048
}

variable "ct_swap_mb" {
  type        = number
  description = "Swap in MiB allocated to the LXC container"
  default     = 512
}

variable "ct_disk_gb" {
  type        = number
  description = "Root filesystem size in GiB"
  default     = 32
}

variable "ct_datastore" {
  type        = string
  description = "Proxmox datastore ID for container rootfs"
  default     = "local-lvm"
}

variable "ct_template_id" {
  type        = string
  description = "Proxmox LXC template file ID"
  default     = "local:vztmpl/debian-12-standard_12.12-1_amd64.tar.zst"
}

variable "ct_bridge" {
  type        = string
  description = "Proxmox network bridge"
  default     = "vmbr0"
}

variable "ct_ipv4_address" {
  type        = string
  description = "IPv4 address ('dhcp' or static CIDR like '192.168.1.145/24')"
  default     = "dhcp"
}

variable "ct_ipv4_gateway" {
  type        = string
  description = "IPv4 gateway (used when ct_ipv4_address is static CIDR)"
  default     = "192.168.1.1"
}

variable "ct_mac_address" {
  type        = string
  description = "Optional MAC address to preserve DHCP lease across Terraform imports"
  default     = ""
}

variable "ct_tags" {
  type        = list(string)
  description = "Proxmox tags for the LXC container"
  default     = ["postgresql", "sveltekit", "lolobase"]
}

variable "ct_ssh_public_keys" {
  type        = list(string)
  description = "Optional SSH public keys injected on fresh container creation"
  default     = []
}

variable "ct_ssh_user" {
  type        = string
  description = "SSH user used by the PostgreSQL provisioning provisioner"
  default     = "root"
}

variable "ct_ssh_private_key_path" {
  type        = string
  description = "Optional SSH private key path for remote-exec provisioning (empty uses the local SSH agent)"
  default     = ""
}

variable "provision_postgres" {
  type        = bool
  description = "Run the PostgreSQL + pgvector provisioning script against the container"
  default     = true
}

variable "wiki_node_major" {
  type        = number
  description = "Node.js major version installed on the host via latest NodeSource line (package.json engines requires Node >=22.15)"
  default     = 22
  validation {
    condition     = var.wiki_node_major >= 22
    error_message = "wiki_node_major must be at least 22 to match package.json engines (>=22.15; NodeSource 22.x installs latest 22.x)."
  }
}

variable "postgres_ssl_mode" {
  type        = string
  description = "Default PG_SSL_MODE written only when /etc/wiki-kb/env has no PG_SSL_MODE yet; set require/verify-full for remote databases"
  default     = "disable"
  validation {
    condition     = contains(["disable", "prefer", "require", "verify-full"], var.postgres_ssl_mode)
    error_message = "postgres_ssl_mode must be one of disable, prefer, require, verify-full."
  }
}

variable "ssh_allowed_source" {
  type        = string
  description = "Source CIDR allowed to reach SSH (22/tcp) on the LXC"
  default     = "0.0.0.0/0"
}

variable "app_allowed_source" {
  type        = string
  description = "Source CIDR allowed to reach the Lolobase HTTP/MCP port"
  default     = "0.0.0.0/0"
}

variable "postgres_allowed_source" {
  type        = string
  description = "Optional source CIDR allowed to reach PostgreSQL 5432 (only needed for a separate app host). Empty blocks external 5432; the local app uses loopback."
  default     = ""
}

variable "ct_datastore_encrypted" {
  type        = bool
  description = "Operator attestation that ct_datastore is backed by encrypted storage (LUKS or encrypted ZFS). Enforced when enforce_encrypted_storage=true."
  default     = false
}

variable "enforce_encrypted_storage" {
  type        = bool
  description = "Fail plan unless ct_datastore_encrypted is true (recommended for production)"
  default     = false
}

variable "postgres_backup_retention_days" {
  type        = number
  description = "Number of days to keep custom-format pg_dump backups"
  default     = 14
  validation {
    condition     = var.postgres_backup_retention_days >= 1 && floor(var.postgres_backup_retention_days) == var.postgres_backup_retention_days
    error_message = "postgres_backup_retention_days must be a positive integer."
  }
}

variable "postgres_backup_offhost_dir" {
  type        = string
  description = "Optional mounted off-host directory for an additional backup copy (absolute path, or empty for local-only)"
  default     = ""
  validation {
    condition     = var.postgres_backup_offhost_dir == "" || can(regex("^/[A-Za-z0-9._/-]+$", var.postgres_backup_offhost_dir))
    error_message = "postgres_backup_offhost_dir must be empty or an absolute path containing safe characters."
  }
}

variable "wiki_port" {
  type        = number
  description = "HTTP/MCP application port exposed by the LXC firewall"
  default     = 3000
  validation {
    condition     = var.wiki_port >= 1 && var.wiki_port <= 65535 && floor(var.wiki_port) == var.wiki_port
    error_message = "wiki_port must be a valid TCP port."
  }
}

variable "postgres_db_name" {
  type        = string
  description = "PostgreSQL database name created for Lolobase"
  default     = "lolobase"
  validation {
    condition     = can(regex("^[A-Za-z_][A-Za-z0-9_]*$", var.postgres_db_name))
    error_message = "postgres_db_name must match ^[A-Za-z_][A-Za-z0-9_]*$ (aligns with provision-postgres.sh)."
  }
}

variable "postgres_db_user" {
  type        = string
  description = "PostgreSQL role name created for Lolobase"
  default     = "lolobase"
  validation {
    condition     = can(regex("^[A-Za-z_][A-Za-z0-9_]*$", var.postgres_db_user))
    error_message = "postgres_db_user must match ^[A-Za-z_][A-Za-z0-9_]*$ (aligns with provision-postgres.sh)."
  }
}

variable "postgres_db_password" {
  type        = string
  description = "PostgreSQL role password (sensitive; supply via gitignored terraform.tfvars or TF_VAR_ env; URL-safe characters only)"
  sensitive   = true
  default     = ""
  validation {
    condition = (
      !var.provision_postgres ||
      (length(var.postgres_db_password) >= 12 && can(regex("^[A-Za-z0-9._~-]+$", var.postgres_db_password)))
    )
    error_message = "When provision_postgres is true, postgres_db_password must be at least 12 URL-safe characters (A-Z a-z 0-9 . _ ~ -)."
  }
}
