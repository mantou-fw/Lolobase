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
  description = "Lolobase HTTP URL"
  value       = try("http://${proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"]}:3000", null)
}

output "mcp_endpoint" {
  description = "MCP Streamable HTTP endpoint URL"
  value       = try("http://${proxmox_virtual_environment_container.wiki_kb.ipv4["eth0"]}:3000/_mcp", null)
}
