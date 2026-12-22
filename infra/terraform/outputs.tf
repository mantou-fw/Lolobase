output "ct_id" {
  description = "Proxmox LXC VMID"
  value       = proxmox_virtual_environment_container.wiki_kb.vm_id
}

output "ct_hostname" {
  description = "LXC container hostname"
  value       = var.ct_hostname
}

output "proxmox_node" {
  description = "Proxmox node hosting the container"
  value       = proxmox_virtual_environment_container.wiki_kb.node_name
}

output "ipv4_addresses" {
  description = "Reported IPv4 addresses on eth0"
  value       = try(proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"], null)
}

output "wiki_url" {
  description = "Wiki KB HTTP URL"
  value       = try("http://${proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"]}:3000", null)
}

output "mcp_endpoint" {
  description = "MCP Streamable HTTP endpoint URL"
  value       = try("http://${proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"]}:3000/_mcp", null)
}

output "postgres_host" {
  description = "PostgreSQL host address inside the managed container"
  value       = "127.0.0.1"
}

output "postgres_db_name" {
  description = "PostgreSQL database name provisioned for Lolobase"
  value       = var.postgres_db_name
}

output "postgres_db_user" {
  description = "PostgreSQL role name provisioned for Lolobase"
  value       = var.postgres_db_user
}

output "postgres_provisioning_enabled" {
  description = "Whether the Terraform PostgreSQL provisioning provisioner is enabled"
  value       = var.provision_postgres
}

output "backup_offhost_dir" {
  description = "Configured optional off-host backup copy directory inside the LXC (empty when local-only)"
  value       = var.postgres_backup_offhost_dir
}

output "postgres_ssl_mode_default" {
  description = "Default PG_SSL_MODE applied only when the env file does not already define one"
  value       = var.postgres_ssl_mode
}

output "wiki_port" {
  description = "Configured HTTP/MCP application port"
  value       = var.wiki_port
}
