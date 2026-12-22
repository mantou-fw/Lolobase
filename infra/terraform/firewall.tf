# Proxmox LXC firewall: enable input filtering, allow only SSH + the app port,
# and block PostgreSQL from every network source unless the operator explicitly
# sets postgres_allowed_source for a separate app host.
resource "proxmox_virtual_environment_firewall_options" "wiki_kb" {
  depends_on = [proxmox_virtual_environment_container.wiki_kb]

  node_name     = var.proxmox_node
  container_id  = proxmox_virtual_environment_container.wiki_kb.vm_id
  enabled       = true
  dhcp          = var.ct_ipv4_address == "dhcp"
  ipfilter      = false
  macfilter     = false
  ndp           = false
  radv          = false
  input_policy  = "DROP"
  output_policy = "ACCEPT"
  log_level_in  = "info"
  log_level_out = "nolog"
}

resource "proxmox_virtual_environment_firewall_rules" "wiki_kb" {
  depends_on = [proxmox_virtual_environment_firewall_options.wiki_kb]

  node_name    = var.proxmox_node
  container_id = proxmox_virtual_environment_container.wiki_kb.vm_id

  rule {
    type    = "in"
    action  = "ACCEPT"
    proto   = "tcp"
    dport   = "22"
    source  = var.ssh_allowed_source
    comment = "SSH for deployment administration"
  }

  rule {
    type    = "in"
    action  = "ACCEPT"
    proto   = "tcp"
    dport   = tostring(var.wiki_port)
    source  = var.app_allowed_source
    comment = "Lolobase HTTP/MCP application port"
  }

  dynamic "rule" {
    for_each = var.postgres_allowed_source == "" ? [] : [var.postgres_allowed_source]
    content {
      type    = "in"
      action  = "ACCEPT"
      proto   = "tcp"
      dport   = "5432"
      source  = rule.value
      comment = "PostgreSQL allowed only from the configured app host CIDR"
    }
  }

  rule {
    type    = "in"
    action  = "DROP"
    proto   = "tcp"
    dport   = "5432"
    comment = "Drop PostgreSQL from all other network sources (localhost app unaffected)"
  }
}
