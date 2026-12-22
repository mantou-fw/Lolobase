variable "proxmox_endpoint" {
  type        = string
  description = "Proxmox VE API endpoint URL (e.g. https://192.168.1.100:8006/)"
  default     = "https://192.168.1.100:8006/"
}

variable "proxmox_insecure" {
  type        = bool
  description = "Allow self-signed TLS certificate on local Proxmox VE"
  default     = true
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

variable "postgres_db_name" {
  type        = string
  description = "PostgreSQL database name created for Lolobase"
  default     = "lolobase"
}

variable "postgres_db_user" {
  type        = string
  description = "PostgreSQL role name created for Lolobase"
  default     = "lolobase"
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

variable "postgres_backup_retention_days" {
  type        = number
  description = "Number of days to keep compressed nightly pg_dump backups"
  default     = 14
}
